import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { ASSISTANT_GUIDE } from '../../src/server/assistant-guide.js';
import { createConfig } from '../../src/server/config.js';
import { toolResult } from '../../src/server/mcp.js';
import { colorAtIntensity, colorPreset } from '../../src/shared/color-presets.js';
import { operations } from '../../src/shared/operations/index.js';

const host = '127.0.0.1:4318';
const temporary: string[] = [];
const services: Awaited<ReturnType<typeof createApp>>[] = [];
const clients: Client[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await Promise.all(services.splice(0).map((service) => service.app.close()));
  await Promise.all(temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function service() {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'pascap-mcp-'));
  temporary.push(dataDir);
  const created = await createApp(
    createConfig({
      dataDir,
      webDir: path.join(dataDir, 'absent-web'),
      ffmpeg: '/unit-tests-do-not-run-ffmpeg',
      ffprobe: '/unit-tests-do-not-run-ffprobe',
    }),
  );
  services.push(created);
  return { ...created, dataDir };
}

/** The official client, its HTTP requests answered in process by the service. */
async function connect(
  app: Awaited<ReturnType<typeof createApp>>['app'],
  token: string,
  protocol: 'legacy' | 'modern',
): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`http://${host}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: async (url, init) => {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const response = await app.inject({
        method: (init?.method ?? 'GET') as 'GET' | 'POST' | 'DELETE',
        url: new URL(url).pathname,
        headers: { ...headers, host },
        ...(typeof init?.body === 'string' ? { payload: init.body } : {}),
      });
      const replyHeaders = new Headers();
      for (const [name, value] of Object.entries(response.headers))
        if (value !== undefined) replyHeaders.set(name, String(value));
      const empty = response.statusCode === 202 || response.statusCode === 204 || response.statusCode === 405;
      return new Response(empty ? null : response.payload, { status: response.statusCode, headers: replyHeaders });
    },
  });
  const client = new Client(
    { name: 'pascap-test', version: '1.0.0' },
    protocol === 'modern' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {},
  );
  clients.push(client);
  await client.connect(transport);
  return client;
}

function text(result: Awaited<ReturnType<Client['callTool']>>): string {
  const [first] = result.content as { type: string; text: string }[];
  expect(first?.type).toBe('text');
  return first!.text;
}

/** The JSON-RPC message of a 2025-era answer, which the SDK sends as one server-sent event. */
function message(response: { headers: Record<string, unknown>; payload: string }): unknown {
  if (!String(response.headers['content-type']).startsWith('text/event-stream')) return JSON.parse(response.payload);
  const data = response.payload.split('\n').find((line) => line.startsWith('data: '));
  return JSON.parse(data!.slice('data: '.length));
}

describe('MCP endpoint', () => {
  it.each([
    { protocol: 'legacy', version: '2025-11-25' },
    { protocol: 'modern', version: '2026-07-28' },
  ] as const)(
    'serves the assistant operations to the official $protocol client, end to end',
    async ({ protocol, version }) => {
      const { app, mcpToken, dataDir } = await service();
      const client = await connect(app, mcpToken, protocol);
      expect(client.getNegotiatedProtocolVersion()).toBe(version);
      expect(client.getServerVersion()?.name).toBe('pascap');
      expect(client.getInstructions()).toMatch(/describe_project/);

      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(
        operations.filter((operation) => operation.audience.includes('assistant')).map((operation) => operation.name),
      );
      expect(tools.map((tool) => tool.name)).not.toContain('list_styles');
      for (const name of ['session_start', 'auto_edit', 'estimate']) {
        const schema = tools.find((tool) => tool.name === name)!.inputSchema;
        expect(JSON.stringify(schema), name).not.toMatch(/"(style|match|reference\w+)"|Color Match/);
      }
      const edit = tools.find((tool) => tool.name === 'edit')!;
      expect(edit.inputSchema.required).toEqual(['projectId', 'expectedRevision', 'commands']);
      // The SDK's JSON Schema keeps the descriptions nested inside the commands.
      expect(JSON.stringify(edit.inputSchema)).toContain('Project frame without a bookmark.');
      expect(edit.title).toBe('Edit project');
      expect(edit.annotations).toEqual({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      });
      expect(tools.find((tool) => tool.name === 'checkpoint')!.annotations).toMatchObject({
        destructiveHint: false,
        idempotentHint: true,
      });
      expect(tools.find((tool) => tool.name === 'still')!.annotations).toEqual({
        readOnlyHint: true,
        openWorldHint: false,
      });
      // Picture tools state this service's image budget; the instructions carry the playbook's steps.
      const describedAs = (name: string) => tools.find((tool) => tool.name === name)!.description;
      expect(describedAs('still')).toMatch(/at most 480 pixels wide/);
      expect(describedAs('timeline_sheet')).toMatch(/at most 16 frames, 240 pixels wide each\.$/);
      expect(describedAs('recording_sheet')).toMatch(/at most 16 frames/);
      expect(describedAs('compare_recordings')).toMatch(/at most 16 cells \(candidates × frames\)/);
      expect(describedAs('describe_recording')).toMatch(/at most 16 steady ranges\.$/);
      expect(describedAs('edit')).toBe(operations.find((operation) => operation.name === 'edit')!.description);
      for (const step of ['1. Read', 'session_start', 'compare_recordings', 'keepCut', 'applyAs shots', 'session_end'])
        expect(client.getInstructions()).toContain(step);
      // Only edit publishes the whole command schema; previews and pictures refer to it.
      for (const name of ['still', 'timeline_sheet', 'preview_edits'])
        expect(JSON.stringify(tools.find((tool) => tool.name === name)).length, name).toBeLessThan(5_000);
      expect(JSON.stringify(edit).length).toBeLessThan(60_000);
      expect(JSON.stringify(tools).length).toBeLessThan(100_000);

      expect(client.getInstructions()).toContain('pascap://guide');
      const { resources } = await client.listResources();
      expect(resources.map((resource) => resource.uri)).toEqual(['pascap://guide']);
      const guide = await client.readResource({ uri: 'pascap://guide' });
      expect(guide.contents[0]).toMatchObject({ mimeType: 'text/markdown', text: ASSISTANT_GUIDE });
      const prompt = await client.getPrompt({ name: 'rough_cut', arguments: { request: 'A calm cut of the lake' } });
      expect(JSON.stringify(prompt.messages)).toContain('The request: A calm cut of the lake');

      const created = await app.inject({
        method: 'POST',
        url: '/api/ops/create_project',
        headers: { host, 'x-pascap-client': 'preview-lab' },
        payload: { title: 'Flight' },
      });
      const projectId = created.json<{ document: { id: string } }>().document.id;
      // The Hand off dialog shows the client that called and how to connect one.
      const readiness = await app.inject({
        method: 'POST',
        url: '/api/ops/hand_off_readiness',
        headers: { host, 'x-pascap-client': 'preview-lab' },
        payload: { projectId },
      });
      const { connection } = readiness.json<{ connection: { lastCall: string | null } }>();
      expect(connection).toMatchObject({
        url: 'http://127.0.0.1:4318/mcp',
        tokenFile: path.join(dataDir, 'mcp-token'),
        client: 'pascap-test',
      });
      expect(Date.parse(connection.lastCall!)).toBeGreaterThan(Date.now() - 60_000);
      const listed = JSON.parse(text(await client.callTool({ name: 'list_projects', arguments: {} })));
      expect(listed.projects.map((entry: { id: string; title: string }) => [entry.id, entry.title])).toEqual([
        [projectId, 'Flight'],
      ]);
      const described = JSON.parse(text(await client.callTool({ name: 'describe_project', arguments: { projectId } })));
      expect(described).toMatchObject({ id: projectId, revision: 1, bookmarks: [] });

      const unleased = await client.callTool({
        name: 'edit',
        arguments: { projectId, expectedRevision: 1, commands: [{ type: 'bookmark-add', frame: 30 }] },
      });
      expect(unleased.isError).toBe(true);
      expect(text(unleased)).toMatch(/session_start/);
      const started = await client.callTool({
        name: 'session_start',
        arguments: { projectId, expectedRevision: 1, brief: { notes: 'A short flight.' } },
      });
      expect(JSON.parse(text(started))).toMatchObject({ active: true, startedBy: 'assistant' });

      const edited = await client.callTool({
        name: 'edit',
        arguments: { projectId, expectedRevision: 1, commands: [{ type: 'bookmark-add', frame: 30 }] },
      });
      expect(edited.isError).toBeFalsy();
      expect(JSON.parse(text(edited))).toMatchObject({ revision: 2 });

      // Rejections come back as tool errors the model can read and correct.
      const stale = await client.callTool({
        name: 'edit',
        arguments: { projectId, expectedRevision: 1, commands: [{ type: 'bookmark-add', frame: 60 }] },
      });
      expect(stale.isError).toBe(true);
      expect(text(stale)).toMatch(/revision 2, not 1/);
      // A look over a stretch of the film in one edit: an adjustment with its settings, split in two.
      const look = await client.callTool({
        name: 'edit',
        arguments: {
          projectId,
          expectedRevision: 2,
          commands: [
            { type: 'adjustment-add', adjustmentId: 'look', start: 0, duration: 120, settings: { saturation: 1.3 } },
            { type: 'adjustment-split', adjustmentId: 'look', frame: 60, newAdjustmentId: 'look-2' },
          ],
        },
      });
      expect(look.isError).toBeFalsy();
      const looks = JSON.parse(
        text(await client.callTool({ name: 'describe_project', arguments: { projectId, include: ['adjustments'] } })),
      );
      expect(
        looks.adjustments.map((item: { id: string; start: number; end: number }) => [item.id, item.start, item.end]),
      ).toEqual([
        ['look', 0, 60],
        ['look-2', 60, 120],
      ]);
      const invalid = await client.callTool({ name: 'describe_track', arguments: { projectId } });
      expect(invalid.isError).toBe(true);
      expect(text(invalid)).toMatch(/layerId/);
      const outside = await client.callTool({ name: 'still', arguments: { projectId, frame: 0 } });
      expect(outside.isError).toBe(true);
      expect(text(outside)).toMatch(/outside the project/);
      // Strict input validation rejects removed Color Match inputs.
      for (const retired of [
        { kind: 'match' },
        { kind: 'auto-adjust', referenceClipId: 'a' },
        { kind: 'match', style: 'look' },
      ]) {
        const refused = await client.callTool({ name: 'estimate', arguments: { projectId, clipId: 'b', ...retired } });
        expect(refused.isError).toBe(true);
      }
      const styled = await client.callTool({ name: 'auto_edit', arguments: { projectId, brief: { style: 'look' } } });
      expect(styled.isError).toBe(true);
      const unknown = client.callTool({ name: 'export', arguments: {} });
      await expect(unknown).rejects.toThrow(/Tool export not found/);
    },
  );

  it('keeps a legacy style on disk but out of every session reply', async () => {
    const { app, mcpToken, projects, dataDir } = await service();
    const client = await connect(app, mcpToken, 'modern');
    const { id: projectId, revision: expectedRevision } = await projects.create('Flight');
    const started = await client.callTool({
      name: 'session_start',
      arguments: { projectId, expectedRevision, brief: { notes: 'A calm flight', targetSeconds: 30 } },
    });
    const { brief } = JSON.parse(text(started));
    expect(brief).toMatchObject({ notes: 'A calm flight', targetSeconds: 30 });
    expect(brief).not.toHaveProperty('style');

    const file = path.join(dataDir, 'assistant', projectId, 'session.json');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    expect(saved.brief).toEqual(brief);
    saved.brief.style = 'golden-hour';
    await writeFile(file, JSON.stringify(saved));

    const status = await client.callTool({ name: 'session_status', arguments: { projectId } });
    expect(JSON.parse(text(status)).session.brief).toEqual(brief);
    const ended = await client.callTool({ name: 'session_end', arguments: { projectId } });
    expect(JSON.parse(text(ended)).session.brief).toEqual(brief);
    expect(JSON.parse(await readFile(file, 'utf8')).brief.style).toBe('golden-hour');
  });

  it('lets the assistant list and apply saved looks without persisting look IDs', async () => {
    const { app, mcpToken, projects } = await service();
    const client = await connect(app, mcpToken, 'modern');
    const project = await projects.create('Saved look');
    const editorHeaders = { host, 'x-pascap-client': 'preview-lab' };
    const setup = await app.inject({
      method: 'POST',
      url: '/api/ops/edit',
      headers: editorHeaders,
      payload: {
        projectId: project.id,
        expectedRevision: project.revision,
        commands: [{ type: 'adjustment-add', adjustmentId: 'adjustment-1', start: 0, duration: 30 }],
      },
    });
    expect(setup.statusCode, setup.body).toBe(200);
    const color = colorPreset('bright-alpine').color;
    const saved = await app.inject({
      method: 'POST',
      url: '/api/ops/save_color_look',
      headers: editorHeaders,
      payload: { name: 'Mountain light', color },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const look = saved.json<{ look: { id: string; color: typeof color; name: string } }>().look;
    const listed = JSON.parse(text(await client.callTool({ name: 'list_color_looks', arguments: {} })));
    expect(listed.looks).toEqual([look]);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).not.toContain('save_color_look');
    expect(tools.map((tool) => tool.name)).not.toContain('rename_color_look');
    expect(tools.map((tool) => tool.name)).not.toContain('delete_color_look');

    const started = await client.callTool({
      name: 'session_start',
      arguments: { projectId: project.id, expectedRevision: setup.json<{ revision: number }>().revision, brief: {} },
    });
    expect(started.isError).toBeFalsy();
    const applied = await client.callTool({
      name: 'edit',
      arguments: {
        projectId: project.id,
        expectedRevision: 2,
        commands: [{ type: 'color-patch', adjustmentId: 'adjustment-1', lookId: look.id, intensity: 42 }],
      },
    });
    expect(applied.isError).toBeFalsy();
    const after = await projects.load(project.id);
    expect(after.adjustments[0]!.color).toEqual(colorAtIntensity(color, 0.42));
    expect(after.adjustments[0]).not.toHaveProperty('lookId');
    expect(after.revision).toBe(3);

    const unknown = await client.callTool({
      name: 'edit',
      arguments: {
        projectId: project.id,
        expectedRevision: 3,
        commands: [{ type: 'color-patch', adjustmentId: 'adjustment-1', lookId: 'missing' }],
      },
    });
    expect(unknown.isError).toBe(true);
    expect(text(unknown)).toContain('No saved Color look missing is registered.');
    expect((await projects.load(project.id)).revision).toBe(3);
  });

  it('returns pictures as image content beside their legend', () => {
    const result = toolResult({
      revision: 3,
      image: { mimeType: 'image/jpeg', data: 'AAAA', width: 480, height: 270 },
      legend: [{ cell: 0, frame: 10, timecode: '00:00:10', clipIds: ['a'] }],
    });
    expect(result.content).toEqual([
      { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' },
      {
        type: 'text',
        text: JSON.stringify({ revision: 3, legend: [{ cell: 0, frame: 10, timecode: '00:00:10', clipIds: ['a'] }] }),
      },
    ]);
  });

  it('keeps one owner-only token and refuses requests without it or from another host', async () => {
    const { app, mcpToken, dataDir } = await service();
    const filename = path.join(dataDir, 'mcp-token');
    expect((await readFile(filename, 'utf8')).trim()).toBe(mcpToken);
    expect((await stat(filename)).mode & 0o777).toBe(0o600);
    const again = await createApp(
      createConfig({ dataDir, webDir: path.join(dataDir, 'absent-web'), ffmpeg: '/none', ffprobe: '/none' }),
    );
    services.push(again);
    expect(again.mcpToken).toBe(mcpToken);

    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
    const post = (headers: Record<string, string>, payload: unknown = ping) =>
      app.inject({ method: 'POST', url: '/mcp', headers: { host, ...headers }, payload: payload as object });
    const bearer = { authorization: `Bearer ${mcpToken}`, accept: 'application/json, text/event-stream' };
    expect((await post({})).statusCode).toBe(401);
    expect((await post({ authorization: 'Bearer wrong' })).statusCode).toBe(401);
    expect((await post({ ...bearer, host: 'attacker.example:4318' })).statusCode).toBe(403);
    expect((await post({ ...bearer, origin: 'https://attacker.example' })).statusCode).toBe(403);
    expect(message(await post(bearer))).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
    expect((await post({ ...bearer, 'mcp-protocol-version': '2025-06-18' })).statusCode).toBe(200);
    expect((await post({ ...bearer, 'mcp-protocol-version': '2099-01-01' })).statusCode).toBe(400);
    expect((await post(bearer, { jsonrpc: '2.0', method: 'notifications/initialized' })).statusCode).toBe(202);
    expect(message(await post(bearer, { jsonrpc: '2.0', id: 2, method: 'pascap/unknown' }))).toMatchObject({
      error: { code: -32601 },
    });
    const stream = await app.inject({ method: 'GET', url: '/mcp', headers: { host, ...bearer } });
    expect(stream.statusCode).toBe(405);
  });
});
