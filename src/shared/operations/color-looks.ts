import { z } from 'zod';
import { colorLookNameInputSchema, savedColorLookSchema } from '../color-looks.js';
import { colorSchema } from '../color.js';
import { described } from '../described.js';
import { idSchema } from '../model.js';
import { defineOperation } from './spec.js';

export const listColorLooks = defineOperation({
  name: 'list_color_looks',
  title: 'List saved looks',
  description:
    'Lists reusable Color looks by ID, name and complete Color settings. Use a look ID with color-patch to apply it to one adjustment at an Intensity.',
  input: z.object({}).strict(),
  output: z.object({ looks: z.array(savedColorLookSchema) }).strict(),
  access: 'read',
  audience: ['editor', 'assistant'],
});

export const saveColorLook = defineOperation({
  name: 'save_color_look',
  title: 'Save a look',
  description: 'Saves complete Color settings under a unique name for reuse. This does not change any project.',
  input: z
    .object({
      name: described(colorLookNameInputSchema, 'Unique non-empty name for this saved look, up to 80 characters.'),
      color: described(colorSchema, 'Complete Color settings to save, including HSL and curves but not keyframes.'),
    })
    .strict(),
  output: z.object({ look: savedColorLookSchema }).strict(),
  access: 'write',
  audience: ['editor'],
});

export const renameColorLook = defineOperation({
  name: 'rename_color_look',
  title: 'Rename a look',
  description: 'Renames a saved Color look without changing projects or its Color settings.',
  input: z
    .object({
      id: described(idSchema, 'ID of the saved look to rename.'),
      name: described(colorLookNameInputSchema, 'New unique non-empty name, up to 80 characters.'),
    })
    .strict(),
  output: z.object({ look: savedColorLookSchema }).strict(),
  access: 'write',
  audience: ['editor'],
});

export const deleteColorLook = defineOperation({
  name: 'delete_color_look',
  title: 'Delete a look',
  description: 'Deletes a saved Color look from the local registry. It does not change projects.',
  input: z.object({ id: described(idSchema, 'ID of the saved look to delete.') }).strict(),
  output: z.object({ id: idSchema }).strict(),
  access: 'write',
  audience: ['editor'],
});
