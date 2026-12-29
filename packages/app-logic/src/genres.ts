const NAMES: Record<string, string> = {
  'science fiction': 'Sci-fi', 'sci-fi': 'Sci-fi', scifi: 'Sci-fi', 'sci fi': 'Sci-fi', sf: 'Sci-fi',
  musical: 'Music', documentaries: 'Documentary', romantic: 'Romance', kids: 'Family', children: 'Family', 'game-show': 'Game Show',
};

/** One spelling per genre, and "Sci-Fi & Fantasy" counted as both. */
export function cleanGenres(raw: readonly string[]): string[] {
  const names = raw
    .flatMap((g) => g.split(/\s*[&/|]\s*/))
    .map((g) => g.trim())
    .filter(Boolean)
    .map((g) => NAMES[g.toLowerCase()] ?? g);
  return [...new Set(names)];
}

/**
 * Tags that say a title belongs to a genre, whatever its catalogue entry lists. Whole tags only:
 * "nuclear war" is not a war film, and "live action and animation" is not an action film.
 */
const TAGS: Record<string, RegExp> = {
  Action: /^(action|action (hero|comedy|horror|thriller|adventure)|sci-fi action|superhero.*|martial arts|kung fu|one man army|car chase|gun fu)$/,
  Adventure: /^(adventure|action adventure|treasure hunt|swashbuckler|quest|epic adventure|jungle adventure|space adventure)$/,
  Animation: /^(animation|cartoon|anime|(3d|2d|adult|stop motion|computer|hand[- ]drawn|cgi|traditional) animation|claymation)$/,
  Comedy: /^(comedy|(dark|black|romantic|slapstick|workplace|action|horror|teen|sex|buddy|stoner|screwball|family|sketch|crime|gross[- ]out|satirical|absurd|musical) comedy|comedy horror|romcom|sitcom|parody|spoof|stoner movie|mockumentary|stand-up comedy)$/,
  Crime: /^(crime|true crime|(organized|organised) crime|crime (comedy|drama|thriller|family|boss|syndicate|lord)|mafia|mob boss|heist|bank robbery|bank heist|gangster|drug cartel|neo-noir|film noir|police procedural|art theft|jewel(ry)? heist)$/,
  Documentary: /^(documentary|docuseries|nature documentary)$/,
  Drama: /^((period|family|medical|legal|courtroom|teen|crime|historical|political|psychological|sports|prison|costume|romantic) drama|melodrama)$/,
  Family: /^((family|children's) (film|movie|comedy|adventure|show)|kids|kids and family|based on children's book)$/,
  Fantasy: /^(fantasy|(dark|urban|high|epic|contemporary|romantic) fantasy|fantasy (world|adventure|comedy)|magic|magical (world|creature|object)|sword and sorcery|wizard|witch|fairy tale|dragon|mythical creature|elf|elves)$/,
  History: /^(historical (drama|fiction|event|figure)|period (drama|piece)|ancient (rome|greece|egypt|world)|middle ages)$/,
  Horror: /^(horror|(supernatural|sadistic|survival|holiday|splatter|sci-fi|action|christmas|body|folk|cosmic|psychological|gothic|teen|comedy|zombie|slasher) horror|horror (comedy|anthology)|slasher|splatter|evil doll|killer doll|zombie apocalypse|lovecraftian|creature feature)$/,
  Music: /^(musical|jukebox musical|based on (stage )?musical|musical (drama|comedy)|concert film|music documentary)$/,
  Mystery: /^(mystery|murder mystery|whodunit|murder investigation|supernatural mystery|locked room mystery)$/,
  Romance: /^(romance|love story|star[- ]crossed lovers|romantic (comedy|drama|fantasy)|romcom|holiday romance|gay romance|lesbian romance)$/,
  'Sci-fi': /^(science fiction|sci-?fi|sci-fi (horror|action|comedy|thriller)|dystopia|cyberpunk|space (opera|travel|western|adventure|colony|station|marine|battle)|spacecraft|spaceship|time travel|post-apocalyptic future|alien (invasion|planet|life-form|contact)|android|parallel universe|alternate (universe|timeline))$/,
  Thriller: /^((psychological|crime|political|action|erotic|sci-fi|conspiracy|techno|legal|spy|supernatural) thriller|suspense|thriller)$/,
  War: /^(world war (i|ii|1|2)|vietnam war|korean war|civil war|american civil war|war (film|movie|drama|hero)|anti[- ]war|d-day)$/,
  Western: /^(western|(neo|space|spaghetti|weird|contemporary|modern|comedy|revisionist|sci-fi|acid)[- ]western|wild west|old west|american frontier|cowboys?|gunslingers?|outlaw|gunfighter)$/,
};
/** The genres JellyMind may add by itself, one spelling each. */
export const KNOWN_GENRES: readonly string[] = Object.keys(TAGS);

/** Words people use for a genre, apart from its own name. */
export const GENRE_WORDS: Record<string, string[]> = {
  'Sci-fi': ['sci fi', 'scifi', 'science fiction', 'sf'], Comedy: ['comedies', 'funny movies', 'funny movie', 'funny shows', 'funny show'],
  Horror: ['scary movies', 'scary movie', 'horrors'], Thriller: ['thrillers'], Drama: ['dramas'], Romance: ['romances', 'romantic movies', 'romantic movie'],
  Mystery: ['mysteries'], Western: ['westerns'], Documentary: ['documentaries', 'docs'], Animation: ['animated', 'cartoon', 'cartoons'],
  Family: ['kids movies', 'kids movie', 'family friendly'], Crime: ['crimes'], Music: ['musical', 'musicals'], War: ['war movies', 'war movie'],
};

/** Genres a title's tags name and its own list leaves out. */
export function genresInTags(tags: readonly string[], has: readonly string[] = []): string[] {
  const plain = tags.map((t) => t.trim().toLowerCase());
  return KNOWN_GENRES.filter((g) => !has.includes(g) && plain.some((t) => TAGS[g]?.test(t)));
}
