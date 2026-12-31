import type { Card } from '@jellymind/app-logic';

/** What is asked before something goes for good. The page shows it, and a screen reader reads it with the first answer. */

/** What clearing does, which is not the same while Jellyfin may not be changed. */
const cleared = (readOnly: boolean) => (readOnly ? 'Watched marks and places to resume are cleared on your JellyMind server only. Jellyfin keeps its own.'
  : 'Watched marks and places to resume are removed from your Jellyfin account, for all your devices. They cannot be brought back.');
export const askClear = (titles: string, readOnly: boolean): string => `Clear ${titles} from your history? ${cleared(readOnly)}`;
export const askForget = ({ title, type }: Pick<Card, 'title' | 'type'>, readOnly: boolean): string =>
  `Take “${title}”${type === 'Series' ? ' and all its episodes' : ''} out of your history? ${cleared(readOnly)}`;
export const askDelete = ({ title, shared }: { title: string; shared: boolean }): string =>
  `Delete the channel “${title}”? It goes ${shared ? 'for everyone on your JellyMind server' : 'from all your devices'}, and cannot be brought back here. The titles on it stay in your library.`;
