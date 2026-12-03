import type { Page, Route } from '@playwright/test';
import type { AudioAsset } from '../../src/shared/audio.js';
import type { MediaAsset } from '../../src/shared/media.js';
import type { OperationName, OperationOutput } from '../../src/shared/operations/index.js';
import { isRead, operationPath } from './editor-helpers.js';

/** What `GET /api/health` answers for a service without a startup toolchain check. */
export const SERVICE_HEALTH = {
  name: 'PasCap',
  milestone: 'editing-and-export',
  frameRate: '30000/1001',
  workerConcurrency: 1,
  toolchain: null,
} as const;

export interface ServiceMock {
  /** The recordings the editor lists; their proxy and thumbnails pass through to the test service. */
  recordings: readonly MediaAsset[];
  /** The music the editor lists; its playback cache passes through to the test service. */
  music?: readonly AudioAsset[];
  /** Further or replaced read answers, such as a job list or a folder listing. */
  reads?: { [N in OperationName]?: OperationOutput<N> | (() => OperationOutput<N>) };
  /** Pass the camera-motion and music analysis reads of these recordings and music to the test service. */
  analyses?: boolean;
  /** A spec's own answers, tried before the request is refused; true when it handled the route. */
  handle?: (route: Route, pathname: string) => Promise<boolean>;
}

/**
 * Deny-by-default service for memory-only specs: health and library reads are answered, owned media reads pass
 * through, and anything else is refused and returned in the list a spec asserts empty. Register it before
 * `memoryProjects`, whose project and session routes then take precedence.
 */
export async function mockService(page: Page, mock: ServiceMock): Promise<string[]> {
  const unexpected: string[] = [];
  const music = mock.music ?? [];
  const reads: Record<string, unknown> = {
    [operationPath('list_recordings')]: { assets: mock.recordings, missing: [] },
    [operationPath('list_music')]: { assets: music, missing: [] },
    [operationPath('list_jobs')]: { jobs: [] },
    ...Object.fromEntries(Object.entries(mock.reads ?? {}).map(([name, read]) => [`/api/ops/${name}`, read])),
  };
  const owns = (assets: readonly { id: string }[], id: string | undefined): boolean =>
    assets.some((asset) => asset.id === id);
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const method = request.method();
    const pathname = new URL(request.url()).pathname;
    if (method === 'GET' && pathname === '/api/health') {
      await route.fulfill({ json: SERVICE_HEALTH });
      return;
    }
    const read = reads[pathname];
    if (read !== undefined && isRead(request)) {
      await route.fulfill({ json: typeof read === 'function' ? (read as () => unknown)() : read });
      return;
    }
    if (await mock.handle?.(route, pathname)) return;
    const video = /^\/api\/media\/([^/]+)\/(?:proxy|thumbnail\/\d+)$/.exec(pathname)?.[1];
    const playback = /^\/api\/audio\/([^/]+)\/playback$/.exec(pathname)?.[1];
    const analysis =
      mock.analyses && /^\/api\/ops\/(motion|music)_analysis_status$/.test(pathname)
        ? (request.postDataJSON() as { mediaId?: string })
        : null;
    if (
      (method === 'GET' && owns(mock.recordings, video)) ||
      ((method === 'GET' || method === 'HEAD') && owns(music, playback)) ||
      (pathname === operationPath('motion_analysis_status') && owns(mock.recordings, analysis?.mediaId)) ||
      (pathname === operationPath('music_analysis_status') && owns(music, analysis?.mediaId))
    ) {
      await route.continue();
      return;
    }
    unexpected.push(`${method} ${pathname}`);
    await route.abort('blockedbyclient');
  });
  return unexpected;
}
