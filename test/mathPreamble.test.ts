// @vitest-environment jsdom
import katex from 'katex';
import { describe, expect, it } from 'vitest';
import { applyAgentOperations } from '../src/shared/agent.js';
import { DeckSchema, emptyDeck, type Deck } from '../src/shared/deck.js';
import { diffDecks } from '../src/shared/deckDiff.js';
import { TERM_MACROS } from '../src/shared/equationTerms.js';
import { authoringPageHtml } from '../src/shared/htmlMeasure.js';
import { MATH_PREAMBLE_ATTRIBUTE, slidesToHtml } from '../src/shared/htmlSlides.js';
import { compileMathPreamble, deckMath, evaluateMathPreamble, PLAIN_MATH } from '../src/shared/mathPreamble.js';
import { renderSlide } from '../src/renderer/player/render.js';

const PREAMBLE = String.raw`% from the paper
\newcommand{\norm}[1]{\left\lVert #1 \right\rVert}
\def\EE{\mathbb{E}}
\DeclareMathOperator*{\amin}{arg\,min}`;

/** The element that carries a preamble in a page. */
const HOLDER = `<script type="application/json" ${MATH_PREAMBLE_ATTRIBUTE}>`;

function deckWith(preamble: string, html: string): Deck {
  const deck = emptyDeck();
  deck.mathPreamble = preamble;
  deck.slides[0].elements.push({
    id: 'eq', type: 'text', x: 0, y: 0, w: 1600, h: 200, rot: 0, z: 1,
    opacity: 1, class: [], style: {}, align: 'left', valign: 'top', html,
  });
  return deck;
}

describe('maths preamble', () => {
  it('defines each macro with its argument count, \\DeclareMathOperator included', () => {
    const math = compileMathPreamble(PREAMBLE);
    expect(math.error).toBeNull();
    expect(math.defined).toEqual([
      { name: '\\norm', args: 1 }, { name: '\\EE', args: 0 }, { name: '\\amin', args: 0 },
    ]);
  });

  it('keeps the definitions before a mistake and names the mistake\'s line', () => {
    const math = compileMathPreamble('\\newcommand{\\RR}{\\mathbb{R}}\n\\newcommand{\\bad}{\\frac{1}');
    expect(math.defined.map((macro) => macro.name)).toEqual(['\\RR']);
    expect(math.error).toMatch(/^Line 2: /);
  });

  it('does not let the preamble redefine the term markers builds count', () => {
    const math = compileMathPreamble('\\renewcommand{\\step}[2]{#2}');
    expect(math.error).toMatch(/\\step marks equation terms/);
    expect(math.macros['\\step']).toBe(TERM_MACROS['\\step']);
  });

  it('runs from its own source, as authoring pages run it', () => {
    const isolated = new Function(`return (${evaluateMathPreamble.toString()});`)() as typeof evaluateMathPreamble;
    expect(isolated(katex, PREAMBLE).defined).toHaveLength(3);
  });

  it('defaults to none, and changes through updateDeck', () => {
    expect(DeckSchema.parse({ version: 1, slides: [] }).mathPreamble).toBe('');
    const before = emptyDeck();
    const ops = diffDecks(before, { ...before, mathPreamble: PREAMBLE });
    expect(ops).toEqual([{ op: 'updateDeck', mathPreamble: PREAMBLE }]);
    expect(applyAgentOperations(before, ops).mathPreamble).toBe(PREAMBLE);
  });

  it('draws a macro on the slide as the maths it stands for', () => {
    const deck = deckWith(PREAMBLE, String.raw`$\norm{v} + \EE[x]$`);
    const drawn = (math: typeof PLAIN_MATH) => renderSlide(deck.slides[0], { math, resolveSrc: (src) => src })
      .querySelector('.katex-html')!.textContent!;
    expect(drawn(deckMath(deck))).toContain('∥');
    // Without the preamble KaTeX shows the unknown command's name in red.
    expect(drawn(PLAIN_MATH)).toContain('\\norm');
  });

  it('puts the deck\'s preamble in authoring pages as escaped JSON, replacing a stale copy', () => {
    const tricky = `${PREAMBLE}\n% </script><script>alert(1)</script>`;
    const page = slidesToHtml([], { w: 1920, h: 1080 }, { mathPreamble: tricky });
    expect(page).not.toContain('</script><script>alert');
    const holder = new DOMParser().parseFromString(page, 'text/html')
      .querySelector(`script[${MATH_PREAMBLE_ATTRIBUTE}]`)!;
    expect(JSON.parse(holder.textContent!)).toBe(tricky);
    expect(slidesToHtml([], { w: 1920, h: 1080 }, { mathPreamble: '' })).not.toContain(HOLDER);

    const measured = authoringPageHtml({
      authored: page, typeCss: '', theme: '', canvas: { w: 1920, h: 1080 }, base: 'file:///deck/',
      mathPreamble: '\\newcommand{\\fresh}{2}',
    });
    expect(measured).toContain('fresh');
    expect(measured).not.toContain('alert');
  });
});
