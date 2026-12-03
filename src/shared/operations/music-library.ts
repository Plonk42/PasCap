import { z } from 'zod';
import { audioAssetSchema } from '../audio.js';
import { described } from '../described.js';
import { jobSchema } from '../media.js';
import { idSchema } from '../model.js';
import { musicAnalysisSchema } from '../music-analysis.js';
import { localPathSchema } from './browse.js';
import { defineOperation } from './spec.js';

const mediaId = described(idSchema, 'ID of a registered music recording.');
const jobOutput = z.object({ job: jobSchema }).strict();
const registration = z.object({ asset: audioAssetSchema, job: jobSchema }).strict();

export const listMusic = defineOperation({
  name: 'list_music',
  title: 'List music',
  description:
    'Every registered music recording with its metadata and preparation, and the IDs of those whose original is missing.',
  input: z.object({}).strict(),
  output: z.object({ assets: z.array(audioAssetSchema), missing: z.array(idSchema) }).strict(),
  access: 'read',
  audience: ['editor'],
});

export const registerMusic = defineOperation({
  name: 'register_music',
  title: 'Register music',
  description:
    'Registers an audio file chosen in an approved root, read in place, and queues the preparation of its playback cache.',
  input: z.object({ path: described(localPathSchema, 'Audio file inside an approved footage root.') }).strict(),
  output: registration,
  access: 'write',
  audience: ['editor'],
});

export const registerMusicPath = defineOperation({
  name: 'register_music_path',
  title: 'Register a music path',
  description: 'Registers one typed audio file, read in place, and queues the preparation of its playback cache.',
  input: z.object({ path: described(localPathSchema, 'Absolute audio file path on this machine.') }).strict(),
  output: registration,
  access: 'write',
  audience: ['editor'],
});

export const prepareMusic = defineOperation({
  name: 'prepare_music',
  title: 'Prepare music',
  description: 'Queues the playback cache and waveform of a registered music recording.',
  input: z.object({ mediaId }).strict(),
  output: jobOutput,
  access: 'write',
  audience: ['editor'],
});

export const relinkMusic = defineOperation({
  name: 'relink_music',
  title: 'Relink music',
  description:
    'Queues a full-content check of a moved copy of a music recording; the recording points to it once the job confirms the same bytes.',
  input: z.object({ mediaId, path: described(localPathSchema, 'Absolute path of the moved copy.') }).strict(),
  output: jobOutput,
  access: 'write',
  audience: ['editor'],
});

export const musicAnalysisStatus = defineOperation({
  name: 'music_analysis_status',
  title: 'Read music analysis',
  description:
    'The cached tempo, beat, hit and section analysis of the current music cache, or null, and its queued or running job.',
  input: z.object({ mediaId }).strict(),
  output: z.object({ analysis: musicAnalysisSchema.nullable(), job: jobSchema.nullable() }).strict(),
  access: 'read',
  audience: ['editor'],
});

export const analyzeMusic = defineOperation({
  name: 'analyze_music',
  title: 'Analyze music',
  description: 'Queues the tempo, beat, hit and section analysis of a prepared music recording.',
  input: z.object({ mediaId }).strict(),
  output: jobOutput,
  access: 'write',
  audience: ['editor'],
});
