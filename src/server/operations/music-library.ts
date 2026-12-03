import { assertSourceIdentity } from '../files.js';
import type {
  analyzeMusic,
  listMusic,
  musicAnalysisStatus,
  prepareMusic,
  registerMusic,
  registerMusicPath,
  relinkMusic,
} from '../../shared/operations/music-library.js';
import type { OperationRunner } from './context.js';

export const runListMusic: OperationRunner<typeof listMusic> = async ({ audio }) => ({
  assets: await audio.availableList(),
  missing: await audio.missing(),
});

export const runRegisterMusic: OperationRunner<typeof registerMusic> = ({ audio, footage }, { path }) =>
  audio.register(footage.validateAudioPath(path));

export const runRegisterMusicPath: OperationRunner<typeof registerMusicPath> = ({ audio }, { path }) =>
  audio.register(path);

export const runPrepareMusic: OperationRunner<typeof prepareMusic> = async ({ audio }, { mediaId }) => ({
  job: await audio.prepare(mediaId),
});

export const runRelinkMusic: OperationRunner<typeof relinkMusic> = async ({ audio, footage }, { mediaId, path }) => ({
  job: await audio.relink(mediaId, footage.validateManualPath(path)),
});

export const runMusicAnalysisStatus: OperationRunner<typeof musicAnalysisStatus> = async ({ audio }, { mediaId }) => {
  const asset = audio.get(mediaId);
  await assertSourceIdentity(asset.sourcePath, asset.fingerprint);
  return { analysis: await audio.analysis(asset.id), job: audio.analysisJob(asset.id) };
};

export const runAnalyzeMusic: OperationRunner<typeof analyzeMusic> = async ({ audio }, { mediaId }) => ({
  job: audio.analyze(mediaId),
});
