import { z } from 'zod';
import { described } from '../described.js';
import { MAX_FOOTAGE_FILES } from '../footage.js';
import { jobSchema, mediaAssetSchema } from '../media.js';
import { idSchema } from '../model.js';
import { motionAnalysisSchema } from '../motion-analysis.js';
import { localPathSchema } from './browse.js';
import { defineOperation } from './spec.js';

const mediaId = described(idSchema, 'ID of a registered video recording.');
const jobOutput = z.object({ job: jobSchema }).strict();

/** What registering several recordings did: added, already known, refused, and the preparations it queued. */
export const importResultSchema = z
  .object({
    assets: z.array(mediaAssetSchema),
    errors: z.array(z.object({ path: z.string(), message: z.string() })),
    ignored: z.number().int().nonnegative(),
    added: z.number().int().nonnegative(),
    existing: z.number().int().nonnegative(),
    jobs: z.array(jobSchema),
    queueErrors: z.array(z.object({ mediaId: z.string(), message: z.string() })),
  })
  .strict();

export const listRecordings = defineOperation({
  name: 'list_recordings',
  title: 'List recordings',
  description:
    'Every registered video recording with its metadata and preparation, and the IDs of those whose original is missing.',
  input: z.object({}).strict(),
  output: z.object({ assets: z.array(mediaAssetSchema), missing: z.array(idSchema) }).strict(),
  access: 'read',
  audience: ['editor'],
});

export const registerRecordings = defineOperation({
  name: 'register_recordings',
  title: 'Register recordings',
  description:
    'Registers video recordings chosen in an approved root, read in place, and queues the preparation of the new ones.',
  input: z
    .object({
      paths: described(
        z.array(localPathSchema).min(1).max(MAX_FOOTAGE_FILES),
        'Recordings inside an approved footage root.',
      ),
    })
    .strict(),
  output: importResultSchema,
  access: 'write',
  audience: ['editor'],
});

export const importRecordingFolder = defineOperation({
  name: 'import_recording_folder',
  title: 'Import a recording folder',
  description:
    'Registers every video recording found below a typed folder, read in place, and queues the preparation of the new ones.',
  input: z.object({ directory: described(localPathSchema, 'Absolute folder on this machine.') }).strict(),
  output: importResultSchema,
  access: 'write',
  audience: ['editor'],
});

export const registerRecordingPath = defineOperation({
  name: 'register_recording_path',
  title: 'Register a recording path',
  description:
    'Registers one typed video recording, read in place, and queues its preparation unless it was already registered.',
  input: z.object({ path: described(localPathSchema, 'Absolute recording path on this machine.') }).strict(),
  output: z.object({ asset: mediaAssetSchema, job: jobSchema.nullable() }).strict(),
  access: 'write',
  audience: ['editor'],
});

export const prepareRecording = defineOperation({
  name: 'prepare_recording',
  title: 'Prepare a recording',
  description: 'Queues the editing proxy, thumbnails and checks of a registered video recording.',
  input: z
    .object({
      mediaId,
      blackOutDamage: described(
        z.boolean().optional(),
        'Prepare a recording with undecodable stretches by showing them black.',
      ),
    })
    .strict(),
  output: jobOutput,
  access: 'write',
  audience: ['editor'],
});

export const relinkRecording = defineOperation({
  name: 'relink_recording',
  title: 'Relink a recording',
  description:
    'Queues a full-content check of a moved copy of a video recording; the recording points to it once the job confirms the same bytes.',
  input: z.object({ mediaId, path: described(localPathSchema, 'Absolute path of the moved copy.') }).strict(),
  output: jobOutput,
  access: 'write',
  audience: ['editor'],
});

export const relinkFolder = defineOperation({
  name: 'relink_folder',
  title: 'Relink from a folder',
  description:
    'Queues one search below a folder for every video and music recording whose original is missing, relinking the exact copies it finds.',
  input: z.object({ directory: described(localPathSchema, 'Absolute folder to search.') }).strict(),
  output: jobOutput,
  access: 'write',
  audience: ['editor'],
});

export const motionAnalysisStatus = defineOperation({
  name: 'motion_analysis_status',
  title: 'Read motion analysis',
  description:
    'The cached camera-motion analysis of the current proxy of a recording, or null, and its queued or running job.',
  input: z.object({ mediaId }).strict(),
  output: z.object({ analysis: motionAnalysisSchema.nullable(), job: jobSchema.nullable() }).strict(),
  access: 'read',
  audience: ['editor'],
});

export const analyzeMotion = defineOperation({
  name: 'analyze_motion',
  title: 'Analyze camera motion',
  description: 'Queues the camera-motion analysis of a prepared recording that steady-range suggestions need.',
  input: z.object({ mediaId }).strict(),
  output: jobOutput,
  access: 'write',
  audience: ['editor'],
});
