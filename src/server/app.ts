import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { constants } from 'node:fs';
import { access, open } from 'node:fs/promises';
import path from 'node:path';
import { z, ZodError } from 'zod';
import { idSchema } from '../shared/model.js';
import { fullFrameVariantSchema } from '../shared/full-frame.js';
import type { Toolchain } from '../shared/toolchain.js';
import { AudioLibrary } from './audio.js';
import { BrowsePreviews } from './browse-previews.js';
import { createConfig, type ServiceConfig } from './config.js';
import { ColorLookLibrary } from './color-looks.js';
import { errorMessage, isNotFound, ServiceError } from './errors.js';
import { restoreExports } from './export-archive.js';
import { assertNoSymlinks, assertSourceIdentity, parseByteRange } from './files.js';
import { FootageBrowser } from './footage.js';
import { ImageLibrary } from './images.js';
import { JobQueue } from './jobs.js';
import { registerOperations } from './operations/index.js';
import { AutoEditResults } from './auto-edit-results.js';
import { MediaLibrary, MediaQueueError } from './library.js';
import { MCP_PATH, mcpToken, registerMcp } from './mcp.js';
import { AssistantConnection } from './assistant-connection.js';
import { AssistantSessions } from './sessions.js';
import { StillRenderer } from './stills.js';
import { ensurePrivateDirectory, ProjectStore } from './storage.js';
import { IMAGE_MIME } from '../shared/images.js';

const idParams = z.object({ id: idSchema });
const previewQuerySchema = z.object({ path: z.string().min(1).max(4096) }).strict();

function validateLocalRequest(request: FastifyRequest, reply: FastifyReply, config: ServiceConfig): void {
  const host = request.headers.host;
  const origin = request.headers.origin;
  if (
    !host ||
    !config.allowedHosts.has(host) ||
    (origin && !config.allowedOrigins.has(origin)) ||
    request.headers['sec-fetch-site'] === 'cross-site'
  ) {
    throw new ServiceError('Only trusted loopback Host and Origin values are accepted.', 403);
  }
  // MCP clients authenticate with the bearer token instead (see mcp.ts).
  const mcp = request.url.split('?')[0] === MCP_PATH;
  if (!mcp && !['GET', 'HEAD'].includes(request.method) && request.headers['x-pascap-client'] !== 'preview-lab')
    throw new ServiceError('Local JSON requests must identify the PasCap client.', 403);
  reply.header('X-Content-Type-Options', 'nosniff').header('Cross-Origin-Resource-Policy', 'same-origin');
}

function exportFilename(label: string): string {
  const base = label.replace(/\.mp4$/i, '').replaceAll(/[\p{Cc}/\\]/gu, '_');
  return `${base || 'export'}.mp4`;
}

/** Inline stays playable in the browser; the name only drives Save as / download. */
function contentDisposition(name: string): string {
  const ascii = name.replaceAll(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(name).replaceAll(
    /['()*]/g,
    (char) => `%${char.codePointAt(0)!.toString(16).toUpperCase()}`,
  );
  return `inline; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export async function serveRegisteredFile(
  request: FastifyRequest,
  reply: FastifyReply,
  filename: string,
  mime: string,
  downloadName?: string,
): Promise<void> {
  const checked = await assertNoSymlinks(filename).catch((error: unknown) => {
    if (isNotFound(error)) throw new ServiceError('Registered output file not found.', 404);
    throw error;
  });
  if (!checked.isFile()) throw new ServiceError('Only registered regular files can be served.', 422);
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new ServiceError('Only registered regular files can be served.', 422);
    reply.type(mime).header('Accept-Ranges', 'bytes').header('Cache-Control', 'private, no-cache');
    if (downloadName) reply.header('Content-Disposition', contentDisposition(downloadName));
    const header = request.headers.range;
    if (header) {
      const range = parseByteRange(header, info.size);
      if (!range) {
        await reply.code(416).header('Content-Range', `bytes */${info.size}`).send();
        return;
      }
      reply
        .code(206)
        .header('Content-Range', `bytes ${range.start}-${range.end}/${info.size}`)
        .header('Content-Length', range.end - range.start + 1);
      if (request.method === 'HEAD') {
        await reply.send();
        return;
      }
      await reply.send(file.createReadStream(range));
      return;
    }
    reply.header('Content-Length', info.size);
    if (request.method === 'HEAD') {
      await reply.send();
      return;
    }
    await reply.send(file.createReadStream());
  } finally {
    await file.close();
  }
}

/** The service; `toolchain` is its startup check (main.ts), null when nothing was checked. */
export async function createApp(config = createConfig(), toolchain: Toolchain | null = null) {
  const app = Fastify({ logger: false, bodyLimit: 1_048_576, requestTimeout: 120_000 });
  const jobs = new JobQueue();
  const library = new MediaLibrary(config, jobs);
  const footage = new FootageBrowser(config);
  const previews = new BrowsePreviews(config);
  const audio = new AudioLibrary(config, jobs);
  const imageLibrary = new ImageLibrary(config);
  const colorLooks = new ColorLookLibrary(config);
  const projects = new ProjectStore(config.dataDir);
  await ensurePrivateDirectory(config.dataDir);
  const mcp = await mcpToken(config.dataDir);
  await library.initialize();
  await audio.initialize();
  await imageLibrary.initialize();
  await colorLooks.initialize();
  const archiveWarnings = await restoreExports(config, jobs);
  const operationContext = {
    projects,
    sessions: new AssistantSessions(config.dataDir, config.assistantSessions, projects),
    library,
    audio,
    imageLibrary,
    colorLooks,
    footage,
    jobs,
    stills: new StillRenderer(config, library, jobs),
    assistant: new AssistantConnection(config.port, config.dataDir),
    images: config.assistantImages,
    autoEdits: new AutoEditResults(config.dataDir),
  };
  archiveWarnings.forEach((message) => app.log.warn({ message }, 'Skipped invalid export receipt'));
  app.addHook('onRequest', async (request, reply) => validateLocalRequest(request, reply, config));
  app.addHook('onClose', async () => jobs.close());
  app.setErrorHandler(async (error, _request, reply) => {
    let status = 500;
    if (error instanceof ServiceError) status = error.statusCode;
    if (error instanceof ZodError) status = 400;
    if (
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'string' &&
      error.code.startsWith('FST_ERR_CTP_') &&
      'statusCode' in error &&
      typeof error.statusCode === 'number' &&
      [400, 413, 415].includes(error.statusCode)
    )
      status = error.statusCode;
    const message =
      error instanceof ZodError
        ? error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')
        : errorMessage(error);
    const body =
      error instanceof MediaQueueError
        ? { error: message, mediaId: error.asset.id, asset: error.asset, job: null }
        : { error: message };
    await reply.code(status).send(body);
  });
  app.get('/api/health', (_request, reply) =>
    reply.send({
      name: 'PasCap',
      milestone: 'editing-and-export',
      frameRate: '30000/1001',
      workerConcurrency: 1,
      toolchain,
    }),
  );
  app.get('/api/footage/preview', async (request, reply) => {
    const filename = footage.validateVideoPath(previewQuerySchema.parse(request.query).path);
    reply.header('Cache-Control', 'private, no-cache');
    const tag = `"${await previews.tag(filename)}"`;
    if (request.headers['if-none-match'] === tag) return reply.code(304).header('ETag', tag).send();
    // A closed tab or navigation away cancels the read.
    const controller = new AbortController();
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) controller.abort();
    });
    const preview = await previews.get(filename, controller.signal);
    return reply.type('image/jpeg').header('ETag', `"${preview.tag}"`).send(preview.image);
  });
  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/media/:id/proxy',
    handler: async (request, reply) => {
      const asset = library.get(idParams.parse(request.params).id);
      await assertSourceIdentity(asset.sourcePath, asset.fingerprint);
      if (asset.status !== 'ready' || !asset.prepared)
        throw new ServiceError('The proxy is not verified and ready.', 409);
      await serveRegisteredFile(request, reply, library.proxyPath(asset), 'video/mp4');
    },
  });
  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/media/:id/source',
    handler: async (request, reply) => {
      const asset = library.get(idParams.parse(request.params).id);
      await assertSourceIdentity(asset.sourcePath, asset.fingerprint);
      await serveRegisteredFile(request, reply, asset.sourcePath, 'video/mp4');
    },
  });
  app.get('/api/media/:id/thumbnail/:frame', async (request, reply) => {
    const parameters = z.object({ id: idSchema, frame: z.coerce.number().int().nonnegative() }).parse(request.params);
    const asset = library.get(parameters.id);
    await assertSourceIdentity(asset.sourcePath, asset.fingerprint);
    if (!asset.prepared?.thumbnailFrames.includes(parameters.frame))
      throw new ServiceError('Indexed thumbnail not found.', 404);
    await serveRegisteredFile(request, reply, library.thumbnailPath(asset, parameters.frame), 'image/jpeg');
  });
  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/images/:id/file',
    handler: async (request, reply) => {
      const image = await imageLibrary.original(idParams.parse(request.params).id);
      await serveRegisteredFile(request, reply, image.sourcePath, IMAGE_MIME[image.format]);
    },
  });
  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/audio/:id/playback',
    handler: async (request, reply) => {
      const asset = await audio.assertReady(idParams.parse(request.params).id);
      await serveRegisteredFile(request, reply, audio.playbackPath(asset), 'application/octet-stream');
    },
  });
  registerOperations(app, operationContext);
  registerMcp(app, operationContext, mcp);
  app.get('/api/full-frame/:key/:variant', async (request, reply) => {
    const { key, variant } = z.object({ key: idSchema, variant: fullFrameVariantSchema }).parse(request.params);
    const image = operationContext.stills.fullFrameImage(key, variant);
    return reply.type('image/png').header('Cache-Control', 'private, max-age=1800, immutable').send(image);
  });
  for (const type of ['reference', 'export', 'receipt'] as const) {
    app.route({
      method: ['GET', 'HEAD'],
      url: `/api/jobs/:id/${type}`,
      handler: async (request, reply) => {
        const id = idParams.parse(request.params).id;
        if (jobs.get(id).state !== 'completed') throw new ServiceError('Reference output is not complete.', 409);
        const filename = type === 'receipt' ? 'receipt.json' : `${type}.mp4`;
        if (type !== 'receipt' && jobs.get(id).kind !== type)
          throw new ServiceError('This job has no requested output.', 404);
        await serveRegisteredFile(
          request,
          reply,
          path.join(config.dataDir, 'renders', id, filename),
          type === 'receipt' ? 'application/json' : 'video/mp4',
          type === 'export' ? exportFilename(jobs.get(id).label) : undefined,
        );
      },
    });
  }
  try {
    await access(path.join(config.webDir, 'index.html'));
    await app.register(fastifyStatic, {
      root: config.webDir,
      wildcard: false,
      index: ['index.html'],
      dotfiles: 'deny',
    });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    app.get('/', (_request, reply) =>
      reply.send({ name: 'PasCap', message: 'Use the Vite development page, or build the frontend first.' }),
    );
  }
  return { app, library, audio, jobs, projects, config, mcpToken: mcp };
}
