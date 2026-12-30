/** A picture, by name. Each app turns the name into a request of its own, so no address or sign-in is in a card. */
export const artUrl = (id: string, type: string, tag: string): string => `jm://art/${id}/${type}/${encodeURIComponent(tag)}`;
export function artOf(url: string): { id: string; type: string; tag: string } | undefined {
  const [, id, type, tag] = /^jm:\/\/art\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(url) ?? [];
  return id && type && tag ? { id, type, tag: decodeURIComponent(tag) } : undefined;
}
