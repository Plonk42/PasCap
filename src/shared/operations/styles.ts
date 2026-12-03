import { z } from 'zod';
import { described } from '../described.js';
import { idSchema } from '../model.js';
import { MAX_STYLE_REFERENCES, styleNameSchema, styleSummarySchema } from '../styles.js';
import { localPathSchema } from './browse.js';
import { defineOperation } from './spec.js';

export const listStyles = defineOperation({
  name: 'list_styles',
  title: 'List styles',
  description:
    "List the styles the user registered from their own finished edits (reference videos or stills), with the file names of their references. estimate kind match with style moves Auto's correction towards a style's tone and color; the session brief may name the style the user wants.",
  input: z.object({}).strict(),
  output: z.object({ styles: z.array(styleSummarySchema) }).strict(),
  access: 'read',
  audience: ['editor', 'assistant'],
});

export const createStyle = defineOperation({
  name: 'create_style',
  title: 'Create a style',
  description:
    'Registers a style measured on reference videos or stills chosen in an approved root, read in place; measuring them can take a while.',
  input: z
    .object({
      name: described(styleNameSchema, 'Name the user gives the style.'),
      paths: described(
        z.array(localPathSchema).min(1).max(MAX_STYLE_REFERENCES),
        'Reference videos or stills inside an approved footage root.',
      ),
    })
    .strict(),
  output: z.object({ style: styleSummarySchema }).strict(),
  access: 'write',
  audience: ['editor'],
});

export const deleteStyle = defineOperation({
  name: 'delete_style',
  title: 'Delete a style',
  description: 'Removes a registered style; its reference files are never touched.',
  input: z.object({ styleId: described(idSchema, 'ID of the registered style.') }).strict(),
  output: z.object({ deleted: z.literal(true) }).strict(),
  access: 'write',
  audience: ['editor'],
});
