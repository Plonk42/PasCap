import { assertSourceIdentity } from '../files.js';
import type {
  analyzeMotion,
  importRecordingFolder,
  listRecordings,
  motionAnalysisStatus,
  prepareRecording,
  registerRecordingPath,
  registerRecordings,
  relinkFolder,
  relinkRecording,
} from '../../shared/operations/recordings.js';
import { submitFolderRelink } from '../relink.js';
import type { OperationRunner } from './context.js';

export const runListRecordings: OperationRunner<typeof listRecordings> = async ({ library }) => ({
  assets: library.list(),
  missing: await library.missing(),
});

export const runRegisterRecordings: OperationRunner<typeof registerRecordings> = ({ library, footage }, { paths }) =>
  library.addFilesForEditing(footage.validatePaths(paths));

export const runImportRecordingFolder: OperationRunner<typeof importRecordingFolder> = (
  { library, footage },
  { directory },
) => library.importForEditing(footage.validateManualPath(directory));

export const runRegisterRecordingPath: OperationRunner<typeof registerRecordingPath> = (
  { library, footage },
  { path },
) => library.addForEditing(footage.validateManualPath(path));

export const runPrepareRecording: OperationRunner<typeof prepareRecording> = async (
  { library },
  { mediaId, blackOutDamage },
) => ({ job: await library.prepare(mediaId, blackOutDamage === true) });

export const runRelinkRecording: OperationRunner<typeof relinkRecording> = async (
  { library, footage },
  { mediaId, path },
) => ({ job: library.relink(mediaId, footage.validateManualPath(path)) });

export const runRelinkFolder: OperationRunner<typeof relinkFolder> = async (
  { library, audio, footage },
  { directory },
) => ({
  job: await submitFolderRelink(
    library.jobs,
    library.config.dataDir,
    [library, audio],
    footage.validateManualPath(directory),
  ),
});

export const runMotionAnalysisStatus: OperationRunner<typeof motionAnalysisStatus> = async (
  { library },
  { mediaId },
) => {
  const asset = library.get(mediaId);
  await assertSourceIdentity(asset.sourcePath, asset.fingerprint);
  return { analysis: await library.motion(asset.id), job: library.motionJob(asset.id) };
};

export const runAnalyzeMotion: OperationRunner<typeof analyzeMotion> = async ({ library }, { mediaId }) => ({
  job: library.analyzeMotion(mediaId),
});
