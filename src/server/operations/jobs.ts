import type { cancelJob, getJob, listJobs } from '../../shared/operations/jobs.js';
import type { OperationRunner } from './context.js';

export const runListJobs: OperationRunner<typeof listJobs> = async ({ jobs }) => ({ jobs: jobs.list() });

export const runGetJob: OperationRunner<typeof getJob> = async ({ jobs }, { jobId }) => ({ job: jobs.get(jobId) });

export const runCancelJob: OperationRunner<typeof cancelJob> = async ({ jobs }, { jobId }) => {
  jobs.cancel(jobId);
  return { job: jobs.get(jobId) };
};
