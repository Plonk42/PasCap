import { z } from 'zod';
import { briefInputSchema, checkpointSummarySchema, MAX_SESSION_NOTES, sessionSchema } from '../assistant-session.js';
import { referencedEditCommandSchema } from '../command-schema.js';
import { described } from '../described.js';
import { frameSchema, idSchema } from '../model.js';
import { editChangesSchema, MAX_EDIT_COMMANDS } from './edit.js';
import { defineOperation } from './spec.js';
import { durationSchema } from './timecode.js';

const projectId = described(idSchema, 'ID of the saved project.');
const expectedRevision = described(frameSchema, 'Revision you last read, from describe_project.');

export const sessionViewSchema = sessionSchema
  .extend({
    brief: briefInputSchema,
    active: described(z.boolean(), 'True while the session holds the write lease.'),
    expiresAt: described(
      z.string().nullable(),
      'When the lease ends without activity; null once ended or when it never expires.',
    ),
  })
  .strict();

export const sessionStart = defineOperation({
  name: 'session_start',
  title: 'Start assistant session',
  description:
    "Take the project's write lease for an assistant session, after checkpointing it, so the editor follows your edits read-only until the user takes over or you call session_end. Required before edit, checkpoint_restore or any write. Pass the user's brief from the conversation. Refused while another session is active or when the revision is stale. The session lasts until the user takes over or you call session_end, unless the service ends idle sessions (expiresAt).",
  input: z
    .object({
      projectId,
      expectedRevision,
      brief: described(
        briefInputSchema.default(briefInputSchema.parse({})),
        "The user's brief, from what they asked; every field is optional.",
      ),
    })
    .strict(),
  output: sessionViewSchema,
  access: 'write',
  additive: true,
  audience: ['editor', 'assistant'],
});

export const sessionStatus = defineOperation({
  name: 'session_status',
  title: 'Read assistant session',
  description:
    "Read the project's latest assistant session (null if none): whether it is active, its brief, its edit log and the notes it ended with, the project's saved revision and its checkpoints, newest first.",
  input: z
    .object({
      projectId,
      checkpoints: described(z.boolean().default(true), 'False leaves out the checkpoint list.'),
    })
    .strict(),
  output: z
    .object({
      session: sessionViewSchema.nullable(),
      revision: described(frameSchema, "The project's saved revision."),
      checkpoints: z.array(checkpointSummarySchema),
    })
    .strict(),
  access: 'read',
  audience: ['editor', 'assistant'],
});

export const sessionEnd = defineOperation({
  name: 'session_end',
  title: 'End assistant session',
  description:
    'End the active assistant session and give the project back to the user, with notes: what you built, the choices you made and anything the user should look at. From the editor it is the Take over action.',
  input: z
    .object({
      projectId,
      notes: described(z.string().max(MAX_SESSION_NOTES).nullable().default(null), 'Notes for the user.'),
    })
    .strict(),
  output: z.object({ session: sessionViewSchema.nullable() }).strict(),
  access: 'write',
  additive: true,
  audience: ['editor', 'assistant'],
});

export const checkpoint = defineOperation({
  name: 'checkpoint',
  title: 'Save checkpoint',
  description:
    'Keep a copy of the project as it is saved now, to restore later with checkpoint_restore; only the most recent checkpoints of a project are kept. When a checkpoint with the same content (revision aside) exists, that one is returned instead of a duplicate.',
  input: z
    .object({ projectId, label: described(z.string().max(200).nullable().default(null), 'Short name for it.') })
    .strict(),
  output: checkpointSummarySchema,
  access: 'write',
  additive: true,
  idempotent: true,
  audience: ['editor', 'assistant'],
});

export const checkpointRestore = defineOperation({
  name: 'checkpoint_restore',
  title: 'Restore checkpoint',
  description:
    'Replace the project with one of its checkpoints, as one new revision; the current state is checkpointed first, so it can be restored in turn.',
  input: z
    .object({ projectId, expectedRevision, checkpointId: described(z.string(), 'ID from session_status.') })
    .strict(),
  output: z.object({ revision: frameSchema, duration: durationSchema }).strict(),
  access: 'write',
  audience: ['editor', 'assistant'],
});

export const checkpointCopy = defineOperation({
  name: 'checkpoint_copy',
  title: 'Copy checkpoint as a new project',
  description:
    "Save one of the project's checkpoints as a new project with its own ID, leaving the project unchanged; returns the new project.",
  input: z
    .object({
      projectId,
      checkpointId: described(z.string(), 'ID from session_status.'),
      title: described(z.string().trim().min(1).max(200), 'Title of the new project.'),
    })
    .strict(),
  output: z.object({ projectId: idSchema, title: z.string() }).strict(),
  access: 'write',
  additive: true,
  audience: ['editor'],
});

export const previewEdits = defineOperation({
  name: 'preview_edits',
  title: 'Preview edits',
  description: `Try up to ${MAX_EDIT_COMMANDS} edit commands against the saved project without saving: the same checks as edit, including the session rules, and the resulting duration, clip count and what would change (as edit reports it), or the first rejected command's reason.`,
  input: z
    .object({
      projectId,
      commands: z
        .array(referencedEditCommandSchema)
        .min(1)
        .max(MAX_EDIT_COMMANDS)
        .meta({ description: 'Commands applied in order.' }),
    })
    .strict(),
  output: z
    .object({
      revision: described(frameSchema, 'The saved revision the commands were tried against.'),
      duration: durationSchema,
      clipCount: z.number().int().nonnegative(),
      changes: editChangesSchema,
    })
    .strict(),
  access: 'read',
  audience: ['editor', 'assistant'],
});
