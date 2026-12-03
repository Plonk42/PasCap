import type { listImages, registerImagePath, registerImages } from '../../shared/operations/images.js';
import type { OperationRunner } from './context.js';

export const runListImages: OperationRunner<typeof listImages> = async ({ imageLibrary }) => ({
  images: imageLibrary.list(),
  missing: await imageLibrary.missing(),
});

export const runRegisterImages: OperationRunner<typeof registerImages> = ({ imageLibrary, footage }, { paths }) =>
  imageLibrary.register(paths.map((filename) => footage.validateImagePath(filename)));

export const runRegisterImagePath: OperationRunner<typeof registerImagePath> = ({ imageLibrary, footage }, { path }) =>
  imageLibrary.register([footage.validateManualPath(path)]);
