import { createHash, randomBytes } from 'node:crypto';
import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import {
  briefSchema,
  checkpointSummarySchema,
  MAX_SESSION_EDITS,
  sessionSchema,
  type AssistantSession,
  type Brief,
  type CheckpointSummary,
} from '../shared/assistant-session.js';
import { idSchema, type ProjectDocument } from '../shared/model.js';
import { forEachSerial } from '../shared/serial.js';
import type { AssistantSessionLimits } from './config.js';
import { isNotFound, ServiceError } from './errors.js';
import { assertNoSymlinks } from './files.js';
import { atomicWrite, SerialWriter, type ProjectStore, type ProjectWriter } from './storage.js';

const CHECKPOINT_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{6}$/;
const MAX_CHECKPOINT_BYTES = 17 * 1024 * 1024;
// Keep an old style ID through lease and edit-log writes, but never pass it to an operation.
const savedBriefSchema = briefSchema.safeExtend({ style: idSchema.nullish() });
const sessionFileSchema = sessionSchema.extend({ brief: savedBriefSchema });
type SavedSession = z.output<typeof sessionFileSchema>;

function currentBrief({ style: _style, ...brief }: z.output<typeof savedBriefSchema>): Brief {
  return brief;
}

export const readBriefSchema = savedBriefSchema.transform(currentBrief);

function currentSession(session: SavedSession | null): AssistantSession | null {
  return session && { ...session, brief: currentBrief(session.brief) };
}

const checkpointFileSchema = z
  .object({
    summary: checkpointSummarySchema,
    // Checkpoints taken before the hash existed lack it; it is computed from their document.
    hash: z.string().optional(),
    document: z.unknown(),
  })
  .strict();

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  // Compares UTF-16 code units, so the hash does not depend on the locale.
  const keys = Object.keys(value).sort((left, right) => Number(left > right) - Number(left < right));
  const fields = keys.map((key) => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key]));
  return `{${fields.join(',')}}`;
}

/** Identifies a project's content: every saved bit except the revision, which a restore bumps. */
function contentHash(document: unknown): string {
  const { revision: _revision, ...content } = document as Record<string, unknown>;
  return createHash('sha256').update(canonical(content)).digest('hex');
}

export type SessionStarter = 'user' | 'assistant';

/** The brief's fields that say something, in words. */
function describeBrief(brief: Brief): string {
  const parts = [
    brief.notes && `notes “${brief.notes}”`,
    brief.musicTrackId && `music track ${brief.musicTrackId}`,
    brief.musicId && `music recording ${brief.musicId}`,
    brief.targetSeconds !== null && `target length ${brief.targetSeconds} s`,
    brief.maxJolts !== null && `jolts below ${brief.maxJolts}`,
    brief.minMovement !== null && `movement at least ${brief.minMovement} %/s`,
    brief.maxMovement !== null && `movement at most ${brief.maxMovement} %/s`,
    brief.minFlightSpeed !== null && `flight speed at least ${brief.minFlightSpeed} m/s`,
    brief.maxFlightSpeed !== null && `flight speed at most ${brief.maxFlightSpeed} m/s`,
    brief.maxClips !== null && `at most ${brief.maxClips} clips`,
  ].filter((part): part is string => typeof part === 'string' && part !== '');
  return parts.length ? `Brief: ${parts.join('; ')}.` : 'The brief is empty.';
}

/** A brief saved before maxJolts was named so called it allowedMovement. */
function upgradeBrief(saved: Record<string, unknown>): Record<string, unknown> {
  const brief = saved.brief;
  if (typeof brief !== 'object' || brief === null || !('allowedMovement' in brief)) return saved;
  const { allowedMovement, ...rest } = brief as Record<string, unknown>;
  return { ...saved, brief: { ...rest, maxJolts: allowedMovement } };
}

/** Why a session cannot start beside the active one, and what an assistant can do instead. */
export function activeSessionReason(active: AssistantSession, caller: SessionStarter, revision: number): string {
  if (caller === 'user') return `An assistant session has been active on this project since ${active.startedAt}.`;
  const origin =
    active.startedBy === 'user'
      ? `The user handed this project off to an assistant at ${active.startedAt}: that session is open for you`
      : `An assistant session has been active on this project since ${active.startedAt} (started by an assistant, perhaps you)`;
  return `${origin}, so do not start another. Edit within it with edit (expectedRevision ${revision}) and finish with session_end and your notes. ${describeBrief(active.brief)}`;
}

/**
 * Assistant sessions and checkpoints, stored beside the projects in `<dataDir>/assistant/<id>/`,
 * outside the project document. An active session holds the project's write lease: the user's
 * writes are refused (423) and only the assistant may write, until the user takes over, the
 * assistant finishes or an optional idle lease expires.
 */
export class AssistantSessions {
  readonly #writer = new SerialWriter();
  /** Checkpoint IDs sort by time, so two are never taken in the same millisecond. */
  #lastCheckpoint = 0;
  constructor(
    private readonly dataDir: string,
    private readonly limits: AssistantSessionLimits,
    private readonly projects: ProjectStore,
    private readonly clock: () => number = Date.now,
  ) {
    projects.guardWrites((projectId, writer) => this.#guard(projectId, writer));
  }

  private directory(projectId: string): string {
    return path.join(this.dataDir, 'assistant', idSchema.parse(projectId));
  }
  private sessionFile(projectId: string): string {
    return path.join(this.directory(projectId), 'session.json');
  }
  private now(): string {
    return new Date(this.clock()).toISOString();
  }

  private async read(projectId: string): Promise<SavedSession | null> {
    const filename = this.sessionFile(projectId);
    try {
      if (!(await assertNoSymlinks(filename)).isFile())
        throw new ServiceError('A session must be a regular file.', 500);
      // A picture count briefly kept on the mcp branch (#243) means nothing now.
      const { pictures: _pictures, ...saved } = JSON.parse(await readFile(filename, 'utf8')) as Record<string, unknown>;
      return sessionFileSchema.parse(upgradeBrief(saved));
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }
  private async write(session: SavedSession): Promise<SavedSession> {
    await atomicWrite(
      this.sessionFile(session.projectId),
      `${JSON.stringify(sessionFileSchema.parse(session), null, 2)}\n`,
    );
    return session;
  }

  /** The project's latest session; an active one idle past the lease is ended as expired. */
  current(projectId: string): Promise<AssistantSession | null> {
    return this.#writer.run(async () => currentSession(await this.#current(projectId)));
  }
  async #current(projectId: string): Promise<SavedSession | null> {
    const session = await this.read(projectId);
    if (session?.endedAt !== null) return session;
    const expiry = this.#expiry(session);
    if (expiry === null || this.clock() < expiry) return session;
    return this.write({ ...session, endedAt: new Date(expiry).toISOString(), endedBy: 'expiry' });
  }
  #expiry(session: AssistantSession): number | null {
    return this.limits.leaseMs === null ? null : Date.parse(session.lastActivityAt) + this.limits.leaseMs;
  }
  expiresAt(session: AssistantSession): string | null {
    const expiry = session.endedAt === null ? this.#expiry(session) : null;
    return expiry === null ? null : new Date(expiry).toISOString();
  }

  async #guard(projectId: string, writer: ProjectWriter): Promise<void> {
    const session = await this.current(projectId);
    const active = session !== null && session.endedAt === null;
    if (writer === 'user') {
      if (active)
        throw new ServiceError(
          'An assistant is editing this project. Take over in the editor to edit it again; nothing was saved.',
          423,
        );
      return;
    }
    if (!active) throw new ServiceError(this.#inactiveReason(session), 409);
    await this.touch(projectId);
  }
  #inactiveReason(session: AssistantSession | null): string {
    const restart = 'Start a new session with session_start to edit it again.';
    if (session === null) return 'Start an assistant session with session_start before editing this project.';
    if (session.endedBy === 'user') return `The user took the project back. ${restart}`;
    if (session.endedBy === 'expiry') return `The assistant session ended after a period without activity. ${restart}`;
    return `The assistant session has ended. ${restart}`;
  }

  /** Keeps an active session's lease alive; does nothing without one. */
  touch(projectId: string): Promise<void> {
    return this.#writer.run(async () => {
      const session = await this.#current(projectId);
      if (session?.endedAt === null) await this.write({ ...session, lastActivityAt: this.now() });
    });
  }

  /** Checkpoints the project and takes its write lease, against the revision the starter last read. */
  start(
    projectId: string,
    expectedRevision: number,
    brief: Brief,
    startedBy: SessionStarter,
  ): Promise<AssistantSession> {
    return this.projects.exclusive(async () => {
      const document = await this.projects.load(projectId);
      // An active session comes first: an assistant can edit within it whatever revision it read.
      const previous = await this.current(projectId);
      if (previous?.endedAt === null)
        throw new ServiceError(activeSessionReason(previous, startedBy, document.revision), 409);
      if (document.revision !== expectedRevision)
        throw new ServiceError(
          `The project is at revision ${document.revision}, not ${expectedRevision}: read it again (in the editor, wait until it is saved) before starting a session.`,
          409,
        );
      const checkpoint = await this.#checkpoint(document, 'session-start', null, null);
      const now = this.now();
      return this.#writer.run(() =>
        this.write({
          projectId,
          startedAt: now,
          startedBy,
          lastActivityAt: now,
          brief,
          checkpointId: checkpoint.id,
          edits: [],
          endedAt: null,
          endedBy: null,
          notes: null,
        }),
      );
    });
  }

  /** Ends the active session: the user takes over, or the assistant finishes with notes. */
  end(projectId: string, by: 'user' | 'assistant', notes: string | null): Promise<AssistantSession | null> {
    return this.#writer.run(async () => {
      const session = await this.#current(projectId);
      if (session?.endedAt !== null) {
        if (by === 'assistant') throw new ServiceError(this.#inactiveReason(session), 409);
        return currentSession(session);
      }
      return currentSession(
        await this.write({ ...session, endedAt: this.now(), endedBy: by, notes, lastActivityAt: this.now() }),
      );
    });
  }

  recordEdit(projectId: string, revision: number, types: readonly string[], frame: number | null): Promise<void> {
    return this.#writer.run(async () => {
      const session = await this.#current(projectId);
      if (session?.endedAt !== null) return;
      const at = this.now();
      const edit = { revision, at, commands: types.length, summary: types.join(', '), frame };
      await this.write({ ...session, lastActivityAt: at, edits: [...session.edits, edit].slice(-MAX_SESSION_EDITS) });
    });
  }

  private checkpointFile(projectId: string, checkpointId: string): string {
    if (!CHECKPOINT_ID.test(checkpointId)) throw new ServiceError('Unknown checkpoint.', 404);
    return path.join(this.directory(projectId), 'checkpoints', `${checkpointId}.json`);
  }

  /** Keeps the project as it is, unless a checkpoint of the same content exists: that one is returned. */
  async #checkpoint(
    document: ProjectDocument,
    reason: CheckpointSummary['reason'],
    label: string | null,
    keep: string | null,
  ): Promise<CheckpointSummary> {
    const hash = contentHash(document);
    const existing = (await this.#index(document.id)).find((entry) => entry.hash === hash);
    if (existing) return existing.summary;
    this.#lastCheckpoint = Math.max(this.clock(), this.#lastCheckpoint + 1);
    const createdAt = new Date(this.#lastCheckpoint).toISOString();
    const id = `${createdAt.replaceAll(':', '-').replace('.', '-')}-${randomBytes(3).toString('hex')}`;
    const summary = { id, createdAt, reason, label, revision: document.revision, title: document.title };
    await atomicWrite(this.checkpointFile(document.id, id), `${JSON.stringify({ summary, hash, document })}\n`);
    const session = await this.current(document.id);
    const kept = new Set([id, keep, session?.endedAt === null ? session.checkpointId : null]);
    // Newest first: the oldest unprotected checkpoints go once there are too many.
    const all = await this.checkpoints(document.id);
    const removable = all.filter((checkpoint) => !kept.has(checkpoint.id));
    const excess = all.length - this.limits.checkpoints;
    await forEachSerial(excess > 0 ? removable.slice(-excess) : [], (checkpoint) =>
      rm(this.checkpointFile(document.id, checkpoint.id), { force: true }),
    );
    return summary;
  }

  /** A checkpoint of the project as it is saved now. */
  checkpoint(projectId: string, label: string | null): Promise<CheckpointSummary> {
    return this.projects.exclusive(async () =>
      this.#checkpoint(await this.projects.load(projectId), 'manual', label, null),
    );
  }

  /** The project's checkpoints, newest first. */
  async checkpoints(projectId: string): Promise<CheckpointSummary[]> {
    return (await this.#index(projectId)).map((entry) => entry.summary);
  }

  /** Each checkpoint's summary and content hash, newest first, reading one file at a time. */
  async #index(projectId: string): Promise<{ summary: CheckpointSummary; hash: string }[]> {
    const directory = path.join(this.directory(projectId), 'checkpoints');
    let names: string[];
    try {
      names = await readdir(directory);
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
    const entries: { summary: CheckpointSummary; hash: string }[] = [];
    await forEachSerial(
      names.filter((entry) => CHECKPOINT_ID.test(entry.replace(/\.json$/, ''))),
      async (name) => {
        const { summary, hash, document } = await this.#readCheckpoint(projectId, name.replace(/\.json$/, ''));
        entries.push({ summary, hash: hash ?? contentHash(document) });
      },
    );
    return entries.sort((left, right) => right.summary.id.localeCompare(left.summary.id));
  }

  async #readCheckpoint(projectId: string, checkpointId: string) {
    const filename = this.checkpointFile(projectId, checkpointId);
    try {
      const info = await assertNoSymlinks(filename);
      if (!info.isFile() || info.size > MAX_CHECKPOINT_BYTES) throw new ServiceError('Invalid checkpoint file.', 422);
      return checkpointFileSchema.parse(JSON.parse(await readFile(filename, 'utf8')));
    } catch (error) {
      if (isNotFound(error)) throw new ServiceError('Unknown checkpoint.', 404);
      throw error;
    }
  }

  /** Replaces the project with a checkpoint in one revision, after checkpointing its current state. */
  restore(
    projectId: string,
    checkpointId: string,
    expectedRevision: number,
    writer: ProjectWriter,
    assertSources: (document: ProjectDocument) => Promise<void>,
  ): Promise<ProjectDocument> {
    return this.projects.exclusive(async () => {
      const current = await this.projects.load(projectId);
      // Refused before the current state is checkpointed, so a refusal never displaces an older checkpoint.
      await this.#guard(projectId, writer);
      if (current.revision !== expectedRevision)
        throw new ServiceError(
          `The project is at revision ${current.revision}, not ${expectedRevision}: read it again before restoring.`,
          409,
        );
      const { summary, document } = await this.#readCheckpoint(projectId, checkpointId);
      const restored = this.projects.revive(projectId, document);
      await assertSources(restored);
      await this.#checkpoint(current, 'before-restore', `Before restoring ${summary.createdAt}`, checkpointId);
      return this.projects.writeExclusive({ ...restored, revision: current.revision }, current.revision, writer);
    });
  }

  /** Saves a checkpoint as a new project, leaving the project it belongs to unchanged. */
  async copy(
    projectId: string,
    checkpointId: string,
    title: string,
    assertSources: (document: ProjectDocument) => Promise<void>,
  ): Promise<ProjectDocument> {
    const { document } = await this.#readCheckpoint(projectId, checkpointId);
    const copy = this.projects.decodeFile(document);
    const titled = { ...copy, title };
    await assertSources(titled);
    return this.projects.save(titled, 0);
  }
}
