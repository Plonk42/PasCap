import type { browseFootage, browseMusic, browseRoots } from '../../shared/operations/browse.js';
import type { OperationRunner } from './context.js';

export const runBrowseRoots: OperationRunner<typeof browseRoots> = async ({ footage }) => ({
  roots: await footage.roots(),
});

export const runBrowseFootage: OperationRunner<typeof browseFootage> = ({ footage }, { rootId, directory }) =>
  footage.browse(rootId, directory);

export const runBrowseMusic: OperationRunner<typeof browseMusic> = ({ footage }, { rootId, directory }) =>
  footage.browseAudio(rootId, directory);
