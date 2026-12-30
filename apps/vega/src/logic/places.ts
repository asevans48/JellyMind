/** A row with cards or tiles, by their ids. A card can belong to a show. */
export interface Standing { id: string; seriesId?: string | undefined }
export interface Line { id: string; items: readonly Standing[] }
/** What the viewer stands on: which card, in which row, and where both are. */
export interface Stood {
  row: string;
  at: number;
  card: Standing;
  place: number;
  /** Other rows that have it too. It does not go there when it leaves this one. */
  also: readonly string[];
}

const showOf = (c: Standing) => c.seriesId ?? c.id;
/** The other rows with a card, or with something of the same show. */
export const alsoIn = (rows: readonly Line[], row: string, card: Standing): string[] =>
  rows.flatMap((r) => (r.id !== row && r.items.some((c) => showOf(c) === showOf(card)) ? [r.id] : []));

/**
 * Where a card is after the rows were read again: itself, or the next episode of its show, in the same row or in the
 * one it went to. If it is nowhere, what stands in its place now. Undefined when there is nothing to stand on.
 */
export function whereTo(rows: readonly Line[], { row, at, card, place, also }: Stood): { row: string; card: string } | undefined {
  const same = rows.filter((r) => r.id === row);
  const others = rows.filter((r) => r.id !== row && !also.includes(r.id));
  for (const where of [same, others]) {
    for (const like of [(c: Standing) => c.id === card.id, (c: Standing) => showOf(c) === showOf(card)]) {
      for (const r of where) {
        const found = r.items.find(like);
        if (found) return { row: r.id, card: found.id };
      }
    }
  }
  const full = rows.filter((r) => r.items.length);
  const instead = same.find((r) => r.items.length) ?? full[Math.min(at, full.length - 1)];
  const next = instead?.items[instead.id === row ? Math.min(place, instead.items.length - 1) : 0];
  return instead && next && { row: instead.id, card: next.id };
}
