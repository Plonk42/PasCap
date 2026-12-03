import type { exportPreflight, startExport, startReference } from '../../shared/operations/exports.js';
import { requireExportReserve } from '../export-space.js';
import { preflightExport, startExport as queueExport } from '../export.js';
import { startReference as queueReference } from '../reference.js';
import type { OperationRunner } from './context.js';

export const runExportPreflight: OperationRunner<typeof exportPreflight> = async (
  { library, audio },
  { document, profile },
) => ({ space: await preflightExport(document, profile, library, (id) => audio.get(id)) });

export const runStartExport: OperationRunner<typeof startExport> = async (
  { library, audio },
  { document, profile, outputName },
) => {
  requireExportReserve(await preflightExport(document, profile, library, (id) => audio.get(id)));
  return { job: queueExport(document, profile, library, (id) => audio.get(id), outputName) };
};

export const runStartReference: OperationRunner<typeof startReference> = async ({ library }, { document }) => ({
  job: queueReference(document, library),
});
