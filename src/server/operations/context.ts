import type { z } from 'zod';
import type { Operation, OperationName, OperationNamed } from '../../shared/operations/index.js';
import type { AssistantConnection } from '../assistant-connection.js';
import type { AudioLibrary } from '../audio.js';
import type { AutoEditResults } from '../auto-edit-results.js';
import type { AssistantImageBudget } from '../config.js';
import type { FootageBrowser } from '../footage.js';
import type { ImageLibrary } from '../images.js';
import type { JobQueue } from '../jobs.js';
import type { MediaLibrary } from '../library.js';
import type { AssistantSessions } from '../sessions.js';
import type { StillRenderer } from '../stills.js';
import type { ProjectStore, ProjectWriter } from '../storage.js';
import type { StyleLibrary } from '../styles.js';

/** Who calls an operation: the editor through its HTTP route, or an assistant through MCP. */
export type Caller = 'editor' | 'assistant';

/** What operations may use of the service. */
export interface ServiceContext {
  caller: Caller;
  projects: Pick<ProjectStore, 'list' | 'load' | 'save' | 'create' | 'delete' | 'decodeFile'>;
  sessions: Pick<
    AssistantSessions,
    | 'current'
    | 'expiresAt'
    | 'start'
    | 'end'
    | 'checkpoint'
    | 'checkpoints'
    | 'restore'
    | 'copy'
    | 'recordEdit'
    | 'touch'
  >;
  /** Whole libraries: exports, reference renders and folder relinks read every registered source. */
  library: MediaLibrary;
  audio: AudioLibrary;
  imageLibrary: Pick<ImageLibrary, 'get' | 'analysisFrame' | 'list' | 'missing' | 'register'>;
  footage: Pick<
    FootageBrowser,
    | 'roots'
    | 'browse'
    | 'browseAudio'
    | 'browseReferences'
    | 'validatePaths'
    | 'validateAudioPath'
    | 'validateImagePath'
    | 'validateManualPath'
  >;
  jobs: Pick<JobQueue, 'list' | 'get' | 'cancel' | 'submit' | 'setOutput'>;
  stills: Pick<
    StillRenderer,
    | 'still'
    | 'comparison'
    | 'timelineSheet'
    | 'recordingSheet'
    | 'referenceFrame'
    | 'sourceSheet'
    | 'analysisFrames'
    | 'lumaFrames'
    | 'fullFrame'
  >;
  assistant: Pick<AssistantConnection, 'url' | 'tokenFile' | 'lastClient' | 'seen'>;
  images: AssistantImageBudget;
  styles: Pick<StyleLibrary, 'list' | 'get' | 'create' | 'remove'>;
  autoEdits: Pick<AutoEditResults, 'save' | 'get'>;
  /** Aborts when the editor's request closes before its reply. */
  signal?: AbortSignal;
}

/** The service parts every surface shares; each surface adds its caller. */
export type ServiceResources = Omit<ServiceContext, 'caller'>;

export function writerOf(caller: Caller): ProjectWriter {
  return caller === 'assistant' ? 'assistant' : 'user';
}

export type OperationRunner<S extends Operation> = (
  context: ServiceContext,
  input: z.output<S['input']>,
) => Promise<z.input<S['output']>>;

/** One implementation per operation; a missing one fails type checking. */
export type OperationRunners = { [N in OperationName]: OperationRunner<OperationNamed<N>> };
