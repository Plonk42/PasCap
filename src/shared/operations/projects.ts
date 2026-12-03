import { z } from 'zod';
import { described } from '../described.js';
import { frameSchema, idSchema, projectSchema } from '../model.js';
import { projectSummarySchema } from '../projects.js';
import { defineOperation } from './spec.js';

const projectId = described(idSchema, 'ID of the saved project.');
const titleSchema = described(z.string().trim().min(1).max(200), 'Title of the project.');
const documentOutput = z.object({ document: projectSchema }).strict();

export const projectSummaries = defineOperation({
  name: 'project_summaries',
  title: 'List project summaries',
  description:
    'Every saved project for the Projects dialog, most recently saved first, with its revision, clip count and duration in frames; one this build cannot open carries the reason.',
  input: z.object({}).strict(),
  output: z.object({ projects: z.array(projectSummarySchema) }).strict(),
  access: 'read',
  audience: ['editor'],
});

export const loadProject = defineOperation({
  name: 'load_project',
  title: 'Load a project',
  description: 'The whole saved project document, upgraded to the current schema in memory when it is older.',
  input: z.object({ projectId }).strict(),
  output: documentOutput,
  access: 'read',
  audience: ['editor'],
});

export const createProject = defineOperation({
  name: 'create_project',
  title: 'Create a project',
  description: 'Saves a new empty project with a title and returns it.',
  input: z.object({ title: titleSchema }).strict(),
  output: documentOutput,
  access: 'write',
  audience: ['editor'],
});

export const saveProject = defineOperation({
  name: 'save_project',
  title: 'Save a project',
  description:
    'Replaces a saved project with the document of the editor when its saved revision is still the expected one, and returns it with the next revision.',
  input: z
    .object({
      document: described(projectSchema, 'The whole project; its ID names the saved project.'),
      expectedRevision: described(frameSchema, 'The saved revision this document was edited from.'),
    })
    .strict(),
  output: documentOutput,
  access: 'write',
  audience: ['editor'],
});

export const renameProject = defineOperation({
  name: 'rename_project',
  title: 'Rename a project',
  description: 'Changes the title of a saved project when its saved revision is still the expected one.',
  input: z
    .object({
      projectId,
      title: titleSchema,
      expectedRevision: described(frameSchema, 'The saved revision the user renamed.'),
    })
    .strict(),
  output: documentOutput,
  access: 'write',
  audience: ['editor'],
});

export const deleteProject = defineOperation({
  name: 'delete_project',
  title: 'Delete a project',
  description:
    'Deletes a saved project when its saved revision is still the expected one; recordings and caches stay registered.',
  input: z
    .object({
      projectId,
      expectedRevision: described(
        frameSchema.nullable(),
        'The saved revision the user chose to delete; null for a project this build cannot open.',
      ),
    })
    .strict(),
  output: z.object({ deleted: z.literal(true) }).strict(),
  access: 'write',
  audience: ['editor'],
});

export const importProject = defineOperation({
  name: 'import_project',
  title: 'Import a project file',
  description:
    'Saves an opened project file as a new project with a new ID, upgraded to the current schema; it must use only imported recordings, music and images.',
  input: z.object({ document: described(z.unknown(), 'The parsed content of the project file.') }).strict(),
  output: documentOutput,
  access: 'write',
  audience: ['editor'],
});
