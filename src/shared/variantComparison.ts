import type { Slide } from './deck.js';
import { jsonEqual } from './jsonData.js';

interface SlidePosition {
  slide: Slide;
  index: number;
}

export interface VariantComparisonRow {
  left?: SlidePosition;
  right?: SlidePosition;
  changed: boolean;
  moved: boolean;
}

export function compareVariantSlides(left: Slide[], right: Slide[]): VariantComparisonRow[] {
  const leftRows = left.map((slide, index): VariantComparisonRow => ({
    left: { slide, index }, changed: false, moved: false,
  }));
  const leftById = new Map(leftRows.map((row) => [row.left!.slide.id, row]));
  const rightRows = right.map((slide, index): SlidePosition => ({ slide, index }));
  const matches = new Map<string, VariantComparisonRow>();
  for (const position of rightRows) {
    const row = leftById.get(position.slide.id);
    if (row) matches.set(position.slide.id, row);
  }
  const paired = new Set(matches.values());
  const unmatchedRight = rightRows.filter(({ slide }) => !matches.has(slide.id));

  const pairBy = (key: (slide: Slide) => string | undefined, unique: boolean): void => {
    const groups = new Map<string, { left: VariantComparisonRow[]; right: SlidePosition[] }>();
    const group = (slide: Slide) => {
      const id = key(slide);
      if (id === undefined) return undefined;
      const existing = groups.get(id);
      if (existing) return existing;
      const added = { left: [], right: [] };
      groups.set(id, added);
      return added;
    };
    for (const row of leftRows) if (!paired.has(row)) group(row.left!.slide)?.left.push(row);
    for (const position of unmatchedRight) {
      if (!matches.has(position.slide.id)) group(position.slide)?.right.push(position);
    }
    for (const { left: candidates, right: positions } of groups.values()) {
      if (unique && (candidates.length !== 1 || positions.length !== 1)) continue;
      for (let index = 0; index < Math.min(candidates.length, positions.length); index++) {
        matches.set(positions[index].slide.id, candidates[index]);
        paired.add(candidates[index]);
      }
    }
  };
  pairBy((slide) => slide.variantSourceId ?? slide.id, false);
  // Older detached slides have no source id. Recover unique matches from
  // element ancestry when at least one object survives in each slide.
  pairBy((slide) => slide.elements.length
    ? JSON.stringify(slide.elements.map((el) => el.lineageId ?? el.id).sort())
    : undefined, true);

  const before = new Map<VariantComparisonRow, VariantComparisonRow[]>();
  let pending: VariantComparisonRow[] = [];
  for (const position of rightRows) {
    const row = matches.get(position.slide.id);
    if (!row) {
      pending.push({ right: position, changed: false, moved: false });
      continue;
    }
    row.right = position;
    row.moved = row.left!.index !== position.index;
    row.changed = row.left!.slide !== position.slide
      && !jsonEqual(slideContent(row.left!.slide), slideContent(position.slide));
    if (pending.length) before.set(row, pending);
    pending = [];
  }
  return [...leftRows.flatMap((row) => [...(before.get(row) ?? []), row]), ...pending];
}

function slideContent(slide: Slide): unknown {
  const { id: _id, variantSourceId: _source, comments: _comments, skipped: _skipped, elements, timeline, ...props } = slide;
  const ids = new Map(elements.map((element, index) => [element.id, index]));
  return {
    ...props,
    elements: elements.map(({ id: _elementId, comments: _review, lineageId: _lineage, ...element }) => element),
    timeline: timeline.map(({ trigger, action }) => ({
      trigger: { ...trigger, ref: trigger.ref ? ids.get(trigger.ref) : trigger.ref },
      action: { ...action, target: ids.get(action.target) },
    })),
  };
}

export function variantComparisonLabel(row: VariantComparisonRow): string {
  if (!row.left) return 'Right only';
  if (!row.right) return 'Left only';
  const states = [];
  if (row.changed) states.push('Changed');
  if (Boolean(row.left.slide.skipped) !== Boolean(row.right.slide.skipped)) {
    states.push(row.left.slide.skipped ? 'Hidden on left' : 'Hidden on right');
  }
  if (row.moved) states.push('Different position');
  if (states.length) return states.join(' · ');
  return row.left.slide.id === row.right.slide.id ? 'Shared' : 'Same content';
}
