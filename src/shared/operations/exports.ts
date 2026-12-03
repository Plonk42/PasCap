import { z } from 'zod';
import { described } from '../described.js';
import { exportPreflightSchema } from '../export-space.js';
import { exportDocumentSchema, exportOutputNameSchema, exportProfileSchema } from '../export.js';
import { jobSchema } from '../media.js';
import { projectSchema } from '../model.js';
import { defineOperation } from './spec.js';

const exportInput = {
  document: described(exportDocumentSchema, 'The project as the editor shows it, with at least one video clip.'),
  profile: described(exportProfileSchema, 'draft720 (1280 × 720) or final4k (3840 × 2160).'),
};

export const exportPreflight = defineOperation({
  name: 'export_preflight',
  title: 'Check export space',
  description:
    'Checks a project can be exported with a profile and estimates the space the render needs against the free space of the export folder, without reading sources or queuing anything.',
  input: z.object(exportInput).strict(),
  output: z.object({ space: exportPreflightSchema }).strict(),
  access: 'read',
  audience: ['editor'],
});

export const startExport = defineOperation({
  name: 'start_export',
  title: 'Start an export',
  description:
    'Queues the export of a project snapshot with a profile once its space check passes; the finished job links the video and its receipt.',
  input: z
    .object({
      ...exportInput,
      outputName: described(exportOutputNameSchema.optional(), 'Label and download name of the video.'),
    })
    .strict(),
  output: z.object({ job: jobSchema }).strict(),
  access: 'write',
  audience: ['editor'],
});

export const startReference = defineOperation({
  name: 'start_reference',
  title: 'Render a reference',
  description:
    'Queues a native reference render of a project snapshot, to compare with the preview; the finished job links the video and its receipt.',
  input: z.object({ document: described(projectSchema, 'The project as the editor shows it.') }).strict(),
  output: z.object({ job: jobSchema }).strict(),
  access: 'write',
  audience: ['editor'],
});
