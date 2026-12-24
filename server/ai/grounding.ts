/** Shared guardrail: find every number an AI sentence claims, whether written as digits or words. */
const WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, century: 100,
  duck: 0, double: 2, twice: 2, triple: 3, thrice: 3, first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
};

export function numbersIn(text: string): number[] {
  // "third man" is a fielding position, not a number.
  const clean = text.toLowerCase().replace(/third man/g, ' ');
  const digits = [...clean.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  const words = [...clean.matchAll(/[a-z]+/g)].flatMap((m) => (Object.hasOwn(WORDS, m[0]) ? [WORDS[m[0]]!] : []));
  return [...digits, ...words];
}

/** True only if every number in `text` also appears in `source`. */
export function numbersComeFrom(text: string, source: string): boolean {
  const allowed = new Set(numbersIn(source));
  return numbersIn(text).every((n) => allowed.has(n));
}

/** Player names (full or surname) that appear in a text. */
export function playersIn(text: string, players: string[]): string[] {
  const t = text.toLowerCase();
  return players.filter((p) => p.toLowerCase().split(' ').some((part) => new RegExp(`\\b${part}\\b`).test(t)));
}
