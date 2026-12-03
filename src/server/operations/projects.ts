import type {
  createProject,
  deleteProject,
  importProject,
  loadProject,
  projectSummaries,
  renameProject,
  saveProject,
} from '../../shared/operations/projects.js';
import { ServiceError } from '../errors.js';
import { assertProjectSources } from '../project-sources.js';
import { writerOf, type OperationRunner } from './context.js';

export const runProjectSummaries: OperationRunner<typeof projectSummaries> = async ({ projects }) => ({
  projects: await projects.list(),
});

export const runLoadProject: OperationRunner<typeof loadProject> = async ({ projects }, { projectId }) => ({
  document: await projects.load(projectId),
});

export const runCreateProject: OperationRunner<typeof createProject> = async ({ projects }, { title }) => ({
  document: await projects.create(title),
});

export const runSaveProject: OperationRunner<typeof saveProject> = async (
  { projects, library, audio, imageLibrary, caller },
  { document, expectedRevision },
) => {
  await assertProjectSources(document, library, audio, imageLibrary);
  return { document: await projects.save(document, expectedRevision, writerOf(caller)) };
};

export const runRenameProject: OperationRunner<typeof renameProject> = async (
  { projects },
  { projectId, title, expectedRevision },
) => ({ document: await projects.rename(projectId, title, expectedRevision) });

export const runDeleteProject: OperationRunner<typeof deleteProject> = async (
  { projects },
  { projectId, expectedRevision },
) => {
  await projects.delete(projectId, expectedRevision);
  return { deleted: true };
};

export const runImportProject: OperationRunner<typeof importProject> = async (
  { projects, library, audio, imageLibrary },
  { document: value },
) => {
  const document = projects.decodeFile(value);
  try {
    await assertProjectSources(document, library, audio, imageLibrary);
  } catch (error) {
    if (!(error instanceof ServiceError && error.statusCode === 404)) throw error;
    throw new ServiceError(
      'This project file uses recordings, music or images that are not imported in this PasCap service. Nothing was created.',
      422,
    );
  }
  return { document: await projects.save(document, 0) };
};
