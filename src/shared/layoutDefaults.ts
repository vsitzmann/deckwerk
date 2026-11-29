import type { Deck, TextEl } from './deck.js';

function placeholder(
  id: string,
  slot: 'title' | 'body',
  box: Pick<TextEl, 'x' | 'y' | 'w' | 'h' | 'align' | 'valign'>,
): TextEl {
  return {
    id,
    type: 'text',
    ...box,
    rot: 0,
    z: slot === 'title' ? 10 : 11,
    opacity: 1,
    class: [`role-${slot}`, 'placeholder'],
    style: {},
    html: slot === 'title' ? 'Slide title' : 'Body text',
    autoFit: true,
    layoutPlaceholder: slot,
  };
}

/** Initial masters exactly match the legacy geometry, so installing them is visually neutral. */
export function defaultLayoutMasters(): NonNullable<Deck['layoutMasters']> {
  return {
    freeform: { background: { color: null, image: null }, elements: [] },
    standard: {
      background: { color: null, image: null },
      elements: [
        placeholder('master-standard-title', 'title', {
          x: 120, y: 58, w: 1680, h: 142, align: 'left', valign: 'middle',
        }),
        placeholder('master-standard-body', 'body', {
          x: 120, y: 252, w: 1680, h: 700, align: 'left', valign: 'top',
        }),
      ],
    },
    title: {
      background: { color: null, image: null },
      elements: [
        placeholder('master-title-title', 'title', {
          x: 180, y: 350, w: 1560, h: 300, align: 'center', valign: 'middle',
        }),
      ],
    },
  };
}
