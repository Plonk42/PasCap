import type { listImages } from '../../shared/operations/images.js';
import type { OperationRunner } from './context.js';

export const runListImages: OperationRunner<typeof listImages> = async ({ imageLibrary }) => ({
  images: imageLibrary.list(),
  missing: await imageLibrary.missing(),
});
