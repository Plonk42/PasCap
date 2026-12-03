import { z } from 'zod';
import { described } from '../described.js';
import { idSchema } from '../model.js';
import { jobSchema } from '../media.js';
import { defineOperation } from './spec.js';

const jobId = described(idSchema, 'ID of the job.');

export const listJobs = defineOperation({
  name: 'list_jobs',
  title: 'List jobs',
  description:
    'Every job of the service queue this session: preparations, analyses, relinks, reference renders and exports, with their state, progress and outputs.',
  input: z.object({}).strict(),
  output: z.object({ jobs: z.array(jobSchema) }).strict(),
  access: 'read',
  audience: ['editor'],
});

export const getJob = defineOperation({
  name: 'get_job',
  title: 'Read a job',
  description: 'One job of the service queue, with its state, progress, error and outputs.',
  input: z.object({ jobId }).strict(),
  output: z.object({ job: jobSchema }).strict(),
  access: 'read',
  audience: ['editor'],
});

export const cancelJob = defineOperation({
  name: 'cancel_job',
  title: 'Cancel a job',
  description: 'Cancels a queued or running job; a finished job stays as it is. Returns the job as it is now.',
  input: z.object({ jobId }).strict(),
  output: z.object({ job: jobSchema }).strict(),
  access: 'write',
  audience: ['editor'],
});
