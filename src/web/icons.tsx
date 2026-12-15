export type IconName =
  | 'mountain'
  | 'folder'
  | 'play'
  | 'pause'
  | 'back'
  | 'forward'
  | 'download'
  | 'reset'
  | 'check'
  | 'arrow'
  | 'activity'
  | 'x'
  | 'sliders'
  | 'search'
  | 'grid'
  | 'list'
  | 'plus'
  | 'minus'
  | 'video'
  | 'undo'
  | 'redo'
  | 'split'
  | 'trash'
  | 'eye'
  | 'eye-off'
  | 'help'
  | 'layout'
  | 'chevron-up'
  | 'chevron-down'
  | 'expand-all'
  | 'collapse-all'
  | 'start'
  | 'end'
  | 'more'
  | 'speed'
  | 'color'
  | 'layers'
  | 'music'
  | 'curve'
  | 'tone-curve'
  | 'magnet'
  | 'metronome'
  | 'cut'
  | 'warning'
  | 'disk'
  | 'wand'
  | 'wrench'
  | 'lock'
  | 'ripple'
  | 'bookmark'
  | 'clock'
  | 'link'
  | 'select-all'
  | 'star'
  | 'scrub'
  | 'expand'
  | 'assistant'
  | 'panel-left-close'
  | 'panel-left-open'
  | 'panel-right-close'
  | 'panel-right-open';
const paths: Record<IconName, string> = {
  mountain: 'M3 19 9 6l5 9 3-6 4 10H3Zm6-13 2 4-2 2-2-2',
  folder: 'M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11H3V7Zm0 3h18',
  play: 'm9 5 11 7-11 7V5Z',
  pause: 'M8 5v14M16 5v14',
  back: 'M5 5v14m14-14L9 12l10 7V5Z',
  forward: 'M19 5v14M5 5l10 7-10 7V5Z',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  reset: 'M3 10a9 9 0 1 1 2 9M3 4v6h6',
  check: 'm5 12 4 4 10-10',
  arrow: 'M5 12h14m-5-5 5 5-5 5',
  activity: 'M2 12h5l3-8 4 16 3-8h5',
  x: 'm6 6 12 12M18 6 6 18',
  sliders: 'M4 7h16M4 17h16M9 4v6m6 4v6',
  search: 'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  grid: 'M3 3h7v7H3V3Zm11 0h7v7h-7V3ZM3 14h7v7H3v-7Zm11 0h7v7h-7v-7Z',
  list: 'M8 5h13M8 12h13M8 19h13M3 5h.1M3 12h.1M3 19h.1',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  video: 'M3 4h18v16H3V4Zm0 4h18M7 4v4m10-4v4m-7 3 5 3-5 3v-6Z',
  undo: 'M3 9h10a7 7 0 0 1 0 14M3 9l5-5M3 9l5 5',
  redo: 'M21 9H11a7 7 0 0 0 0 14M21 9l-5-5m5 5-5 5',
  split: 'M12 3v18M3 7h6v10H3V7Zm12 0h6v10h-6V7Z',
  trash: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  'eye-off': 'm3 3 18 18M10 5h2c6 0 10 7 10 7s-1 2-3 4M6 6c-3 2-4 6-4 6s4 7 10 7c2 0 4-.8 5-2M9 9a4 4 0 0 0 6 6',
  help: 'M9 9a3 3 0 1 1 5 2c-1 1-2 1-2 3m0 3h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
  layout: 'M3 4h18v16H3V4Zm5 0v16m8-16v16M8 15h8',
  'chevron-up': 'm6 15 6-6 6 6',
  'chevron-down': 'm6 9 6 6 6-6',
  'expand-all': 'M4 12h16M8 7l4-4 4 4M8 17l4 4 4-4',
  'collapse-all': 'M4 12h16M8 3l4 4 4-4M8 21l4-4 4 4',
  start: 'M5 5v14m13-14L8 12l10 7',
  end: 'M19 5v14M6 5l10 7-10 7',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  speed: 'M4 18a9 9 0 1 1 16 0M12 13l5-6M5 13h1m6-9v1m6 8h1M10 18h4',
  color: 'M12 3a9 9 0 1 0 0 18h2a2 2 0 0 0 0-4h-1a2 2 0 0 1 0-4h3a5 5 0 0 0 0-10h-4ZM7 8h.1M12 6h.1M6 13h.1',
  layers: 'm3 8 9-5 9 5-9 5-9-5Zm0 5 9 5 9-5M3 18l9 5 9-5',
  music: 'M9 17V5l11-2v12M9 17a3 3 0 1 1-3-3c2 0 3 1 3 3Zm11-2a3 3 0 1 1-3-3c2 0 3 1 3 3Z',
  curve: 'M3 18c8 0 10-12 18-12M3 15v6m18-18v6',
  'tone-curve': 'M3 3h18v18H3V3Zm3 15c6 0 5-12 12-12',
  magnet: 'M5 3v9a7 7 0 0 0 14 0V3h-5v9a2 2 0 0 1-4 0V3H5Zm0 5h5m4 0h5',
  metronome: 'M6 21h12L14.5 3h-5L6 21Zm6-4 6-10M8 15h8',
  cut: 'm7 7 10 10M7 17 17 7M6 3a3 3 0 1 1 0 6 3 3 0 0 1 0-6Zm0 12a3 3 0 1 1 0 6 3 3 0 0 1 0-6Zm11-8 4-4m-4 14 4 4',
  warning: 'm12 3 10 18H2L12 3Zm0 6v5m0 3h.1',
  disk: 'M4 4h14l3 3v14H3V4h1Zm3 0v7h10V4M7 21v-7h10v7M14 7h.1',
  wand: 'm3 21 12-12 2 2L5 23M15 9l2 2M17 2v4m-2-2h4M21 8v3m-1.5-1.5h3M10 3v2M9 4h2',
  wrench:
    'M13.69 12.43 7.52 18.61a1.5 1.5 0 0 1-2.13-2.12l6.18-6.18a5 5 0 0 1 6.65-6.79l-2.64 2.64 2.26 2.26 2.64-2.64a5 5 0 0 1-6.79 6.65Z',
  lock: 'M5 11h14v10H5V11Zm3 0V8a4 4 0 0 1 8 0v3',
  ripple: 'M2 12h7m0 0-3-3m3 3-3 3M22 12h-7m0 0 3-3m-3 3 3 3M12 5v14',
  bookmark: 'M6 3h12v18l-6-5-6 5V3Z',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  'panel-left-close': 'M3 4h18v16H3V4Zm6 0v16m7-11-3 3 3 3',
  'panel-left-open': 'M3 4h18v16H3V4Zm6 0v16m4-11 3 3-3 3',
  'panel-right-close': 'M3 4h18v16H3V4Zm12 0v16M8 9l3 3-3 3',
  'panel-right-open': 'M3 4h18v16H3V4Zm12 0v16m-4-11-3 3 3 3',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  'select-all': 'M3 8V4h4m10 0h4v4m0 8v4h-4M7 20H3v-4M7 9h4v6H7V9Zm6 0h4v6h-4V9Z',
  star: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2-5.5-2.9-5.5 2.9 1-6.2L3 9.6l6.2-.9L12 3Z',
  scrub: 'M3 7h18v10H3V7Zm10-4v18m-3-18h6M6 12h3m6 0h3',
  expand: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5m0-11 6 6m10-6-6 6m6 10-6-6M4 20l6-6',
  assistant:
    'M10 3c.6 4.2 2.8 6.4 7 7-4.2.6-6.4 2.8-7 7-.6-4.2-2.8-6.4-7-7 4.2-.6 6.4-2.8 7-7Zm8 11c.3 2 1.1 2.8 3 3-1.9.2-2.7 1-3 3-.3-2-1.1-2.8-3-3 1.9-.2 2.7-1 3-3Z',
};
export function Icon({ name, size = 18 }: Readonly<{ name: IconName; size?: number }>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
