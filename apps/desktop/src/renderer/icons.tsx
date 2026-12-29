const PATHS = {
  mic: 'M12 3.500a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0v-5a3 3 0 0 0-3-3zM5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3', play: 'M7 5l12 7-12 7z', pause: 'M8 5v14M16 5v14', back: 'M19 12H5M11 6l-6 6 6 6', plus: 'M12 5v14M5 12h14', check: 'M5 12.5l4.5 4.5L19 7.5',
  heart: 'M12 20s-7-4.5-9-9a4.7 4.7 0 0 1 9-3 4.7 4.7 0 0 1 9 3c-2 4.5-9 9-9 9z', right: 'M9 5l7 7-7 7', left: 'M15 5l-7 7 7 7', down: 'M5 9l7 7 7-7', up: 'M12 19V5M6 11l6-6 6 6',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4.5 4.5', close: 'M6 6l12 12M18 6L6 18', info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 7.6v.2',
  replay: 'M4 5v5h5M4.6 10a8 8 0 1 1-.4 4', forward: 'M20 5v5h-5M19.4 10a8 8 0 1 0 .4 4', volume: 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11',
  mute: 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM16 9.5l5 5M21 9.5l-5 5', captions: 'M4 6h16v12H4zM7 14h5M14 14h3M7 11h3M12 11h5', full: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.500v5l3.500 2', top: 'M5 4h14M12 20V9M7 13l5-5 5 5',
  next: 'M6 5l9 7-9 7zM18.5 5v14', shuffle: 'M4 7h3c5 0 6 10 11 10h2M4 17h3c1.500 0 2.700-1 3.700-2.300M14 8.500C15 7.600 16.300 7 18 7h2M17.500 4.500L20 7l-2.500 2.500M17.500 14.500L20 17l-2.500 2.500',
  pip: 'M3.500 5h17v14h-17zM12 12h6v4.500h-6z', more: 'M6 12h.01M12 12h.01M18 12h.01', user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.500 20c1-4 4-5.500 7.500-5.500s6.500 1.500 7.500 5.500',
  star: 'M12 3.500l2.600 5.400 5.900.800-4.300 4.100 1 5.900L12 16.900l-5.200 2.800 1-5.900-4.300-4.100 5.900-.800z',
  spark: 'M12 3l2.200 6.800L21 12l-6.800 2.200L12 21l-2.200-6.800L3 12l6.800-2.200z', hide: 'M4 4l16 16M9.900 5.300A9.500 9.500 0 0 1 12 5c5 0 8.500 4.500 9.500 7a13 13 0 0 1-2.700 3.900M6.300 7.200A13 13 0 0 0 2.500 12c1 2.500 4.500 7 9.500 7a9.400 9.400 0 0 0 4.400-1.100M10 10.200a2.800 2.800 0 0 0 3.900 3.900',
} as const;
export type IconName = keyof typeof PATHS;

export const Icon = ({ name, size = 20, fill = false }: { name: IconName; size?: number; fill?: boolean }) => (
  <svg
    width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" strokeWidth={name === 'more' ? 3 : 1.6}
    fill={fill ? 'currentColor' : 'none'} strokeLinecap="round" strokeLinejoin="round"
  >
    <path d={PATHS[name]} />
  </svg>
);
