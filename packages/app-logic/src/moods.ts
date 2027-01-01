/** A mood people ask to be spared. */
interface Mood {
  /** Ways to say it. */
  words: string[];
  /** What is looked for to find such titles. One word alone finds other things too: "dark" also means night. */
  fuller: string;
  /** The genre whose titles nearly all have it. Only where nobody would be surprised to see that genre go. */
  genre?: string;
  /** More often wished for than not, so "not too dark and funny" asks for it. */
  liked?: true;
}
const MOODS: Mood[] = [
  { words: ['scary', 'frightening', 'creepy', 'spooky', 'terrifying'], fuller: 'a scary, frightening and creepy story', genre: 'Horror' },
  { words: ['dark', 'bleak', 'grim', 'gloomy'], fuller: 'a dark, bleak and grim story' },
  { words: ['sad', 'depressing', 'tragic', 'heartbreaking', 'sadness'], fuller: 'a sad, tragic and heartbreaking story' },
  { words: ['violent', 'bloody', 'gory', 'brutal', 'violence', 'gore', 'blood'], fuller: 'a violent, bloody and brutal story' },
  { words: ['disturbing', 'upsetting'], fuller: 'a disturbing and upsetting story' },
  { words: ['tense', 'stressful', 'nerve-racking'], fuller: 'a tense and stressful story' },
  { words: ['heavy', 'serious'], fuller: 'a heavy and serious story' },
  { words: ['slow', 'boring'], fuller: 'a slow story in which little happens' },
  { words: ['weird', 'strange'], fuller: 'a weird and strange story' },
  { words: ['silly', 'childish'], fuller: 'a silly and childish story' },
  { words: ['romantic', 'soppy', 'cheesy', 'sentimental'], fuller: 'a romantic and sentimental love story', genre: 'Romance', liked: true },
  { words: ['funny'], fuller: 'a funny story full of jokes', genre: 'Comedy', liked: true },
];
const BY_WORD = new Map(MOODS.flatMap((m) => m.words.map((w) => [w, m] as const)));

export const MOOD_WORDS: readonly string[] = [...BY_WORD.keys()];
export const moodOf = (word: string): Mood | undefined => BY_WORD.get(word.toLowerCase());
