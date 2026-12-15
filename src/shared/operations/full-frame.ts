import { z } from 'zod';
import { described } from '../described.js';
import { frameSchema, idSchema, projectSchema } from '../model.js';
import { defineOperation } from './spec.js';

export const renderFullFrame = defineOperation({
  name: 'render_full_frame',
  title: 'Render a frame at full resolution',
  description:
    'Renders one project frame from the original recordings at the final 4K export size, as that export composes it, graded and as each Original preview shows it. The lossless PNGs are read from `/api/full-frame/<key>/<variant>` until the next render.',
  input: z
    .object({
      document: described(projectSchema, 'The project as the editor shows it.'),
      frame: described(frameSchema, 'Project frame to render.'),
    })
    .strict(),
  output: z
    .object({
      key: idSchema,
      frame: frameSchema,
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    })
    .strict(),
  access: 'read',
  audience: ['editor'],
});
