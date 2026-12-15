import type { FastifyInstance } from 'fastify';
import { operations, type Operation } from '../../shared/operations/index.js';
import { ServiceError } from '../errors.js';
import { runAutoEdit, runAutoEditResult, runAutoEditStart } from './auto-edit.js';
import { runBrowseFootage, runBrowseMusic, runBrowseRoots, runBrowseStyleReferences } from './browse.js';
import type { OperationRunner, OperationRunners, ServiceContext, ServiceResources } from './context.js';
import { runDescribeProject } from './describe-project.js';
import { runDescribeRecording } from './describe-recording.js';
import { runDescribeTrack } from './describe-track.js';
import { runEdit } from './edit.js';
import { runEstimate } from './estimate.js';
import { runExportPreflight, runStartExport, runStartReference } from './exports.js';
import { runRenderFullFrame } from './full-frame.js';
import { runHandOffReadiness } from './hand-off.js';
import { runListImages, runRegisterImagePath, runRegisterImages } from './images.js';
import { runCancelJob, runGetJob, runListJobs } from './jobs.js';
import { runListProjects } from './list-projects.js';
import { runCheckAlignment, runMusicAnalysis, runSnapCutsToBeats } from './music.js';
import {
  runAnalyzeMusic,
  runListMusic,
  runMusicAnalysisStatus,
  runPrepareMusic,
  runRegisterMusic,
  runRegisterMusicPath,
  runRelinkMusic,
} from './music-library.js';
import { runMusicWaveform } from './music-waveform.js';
import { runCompareRecordings, runRecordingSheet, runReferenceStill, runStill, runTimelineSheet } from './pictures.js';
import {
  runCreateProject,
  runDeleteProject,
  runImportProject,
  runLoadProject,
  runProjectSummaries,
  runSaveProject,
} from './projects.js';
import {
  runAnalyzeMotion,
  runImportRecordingFolder,
  runListRecordings,
  runMotionAnalysisStatus,
  runPrepareRecording,
  runRegisterRecordingPath,
  runRegisterRecordings,
  runRelinkFolder,
  runRelinkRecording,
} from './recordings.js';
import {
  runCheckpoint,
  runCheckpointCopy,
  runCheckpointRestore,
  runPreviewEdits,
  runSessionEnd,
  runSessionStart,
  runSessionStatus,
} from './sessions.js';
import { runCreateStyle, runDeleteStyle, runListStyles } from './styles.js';

export const runners: OperationRunners = {
  list_projects: runListProjects,
  describe_project: runDescribeProject,
  describe_track: runDescribeTrack,
  describe_recording: runDescribeRecording,
  music_analysis: runMusicAnalysis,
  check_alignment: runCheckAlignment,
  snap_cuts_to_beats: runSnapCutsToBeats,
  session_start: runSessionStart,
  session_status: runSessionStatus,
  session_end: runSessionEnd,
  edit: runEdit,
  preview_edits: runPreviewEdits,
  checkpoint: runCheckpoint,
  checkpoint_restore: runCheckpointRestore,
  checkpoint_copy: runCheckpointCopy,
  hand_off_readiness: runHandOffReadiness,
  music_waveform: runMusicWaveform,
  still: runStill,
  timeline_sheet: runTimelineSheet,
  recording_sheet: runRecordingSheet,
  reference_still: runReferenceStill,
  compare_recordings: runCompareRecordings,
  estimate: runEstimate,
  list_styles: runListStyles,
  auto_edit: runAutoEdit,
  auto_edit_start: runAutoEditStart,
  auto_edit_result: runAutoEditResult,
  project_summaries: runProjectSummaries,
  load_project: runLoadProject,
  create_project: runCreateProject,
  save_project: runSaveProject,
  delete_project: runDeleteProject,
  import_project: runImportProject,
  browse_roots: runBrowseRoots,
  browse_footage: runBrowseFootage,
  browse_music: runBrowseMusic,
  browse_style_references: runBrowseStyleReferences,
  list_recordings: runListRecordings,
  register_recordings: runRegisterRecordings,
  register_recording_path: runRegisterRecordingPath,
  import_recording_folder: runImportRecordingFolder,
  prepare_recording: runPrepareRecording,
  relink_recording: runRelinkRecording,
  relink_folder: runRelinkFolder,
  motion_analysis_status: runMotionAnalysisStatus,
  analyze_motion: runAnalyzeMotion,
  list_music: runListMusic,
  register_music: runRegisterMusic,
  register_music_path: runRegisterMusicPath,
  prepare_music: runPrepareMusic,
  relink_music: runRelinkMusic,
  music_analysis_status: runMusicAnalysisStatus,
  analyze_music: runAnalyzeMusic,
  list_images: runListImages,
  register_images: runRegisterImages,
  register_image_path: runRegisterImagePath,
  create_style: runCreateStyle,
  delete_style: runDeleteStyle,
  list_jobs: runListJobs,
  get_job: runGetJob,
  cancel_job: runCancelJob,
  export_preflight: runExportPreflight,
  start_export: runStartExport,
  start_reference: runStartReference,
  render_full_frame: runRenderFullFrame,
};

export async function runOperation(operation: Operation, context: ServiceContext, input: unknown): Promise<unknown> {
  const run = runners[operation.name] as OperationRunner<Operation>;
  const output = operation.output.safeParse(await run(context, operation.input.parse(input)));
  if (!output.success)
    throw new ServiceError(`The ${operation.name} operation returned an invalid result: ${output.error.message}`, 500);
  return output.data;
}

/** `POST /api/ops/<name>` for every operation, behind the service's loopback and client guards. */
export function registerOperations(app: FastifyInstance, resources: ServiceResources): void {
  for (const operation of operations) {
    app.post(`/api/ops/${operation.name}`, async (request, reply) => {
      const closed = new AbortController();
      reply.raw.once('close', () => {
        if (!reply.raw.writableFinished) closed.abort();
      });
      return runOperation(operation, { ...resources, caller: 'editor', signal: closed.signal }, request.body);
    });
  }
}
