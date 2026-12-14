import katex from 'katex';
import type { Deck } from './deck.js';

/**
 * A deck's maths preamble (`Deck.mathPreamble`): `\newcommand`s and friends
 * written once for every equation in the deck.
 *
 * KaTeX reads the preamble itself, with `globalGroup`, so each definition
 * lands in a macro table that every slide's maths then starts from. A mistake
 * keeps the definitions before it and is reported as `error`.
 */

/** One macro the preamble defines: `\norm`, taking 1 argument. */
export interface MathMacro {
  name: string;
  args: number;
}

/** A compiled preamble. */
export interface DeckMath {
  /** KaTeX macros: the term markers plus everything the preamble defined. */
  readonly macros: Readonly<Record<string, unknown>>;
  /** The preamble's own macros, in order. */
  readonly defined: readonly MathMacro[];
  /** What KaTeX could not read, e.g. "Line 2: Expected '}'". */
  readonly error: string | null;
}

/**
 * Read `preamble` into a KaTeX macro table.
 *
 * Self-contained because it is also serialised into authoring pages
 * (htmlSlides.ts), which run it against the page's own KaTeX. The term
 * markers here must match `TERM_MACROS` in equationTerms.ts.
 */
export function evaluateMathPreamble(
  katexImpl: { renderToString(tex: string, options: Record<string, unknown>): string },
  preamble: string,
): { macros: Record<string, unknown>; defined: MathMacro[]; error: string | null } {
  const reserved: Record<string, string> = {
    '\\step': '\\htmlClass{step-#1}{#2}',
    '\\class': '\\htmlClass{#1}{#2}',
  };
  // KaTeX has no \DeclareMathOperator; this supports it and its starred form.
  const helpers: Record<string, string> = {
    '\\DeclareMathOperator': '\\@ifstar{\\deckwerk@opstar}{\\deckwerk@op}',
    '\\deckwerk@op': '\\newcommand{#1}{\\operatorname{#2}}',
    '\\deckwerk@opstar': '\\newcommand{#1}{\\operatorname*{#2}}',
  };
  const macros: Record<string, unknown> = { ...reserved, ...helpers };
  let error: string | null = null;
  if (preamble.trim()) {
    try {
      katexImpl.renderToString(preamble, { macros, globalGroup: true, throwOnError: true, strict: 'ignore' });
    } catch (caught) {
      const parse = caught as { rawMessage?: string; position?: number };
      const message = parse.rawMessage ?? String(caught);
      const line = typeof parse.position === 'number'
        ? preamble.slice(0, parse.position).split('\n').length
        : null;
      error = line === null ? message : `Line ${line}: ${message}`;
    }
  }
  // Term builds count \step and \class in the TeX, so they keep their meaning.
  for (const name of Object.keys(reserved)) {
    if (macros[name] === reserved[name]) continue;
    macros[name] = reserved[name];
    error ??= `${name} marks equation terms for builds and cannot be redefined`;
  }
  const defined: MathMacro[] = [];
  for (const [name, value] of Object.entries(macros)) {
    if (name in reserved || name in helpers) continue;
    const args = (value as { numArgs?: number } | null)?.numArgs ?? 0;
    defined.push({ name, args });
  }
  return { macros, defined, error };
}

/** Compile a preamble with the bundled KaTeX. */
export function compileMathPreamble(preamble: string): DeckMath {
  return evaluateMathPreamble(katex, preamble);
}

/** A deck with no preamble: the term markers and nothing else. */
export const PLAIN_MATH: DeckMath = compileMathPreamble('');

let last: { preamble: string; math: DeckMath } | null = null;

/**
 * The compiled preamble of a deck. Remembers the last one, so every renderer
 * shares one table and the canvas can tell by identity when it changed.
 */
export function deckMath(source: Pick<Deck, 'mathPreamble'> | string): DeckMath {
  const preamble = typeof source === 'string' ? source : source.mathPreamble ?? '';
  if (!preamble.trim()) return PLAIN_MATH;
  if (last?.preamble !== preamble) last = { preamble, math: compileMathPreamble(preamble) };
  return last.math;
}
