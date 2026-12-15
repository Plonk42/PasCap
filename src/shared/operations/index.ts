import type { z } from 'zod';
import { autoEdit, autoEditResult, autoEditStart } from './auto-edit.js';
import { browseFootage, browseMusic, browseRoots, browseStyleReferences } from './browse.js';
import { describeProject } from './describe-project.js';
import { describeRecording } from './describe-recording.js';
import { describeTrack } from './describe-track.js';
import { edit } from './edit.js';
import { estimate } from './estimate.js';
import { exportPreflight, startExport, startReference } from './exports.js';
import { renderFullFrame } from './full-frame.js';
import { handOffReadiness } from './hand-off.js';
import { listImages, registerImagePath, registerImages } from './images.js';
import { cancelJob, getJob, listJobs } from './jobs.js';
import { listProjects } from './list-projects.js';
import { checkAlignment, musicAnalysis, snapCutsToBeats } from './music.js';
import {
  analyzeMusic,
  listMusic,
  musicAnalysisStatus,
  prepareMusic,
  registerMusic,
  registerMusicPath,
  relinkMusic,
} from './music-library.js';
import { musicWaveform } from './music-waveform.js';
import { compareRecordings, recordingSheet, referenceStill, still, timelineSheet } from './pictures.js';
import { createProject, deleteProject, importProject, loadProject, projectSummaries, saveProject } from './projects.js';
import {
  analyzeMotion,
  importRecordingFolder,
  listRecordings,
  motionAnalysisStatus,
  prepareRecording,
  registerRecordingPath,
  registerRecordings,
  relinkFolder,
  relinkRecording,
} from './recordings.js';
import {
  checkpoint,
  checkpointCopy,
  checkpointRestore,
  previewEdits,
  sessionEnd,
  sessionStart,
  sessionStatus,
} from './sessions.js';
import { createStyle, deleteStyle, listStyles } from './styles.js';

/** Every operation of the service; one that is not listed here does not exist. */
export const operations = [
  listProjects,
  describeProject,
  describeTrack,
  describeRecording,
  musicAnalysis,
  checkAlignment,
  snapCutsToBeats,
  sessionStart,
  sessionStatus,
  sessionEnd,
  edit,
  previewEdits,
  checkpoint,
  checkpointRestore,
  checkpointCopy,
  handOffReadiness,
  musicWaveform,
  still,
  timelineSheet,
  recordingSheet,
  referenceStill,
  compareRecordings,
  estimate,
  listStyles,
  autoEdit,
  autoEditStart,
  autoEditResult,
  // The editor's own calls: projects, libraries, jobs and renders.
  projectSummaries,
  loadProject,
  createProject,
  saveProject,
  deleteProject,
  importProject,
  browseRoots,
  browseFootage,
  browseMusic,
  browseStyleReferences,
  listRecordings,
  registerRecordings,
  registerRecordingPath,
  importRecordingFolder,
  prepareRecording,
  relinkRecording,
  relinkFolder,
  motionAnalysisStatus,
  analyzeMotion,
  listMusic,
  registerMusic,
  registerMusicPath,
  prepareMusic,
  relinkMusic,
  musicAnalysisStatus,
  analyzeMusic,
  listImages,
  registerImages,
  registerImagePath,
  createStyle,
  deleteStyle,
  listJobs,
  getJob,
  cancelJob,
  exportPreflight,
  startExport,
  startReference,
  renderFullFrame,
] as const;

export type Operation = (typeof operations)[number];
export type OperationName = Operation['name'];
export type OperationNamed<N extends OperationName> = Extract<Operation, { name: N }>;
export type OperationInput<N extends OperationName> = z.input<OperationNamed<N>['input']>;
export type OperationOutput<N extends OperationName> = z.output<OperationNamed<N>['output']>;

export function operationNamed<N extends OperationName>(name: N): OperationNamed<N> {
  return operations.find((operation) => operation.name === name) as OperationNamed<N>;
}
