import { z } from 'zod';
import { colorSchema } from './color.js';
import { idSchema } from './model.js';

export const MAX_SAVED_COLOR_LOOKS = 256;
export const MAX_COLOR_LOOK_NAME_LENGTH = 80;

export const colorLookNameSchema = z
  .string()
  .min(1)
  .max(MAX_COLOR_LOOK_NAME_LENGTH)
  .refine((name) => name === name.trim(), 'Look names cannot start or end with whitespace.');

export const colorLookNameInputSchema = z.string().trim().min(1).max(MAX_COLOR_LOOK_NAME_LENGTH);

export const savedColorLookSchema = z
  .object({
    id: idSchema,
    name: colorLookNameSchema,
    color: colorSchema,
  })
  .strict();
export type SavedColorLook = z.infer<typeof savedColorLookSchema>;

export const colorLooksFileSchema = z
  .object({
    version: z.literal(1),
    looks: z.array(savedColorLookSchema).max(MAX_SAVED_COLOR_LOOKS),
  })
  .strict()
  .superRefine(({ looks }, context) => {
    const ids = new Set<string>();
    const names = new Set<string>();
    looks.forEach((look, index) => {
      if (ids.has(look.id))
        context.addIssue({ code: 'custom', path: ['looks', index, 'id'], message: 'Look IDs must be unique.' });
      if (names.has(look.name.toLowerCase()))
        context.addIssue({ code: 'custom', path: ['looks', index, 'name'], message: 'Look names must be unique.' });
      ids.add(look.id);
      names.add(look.name.toLowerCase());
    });
  });
