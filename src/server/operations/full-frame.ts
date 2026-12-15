import type { renderFullFrame } from '../../shared/operations/full-frame.js';
import { assertSourceRanges } from '../project-sources.js';
import type { OperationRunner } from './context.js';

export const runRenderFullFrame: OperationRunner<typeof renderFullFrame> = async (
  { stills, library, audio, imageLibrary, signal },
  { document, frame },
) => {
  assertSourceRanges(document, library, audio, imageLibrary);
  return stills.fullFrame(document, frame, signal ?? new AbortController().signal);
};
