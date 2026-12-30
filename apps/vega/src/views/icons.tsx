import Svg, { Path } from '@amazon-devices/react-native-svg';

/** Drawn as on the desktop. */
const PATHS = {
  home: 'M4 11l8-7 8 7M6 9.500V20h12V9.500', search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4.5 4.5', channels: 'M4 7h16v12H4zM8 3l4 4 4-4',
  heart: 'M12 20s-7-4.5-9-9a4.7 4.7 0 0 1 9-3 4.7 4.7 0 0 1 9 3c-2 4.5-9 9-9 9z', user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.500 20c1-4 4-5.500 7.500-5.500s6.500 1.500 7.500 5.500',
  play: 'M7 5l12 7-12 7z', check: 'M5 12.5l4.5 4.5L19 7.5', plus: 'M12 5v14M5 12h14', info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 7.6v.2',
  pause: 'M8 5v14M16 5v14', next: 'M6 5l9 7-9 7zM18 5v14', captions: 'M3 6h18v12H3zM7 11h4M7 14h6M14 11h3M16 14h1', restart: 'M5 12a7 7 0 1 0 2.300-5.200M5 4v4h4',
  star: 'M12 3.500l2.600 5.400 5.900.800-4.300 4.100 1 5.900L12 16.900l-5.200 2.800 1-5.900-4.300-4.100 5.900-.800z', more: 'M6 12h.01M12 12h.01M18 12h.01', close: 'M6 6l12 12M18 6L6 18',
  hide: 'M4 4l16 16M9.900 5.300A9.500 9.500 0 0 1 12 5c5 0 8.500 4.500 9.500 7a13 13 0 0 1-2.700 3.900M6.300 7.200A13 13 0 0 0 2.500 12c1 2.500 4.500 7 9.500 7a9.400 9.400 0 0 0 4.400-1.100M10 10.200a2.800 2.800 0 0 0 3.900 3.900',
  spark: 'M12 3l2.200 6.800L21 12l-6.800 2.200L12 21l-2.200-6.800L3 12l6.800-2.200z',
} as const;
export type IconName = keyof typeof PATHS;

export const Icon = ({ name, size = 18, color, fill = false }: { name: IconName; size?: number; color: string; fill?: boolean }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24">
    <Path d={PATHS[name]} stroke={color} strokeWidth={name === 'more' ? 3 : 1.8} strokeLinecap="round" strokeLinejoin="round" fill={fill ? color : 'none'} />
  </Svg>
);
