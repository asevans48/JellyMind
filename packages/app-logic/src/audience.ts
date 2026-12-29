/** Who a title is for: 0 young children, 1 the family, 2 teens, 3 adults. */
export type Audience = 0 | 1 | 2 | 3;

const LABELS: Record<string, Audience> = {
  'TV-Y': 0, 'TV-Y7': 0, 'TV-G': 0, G: 0, U: 0, UC: 0, AL: 0, L: 0, TP: 0, 'TOUS PUBLICS': 0,
  'TV-PG': 1, PG: 1, GP: 1, 'PG-13': 2, 'TV-14': 2, M: 2, 'TV-MA': 3, R: 3, 'NC-17': 3, X: 3, MA: 3, 'MA-15': 3, 'MA15': 3,
};
/** By age, in the way of the labels above: 6 is for the family, 12 for teens, and 16 is what others call R. */
const byAge = (age: number): Audience | undefined => (age > 21 ? undefined : age >= 16 ? 3 : age >= 12 ? 2 : age >= 6 ? 1 : 0);

/**
 * Reads a parental rating, of whatever country. Undefined when it says nothing about who the title is for:
 * "NR", "Approved", a label nobody here knows, or none.
 */
export function audienceOf(certificate: string | undefined): Audience | undefined {
  const said = certificate?.trim().toUpperCase().replace(/\s+/g, ' ');
  if (!said) return undefined;
  // Some American ones add what to look out for: "TV-14-LV", "TV-MA (S)".
  const tv = /^TV-(?:Y7|Y|G|PG|14|MA)(?![A-Z0-9])/.exec(said)?.[0];
  if (tv) return LABELS[tv];
  // A country or a board may come first: "DE-16", "gb/15", "FSK 12", "Rated R".
  for (const label of [said, said.replace(/^(?:[A-Z]{2}|FSK|BBFC|PEGI|USK|RATED)[-:/ ]+/, '')]) {
    const known = LABELS[label.replace(/\+$/, '').replace(/^MA 15$/, 'MA-15')];
    if (known !== undefined) return known;
    // "12", "12A", "16+", "-12", and with the letter for restricted "R16" and "R 18+".
    const age = /^(?:R ?|[-+])?(\d{1,2}) ?[+A]?$/.exec(label)?.[1];
    if (age) return byAge(Number(age));
  }
  return undefined;
}
