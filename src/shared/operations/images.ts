import { z } from 'zod';
import { imageAssetSchema } from '../images.js';
import { idSchema } from '../model.js';
import { defineOperation } from './spec.js';

export const listImages = defineOperation({
  name: 'list_images',
  title: 'List images',
  description:
    'Still images registered by an earlier version, which existing projects may still list, and the IDs of those whose original is missing.',
  input: z.object({}).strict(),
  output: z.object({ images: z.array(imageAssetSchema), missing: z.array(idSchema) }).strict(),
  access: 'read',
  audience: ['editor'],
});
