import { describe, expect, it } from 'vitest';
import { applyAgentOperations } from '../src/shared/agent.js';
import { DECK_VERSION, parseDeck, type Deck, type SlideElement } from '../src/shared/deck.js';
import {
  applyRelinkPlan, planRelink, relinkDisplayName, relinkKindOfPath, relinkOperations,
  relinkPlanChanges, relinkRefusal, relinkUseCount, type RelinkTarget,
} from '../src/shared/mediaRelink.js';

/**
 * Replacing a media file (right-click "Replace…", the Media panel's
 * "Replace…" and "Find…", `asset relink`): the shared rules, deck in, plan out.
 */

const OLD = 'assets/fig.3f2a91c0.png';
const NEW_SAME_SHAPE: RelinkTarget = { src: 'assets/fig-v2.aaaaaaaa.png', kind: 'image', width: 1600, height: 900 };
const NEW_SQUARE: RelinkTarget = { src: 'assets/square.bbbbbbbb.png', kind: 'image', width: 800, height: 800 };
const NEW_UNKNOWN: RelinkTarget = { src: 'assets/drawing.cccccccc.svg', kind: 'image', width: null, height: null };

const BOX = { x: 100, y: 200, w: 640, h: 360, rot: 0, z: 1 };

function picture(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, type: 'image', ...BOX, src: OLD, alt: 'fig.png', ...extra };
}

function deckOf(slides: Array<{ id: string; elements?: unknown[]; background?: unknown }>, extra: Record<string, unknown> = {}): Deck {
  return parseDeck({
    version: DECK_VERSION,
    title: 'Relink',
    canvas: { w: 1920, h: 1080 },
    theme: 'theme.css',
    slides: slides.map((slide) => ({ name: slide.id, elements: [], ...slide })),
    ...extra,
  });
}

function element(deck: Deck, slideId: string, id: string): SlideElement {
  const found = deck.slides.find((slide) => slide.id === slideId)?.elements.find((el) => el.id === id);
  if (!found) throw new Error(`no ${id} on ${slideId}`);
  return found;
}

/** Apply a plan the editor's way, on a copy. */
function applied(deck: Deck, plan: ReturnType<typeof planRelink>): Deck {
  const draft = structuredClone(deck);
  applyRelinkPlan(draft, plan);
  return draft;
}

function geometry(el: SlideElement): unknown {
  return { x: el.x, y: el.y, w: el.w, h: el.h, rot: el.rot, z: el.z };
}

describe('which files can replace which', () => {
  it('knows a file kind from its name, PDFs being pictures', () => {
    expect(relinkKindOfPath('a/b.PNG')).toBe('image');
    expect(relinkKindOfPath('slides.pdf')).toBe('image');
    expect(relinkKindOfPath('clip.mov?x=1')).toBe('video');
    expect(relinkKindOfPath('voice.m4a')).toBe('audio');
    expect(relinkKindOfPath('notes.txt')).toBeNull();
  });

  it('refuses a different kind, in plain words', () => {
    expect(relinkRefusal('image', 'image')).toBeNull();
    expect(relinkRefusal('image', 'video')).toBe('A picture can only be replaced with another picture, not a video.');
    expect(relinkRefusal('audio', null)).toBe('That file is not a sound DeckWerk can show.');
    expect(relinkRefusal(null, 'image')).toBe('Only pictures, videos and sounds can be replaced.');
  });

  it('names a file without the hash the importer adds', () => {
    expect(relinkDisplayName('assets/fig.3f2a91c0.png')).toBe('fig.png');
    expect(relinkDisplayName('assets/my.photo.png')).toBe('my.photo.png');
  });
});

describe('one object or every use', () => {
  const deck = deckOf([
    { id: 's1', elements: [picture('a'), picture('b')] },
    { id: 's2', elements: [picture('c')], background: { color: null, image: OLD } },
  ]);

  it('right-click Replace changes only that object, never its box', () => {
    const plan = planRelink(deck, OLD, NEW_SAME_SHAPE, { elementId: 'b' });
    expect(plan.elements.map((change) => change.before.id)).toEqual(['b']);
    expect(plan.backgrounds).toEqual([]);
    expect(plan.slides).toEqual(['s1']);
    const next = applied(deck, plan);
    expect((element(next, 's1', 'b') as { src: string }).src).toBe(NEW_SAME_SHAPE.src);
    expect((element(next, 's1', 'a') as { src: string }).src).toBe(OLD);
    expect((element(next, 's2', 'c') as { src: string }).src).toBe(OLD);
    expect(geometry(element(next, 's1', 'b'))).toEqual(geometry(element(deck, 's1', 'b')));
    expect(next.slides[1].background.image).toBe(OLD);
  });

  it('Replace everywhere changes every object and background, and counts them all', () => {
    const plan = planRelink(deck, OLD, NEW_SAME_SHAPE);
    expect(plan.elements.map((change) => change.before.id)).toEqual(['a', 'b', 'c']);
    expect(plan.backgrounds).toHaveLength(1);
    expect(plan.slides).toEqual(['s1', 's2']);
    expect(relinkUseCount(plan)).toBe(4);
    const next = applied(deck, plan);
    for (const [slide, id] of [['s1', 'a'], ['s1', 'b'], ['s2', 'c']] as const) {
      expect((element(next, slide, id) as { src: string }).src).toBe(NEW_SAME_SHAPE.src);
      expect(geometry(element(next, slide, id))).toEqual(geometry(element(deck, slide, id)));
    }
    expect(next.slides[1].background.image).toBe(NEW_SAME_SHAPE.src);
  });

  it('leaves the deck it reads untouched', () => {
    const before = JSON.stringify(deck);
    planRelink(deck, OLD, NEW_SAME_SHAPE);
    expect(JSON.stringify(deck)).toBe(before);
  });

  it('changes nothing for the same file, and says when the object is gone', () => {
    expect(relinkPlanChanges(planRelink(deck, OLD, { ...NEW_SAME_SHAPE, src: OLD }))).toBe(false);
    const gone = planRelink(deck, OLD, NEW_SAME_SHAPE, { elementId: 'deleted-meanwhile' });
    expect(gone.elementGone).toBe(true);
    expect(relinkPlanChanges(gone)).toBe(false);
  });

  it('never touches a file still uploading', () => {
    const uploading = deckOf([{ id: 's1', elements: [picture('a', { src: 'pending:tok' })] }]);
    expect(relinkPlanChanges(planRelink(uploading, 'pending:tok', NEW_SAME_SHAPE))).toBe(false);
  });

  it('leaves objects of another kind alone', () => {
    const mixed = deckOf([{ id: 's1', elements: [picture('a'), { id: 'v', type: 'video', ...BOX, src: OLD }] }]);
    expect(planRelink(mixed, OLD, NEW_SAME_SHAPE).elements.map((change) => change.before.id)).toEqual(['a']);
  });
});

describe('crop, fit and description', () => {
  const crop = { x: -100, y: -50, w: 1600, h: 900 };

  it('keeps a crop when the new picture has the shape it was made for', () => {
    const deck = deckOf([{ id: 's1', elements: [picture('a', { sourceBox: crop })] }]);
    const after = planRelink(deck, OLD, NEW_SAME_SHAPE).elements[0].after as { sourceBox: unknown };
    expect(after.sourceBox).toEqual(crop);
  });

  it('removes a crop when the shape differs or cannot be measured', () => {
    const deck = deckOf([{ id: 's1', elements: [picture('a', { sourceBox: crop })] }]);
    expect((planRelink(deck, OLD, NEW_SQUARE).elements[0].after as { sourceBox: unknown }).sourceBox).toBeNull();
    expect((planRelink(deck, OLD, NEW_UNKNOWN).elements[0].after as { sourceBox: unknown }).sourceBox).toBeNull();
  });

  it('turns stretch into fit-inside only when the shape differs', () => {
    const deck = deckOf([{ id: 's1', elements: [picture('a', { fit: 'fill' })] }]);
    expect((planRelink(deck, OLD, NEW_SAME_SHAPE).elements[0].after as { fit: string }).fit).toBe('fill');
    expect((planRelink(deck, OLD, NEW_SQUARE).elements[0].after as { fit: string }).fit).toBe('contain');
    expect((planRelink(deck, OLD, NEW_UNKNOWN).elements[0].after as { fit: string }).fit).toBe('contain');
  });

  it('keeps fill-and-crop, which never distorts', () => {
    const deck = deckOf([{ id: 's1', elements: [picture('a', { fit: 'cover' })] }]);
    expect((planRelink(deck, OLD, NEW_SQUARE).elements[0].after as { fit: string }).fit).toBe('cover');
  });

  it('applies the same crop and stretch rules to a video', () => {
    const video = { id: 'v', type: 'video', ...BOX, src: 'assets/a.11111111.mp4', fit: 'fill', sourceBox: crop };
    const deck = deckOf([{ id: 's1', elements: [video] }]);
    const after = planRelink(deck, 'assets/a.11111111.mp4', { src: 'assets/b.22222222.mp4', kind: 'video', width: 1080, height: 1920 })
      .elements[0].after as { sourceBox: unknown; fit: string };
    expect(after.sourceBox).toBeNull();
    expect(after.fit).toBe('contain');
  });

  it('updates a description that is still the old file name, never one a person wrote', () => {
    const named = deckOf([{ id: 's1', elements: [picture('a'), picture('b', { alt: 'Results, 2026' })] }]);
    const plan = planRelink(named, OLD, NEW_SAME_SHAPE);
    expect((plan.elements[0].after as { alt: string }).alt).toBe('fig-v2.png');
    expect((plan.elements[1].after as { alt: string }).alt).toBe('Results, 2026');
  });
});

describe('videos and sounds', () => {
  const VIDEO = 'assets/talk.11111111.mp4';

  it('pulls a trim back inside a shorter clip and drops the old still', () => {
    const deck = deckOf([{ id: 's1', elements: [
      { id: 'long', type: 'video', ...BOX, src: VIDEO, start: 2, end: 30, poster: 'assets/talk.poster.png', editingPreviewTime: 12 },
      { id: 'late', type: 'video', ...BOX, src: VIDEO, start: 25, end: null },
      { id: 'fits', type: 'video', ...BOX, src: VIDEO, start: 1, end: 5 },
    ] }]);
    const plan = planRelink(deck, VIDEO, { src: 'assets/short.22222222.mp4', kind: 'video', duration: 10 });
    const [long, late, fits] = plan.elements.map((change) => change.after as Record<string, unknown>);
    expect([long.start, long.end, long.poster, long.editingPreviewTime]).toEqual([2, null, null, undefined]);
    expect([late.start, late.end]).toEqual([0, null]);
    expect([fits.start, fits.end]).toEqual([1, 5]);
  });

  it('keeps a trim when the new length is unknown', () => {
    const deck = deckOf([{ id: 's1', elements: [{ id: 'v', type: 'video', ...BOX, src: VIDEO, start: 3, end: 9 }] }]);
    const after = planRelink(deck, VIDEO, { src: 'assets/x.22222222.mp4', kind: 'video' }).elements[0].after as Record<string, unknown>;
    expect([after.start, after.end]).toEqual([3, 9]);
  });

  it("gives a sound the new clip's waveform, or none until measured", () => {
    const SOUND = 'assets/voice.11111111.m4a';
    const wave = { max: [50], min: [40], rms: [20] };
    const deck = deckOf([{ id: 's1', elements: [{ id: 'a', type: 'audio', ...BOX, src: SOUND, waveform: wave }] }]);
    const fresh = { max: [90, 10], min: [80, 5], rms: [40, 3] };
    const withWave = planRelink(deck, SOUND, { src: 'assets/v2.22222222.m4a', kind: 'audio', waveform: fresh });
    expect((withWave.elements[0].after as { waveform: unknown }).waveform).toEqual(fresh);
    const without = planRelink(deck, SOUND, { src: 'assets/v2.22222222.m4a', kind: 'audio' });
    expect((without.elements[0].after as { waveform?: unknown }).waveform).toBeUndefined();
  });

  it('warns about one side of a wipe and about videos playing in sync', () => {
    const deck = deckOf([{ id: 's1', elements: [
      { id: 'under', type: 'video', ...BOX, src: VIDEO, syncGroup: 'g' },
      { id: 'over', type: 'video', ...BOX, src: 'assets/other.33333333.mp4', compare: 'wipe', syncGroup: 'g' },
    ] }]);
    const plan = planRelink(deck, VIDEO, { src: 'assets/v.22222222.mp4', kind: 'video' }, { elementId: 'under' });
    expect(plan.warnings.sort()).toEqual(['sync', 'wipe']);
    const plain = deckOf([{ id: 's1', elements: [picture('a')] }]);
    expect(planRelink(plain, OLD, NEW_SAME_SHAPE).warnings).toEqual([]);
  });
});

describe('references written inside objects (Replace everywhere only)', () => {
  it('rewrites src, poster and url() references, and nothing written as prose or code', () => {
    const deck = deckOf([{ id: 's1', elements: [
      { id: 't', type: 'text', ...BOX, html: `<p>See ${OLD} for details <img src="${OLD}"></p>` },
      { id: 'h', type: 'html', ...BOX, html: `<img src='./${OLD}?v=2'><video poster="${OLD}#t"></video>`, css: `.x{background:url("${OLD}")}` },
      { id: 'c', type: 'code', ...BOX, code: `src="${OLD}"` },
      { id: 's', type: 'shape', ...BOX, shape: 'rect', style: { 'background-image': `url(${OLD})` } },
      { id: 'w', type: 'web', ...BOX, src: 'assets/web/page/index.html', poster: OLD },
    ], background: { color: null, image: null } }]);
    deck.slides[0].notes = `Remember ${OLD}`;
    const plan = planRelink(deck, OLD, NEW_SAME_SHAPE);
    const next = applied(deck, plan);
    const n = NEW_SAME_SHAPE.src;
    expect((element(next, 's1', 't') as { html: string }).html).toBe(`<p>See ${OLD} for details <img src="${n}"></p>`);
    expect((element(next, 's1', 'h') as { html: string }).html).toBe(`<img src='./${n}?v=2'><video poster="${n}#t"></video>`);
    expect((element(next, 's1', 'h') as { css: string }).css).toBe(`.x{background:url("${n}")}`);
    expect((element(next, 's1', 'c') as { code: string }).code).toBe(`src="${OLD}"`);
    expect(element(next, 's1', 's').style['background-image']).toBe(`url(${n})`);
    expect((element(next, 's1', 'w') as { poster: string }).poster).toBe(n);
    expect(next.slides[0].notes).toBe(`Remember ${OLD}`);
    expect(relinkUseCount(plan)).toBe(4);
  });

  it('does not match a longer name that starts with the old one', () => {
    const deck = deckOf([{ id: 's1', elements: [
      { id: 't', type: 'text', ...BOX, html: `<img src="${OLD}.bak"><img src="assets/x${OLD.slice(7)}">` },
    ] }]);
    expect(relinkPlanChanges(planRelink(deck, OLD, NEW_SAME_SHAPE))).toBe(false);
  });

  it('a one-object replace rewrites nothing else', () => {
    const deck = deckOf([{ id: 's1', elements: [
      picture('a'),
      { id: 't', type: 'text', ...BOX, html: `<img src="${OLD}">` },
    ] }]);
    expect(planRelink(deck, OLD, NEW_SAME_SHAPE, { elementId: 'a' }).elements.map((change) => change.before.id)).toEqual(['a']);
  });
});

describe('slide designs (layout masters)', () => {
  function withMaster(): Deck {
    const base = deckOf([{ id: 's1', elements: [picture('a')] }]);
    const master = { background: { color: null, image: OLD }, elements: [picture('logo')] };
    const empty = { background: { color: null, image: null }, elements: [] };
    return parseDeck({ ...base, layoutMasters: { freeform: empty, standard: master, title: empty } });
  }

  it('changes a slide design picture and background, counted with the rest', () => {
    const deck = withMaster();
    const plan = planRelink(deck, OLD, NEW_SAME_SHAPE);
    expect(plan.masters).toEqual(['standard']);
    expect(plan.slides).toEqual(['s1']);
    expect(relinkUseCount(plan)).toBe(3);
    const next = applied(deck, plan);
    expect(next.layoutMasters?.standard.background.image).toBe(NEW_SAME_SHAPE.src);
    expect((next.layoutMasters?.standard.elements[0] as { src: string }).src).toBe(NEW_SAME_SHAPE.src);
  });
});

describe('as collaboration operations (server and CLI)', () => {
  it('give exactly the deck the editor makes', () => {
    const base = deckOf([
      { id: 's1', elements: [picture('a', { sourceBox: { x: 0, y: 0, w: 1600, h: 900 } }), { id: 't', type: 'text', ...BOX, html: `<img src="${OLD}">` }] },
      { id: 's2', elements: [], background: { color: '#fff', image: OLD } },
      { id: 's3', elements: [picture('untouched', { src: 'assets/other.png' })] },
    ]);
    const master = { background: { color: null, image: null }, elements: [picture('logo')] };
    const empty = { background: { color: null, image: null }, elements: [] };
    const deck = parseDeck({ ...base, layoutMasters: { freeform: empty, standard: master, title: empty } });
    const plan = planRelink(deck, OLD, NEW_SQUARE);
    const ops = relinkOperations(deck, plan);
    expect(ops.map((op) => op.op)).toEqual(['setSlideProperties', 'replaceElement', 'replaceElement', 'updateDeck']);
    const textOp = ops.find((op) => op.op === 'replaceElement' && op.elementId === 't');
    expect(textOp && 'baseHtml' in textOp ? textOp.baseHtml : undefined).toBe(`<img src="${OLD}">`);
    const viaOps = applyAgentOperations(deck, ops);
    expect(JSON.stringify(viaOps)).toBe(JSON.stringify(applied(deck, plan)));
  });

  it('skip an object a collaborator changed after the plan was made', () => {
    const deck = deckOf([{ id: 's1', elements: [picture('a')] }]);
    const plan = planRelink(deck, OLD, NEW_SAME_SHAPE);
    const moved = structuredClone(deck);
    moved.slides[0].elements[0] = { ...moved.slides[0].elements[0], x: 999 };
    applyRelinkPlan(moved, plan);
    expect((moved.slides[0].elements[0] as { src: string }).src).toBe(OLD);
  });
});
