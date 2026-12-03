import { z } from 'zod';
import { described } from '../described.js';
import {
  audioDirectorySchema,
  footageDirectorySchema,
  footageRootSchema,
  referenceDirectorySchema,
} from '../footage.js';
import { defineOperation } from './spec.js';

/** A typed or browsed path on this machine. */
export const localPathSchema = z.string().min(1).max(4096);

const browseInput = z
  .object({
    rootId: described(z.string().min(1).max(128), 'ID of an approved footage root.'),
    directory: described(localPathSchema.optional(), 'Folder inside that root; omitted for the root itself.'),
  })
  .strict();

export const browseRoots = defineOperation({
  name: 'browse_roots',
  title: 'List footage roots',
  description:
    'The approved folders the import and style dialogs may browse, with whether each is available on this machine.',
  input: z.object({}).strict(),
  output: z.object({ roots: z.array(footageRootSchema).max(32) }).strict(),
  access: 'read',
  audience: ['editor'],
});

export const browseFootage = defineOperation({
  name: 'browse_footage',
  title: 'Browse footage',
  description: 'One folder of an approved root: its subfolders, video recordings and images, read in place.',
  input: browseInput,
  output: footageDirectorySchema,
  access: 'read',
  audience: ['editor'],
});

export const browseMusic = defineOperation({
  name: 'browse_music',
  title: 'Browse music',
  description: 'One folder of an approved root: its subfolders and audio files, read in place.',
  input: browseInput,
  output: audioDirectorySchema,
  access: 'read',
  audience: ['editor'],
});

export const browseStyleReferences = defineOperation({
  name: 'browse_style_references',
  title: 'Browse style references',
  description:
    'One folder of an approved root: its subfolders, videos and stills that could become references of a new style.',
  input: browseInput,
  output: referenceDirectorySchema,
  access: 'read',
  audience: ['editor'],
});
