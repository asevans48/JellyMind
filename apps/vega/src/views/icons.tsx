import Svg, { Path } from '@amazon-devices/react-native-svg';

/** Drawn as on the desktop. */
const PATHS = {
  home: 'M4 11l8-7 8 7M6 9.500V20h12V9.500', search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4.5 4.5', channels: 'M4 7h16v12H4zM8 3l4 4 4-4',
  heart: 'M12 20s-7-4.5-9-9a4.7 4.7 0 0 1 9-3 4.7 4.7 0 0 1 9 3c-2 4.5-9 9-9 9z', user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.500 20c1-4 4-5.500 7.500-5.500s6.500 1.500 7.500 5.500',
  play: 'M7 5l12 7-12 7z', check: 'M5 12.5l4.5 4.5L19 7.5', plus: 'M12 5v14M5 12h14', info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 7.6v.2',
  pause: 'M8 5v14M16 5v14', next: 'M6 5l9 7-9 7zM18 5v14', captions: 'M3 6h18v12H3zM7 11h4M7 14h6M14 11h3M16 14h1', restart: 'M5 12a7 7 0 1 0 2.300-5.200M5 4v4h4',
  spark: 'M12 3l2.200 6.800L21 12l-6.800 2.200L12 21l-2.200-6.800L3 12l6.800-2.200z',
} as const;
export type IconName = keyof typeof PATHS;

export const Icon = ({ name, size = 18, color, fill = false }: { name: IconName; size?: number; color: string; fill?: boolean }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24">
    <Path d={PATHS[name]} stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill={fill ? color : 'none'} />
  </Svg>
);
