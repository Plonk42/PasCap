import { z } from 'zod';
import { described } from '../described.js';
import { MAX_FOOTAGE_FILES } from '../footage.js';
import { imageAssetSchema, imageRegistrationSchema } from '../images.js';
import { idSchema } from '../model.js';
import { localPathSchema } from './browse.js';
import { defineOperation } from './spec.js';

export const listImages = defineOperation({
  name: 'list_images',
  title: 'List images',
  description:
    'Every registered image that can serve as a color reference, and the IDs of those whose original is missing.',
  input: z.object({}).strict(),
  output: z.object({ images: z.array(imageAssetSchema), missing: z.array(idSchema) }).strict(),
  access: 'read',
  audience: ['editor'],
});

export const registerImages = defineOperation({
  name: 'register_images',
  title: 'Register images',
  description: 'Registers images chosen in an approved root, read in place; each refused one carries the reason.',
  input: z
    .object({
      paths: described(
        z.array(localPathSchema).min(1).max(MAX_FOOTAGE_FILES),
        'Images inside an approved footage root.',
      ),
    })
    .strict(),
  output: imageRegistrationSchema,
  access: 'write',
  audience: ['editor'],
});

export const registerImagePath = defineOperation({
  name: 'register_image_path',
  title: 'Register an image path',
  description: 'Registers one typed image, read in place; a refused one carries the reason.',
  input: z.object({ path: described(localPathSchema, 'Absolute image path on this machine.') }).strict(),
  output: imageRegistrationSchema,
  access: 'write',
  audience: ['editor'],
});
