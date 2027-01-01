import type { Slide, TimelineEntry } from '@shared/deck.js';
import { makeId } from '@shared/geometry.js';
import {
  DEFAULT_BLUR_DURATION,
  DEFAULT_POP_DURATION,
  DEFAULT_DISSOLVE_DURATION,
  DEFAULT_DRAW_DURATION,
  buildEffect,
  effectDuration,
  popScales,
  expandTimeline,
  groupIntoSteps,
  isParagraphBuild,
  unitClicks,
} from '@shared/timeline.js';
import type { BuildPreview } from './buildPreview.js';
import { durationField } from './durationField.js';
import {
  addEquationActionOptions,
  applyEquationActionChoice,
  equationActionValue,
  equationBuildButtons,
  equationBuildControls,
} from './equationBuildPanel.js';
import { countParagraphs, paragraphTexts } from '@shared/paragraphs.js';
import { describeElement, elementKind, renderElementLabel } from './elementLabel.js';
import type { EditorStore } from './store.js';
import { describeLines, isLineBuild } from '@shared/codeBlocks.js';
import {
  CODE_EFFECT_LABELS,
  addCodeActionOptions,
  applyCodeActionChoice,
  byLineBuild,
  codeActionValue,
  isRangedLineBuild,
  lineBuildControls,
  lineBuildName,
  lineBuildRange,
  pickedLinesBuild,
} from './lineBuildPanel.js';

/**
 * The Props tab's section: a ruled block under an `insp-subtitle` heading. The
 * markup matches the inspector's `optionSection` so every side panel reads with
 * the same hierarchy.
 */
function panelSection(title: string, extraClass = ''): { section: HTMLElement; head: HTMLElement } {
  const section = document.createElement('section');
  section.className = `insp-option-section ${extraClass}`.trim();
  const head = document.createElement('div');
  head.className = 'insp-subtitle-row';
  const heading = document.createElement('h4');
  heading.className = 'insp-subtitle';
  heading.textContent = title;
  head.appendChild(heading);
  section.appendChild(head);
  return { section, head };
}

const TRIGGER_CHOICES: Array<{
  value: TimelineEntry['trigger']['on'];
  label: string;
  title: string;
  /** How the build starts, as the card's timing sentence says it. */
  sentence: string;
  /** The overview row's short form; a click needs none, its step heading says it. */
  short: string;
}> = [
  { value: 'click', label: 'On click', title: 'Waits for a click', sentence: 'Waits for your click', short: '' },
  { value: 'afterPrev', label: 'After previous', title: 'Starts when the build before it has finished', sentence: 'Starts when the build before it has finished', short: 'after' },
  { value: 'withPrev', label: 'With previous', title: 'Starts at the same moment as the build before it', sentence: 'Starts together with the build before it', short: 'with' },
  { value: 'mediaEnd', label: 'After it ends', title: 'Starts when the video or sound the build before it plays has ended', sentence: 'Starts when the clip before it has played to its end', short: 'after clip' },
];

/** Every effect the menu can offer, under the heading it is grouped by and saying what it does. */
const EFFECT_LABELS: Record<string, { group: string; label: string; short: string }> = {
  appear: { group: 'Appear', label: 'Appear — at once', short: 'Appear' },
  'appear:paragraph': { group: 'Appear', label: 'Appear by paragraph — one per click', short: 'By paragraph' },
  'appear:dissolve': { group: 'Appear', label: 'Dissolve in — fades in', short: 'Dissolve in' },
  'appear:blur': { group: 'Appear', label: 'Blur in — comes into focus', short: 'Blur in' },
  'appear:pop': { group: 'Appear', label: 'Pop in — grows, overshoots, settles', short: 'Pop in' },
  'appear:draw': { group: 'Appear', label: 'Line draw — traced from its start', short: 'Line draw' },
  disappear: { group: 'Disappear', label: 'Disappear — at once', short: 'Disappear' },
  'disappear:dissolve': { group: 'Disappear', label: 'Dissolve out — fades out', short: 'Dissolve out' },
  'disappear:blur': { group: 'Disappear', label: 'Blur out — goes out of focus', short: 'Blur out' },
  pulse: { group: 'Emphasis', label: 'Pulse — swells and settles back', short: 'Pulse' },
  'pulse:lift': { group: 'Emphasis', label: 'Pulse (lift) — rises off the slide and back', short: 'Pulse (lift)' },
  jiggle: { group: 'Emphasis', label: 'Jiggle — wobbles in place', short: 'Jiggle' },
  pop: { group: 'Emphasis', label: 'Pop — a quick bump in size', short: 'Pop' },
  'terms:appear': { group: 'Equation', label: 'Build terms — one marked term per click', short: 'Build terms' },
  'terms:color': { group: 'Equation', label: 'Colour terms — tints the marked terms', short: 'Colour terms' },
  play: { group: 'Media', label: 'Play — starts the clip', short: 'Play' },
  pause: { group: 'Media', label: 'Pause — stops the clip', short: 'Pause' },
  ...CODE_EFFECT_LABELS,
};
const EFFECT_GROUPS = ['Code lines', 'Appear', 'Disappear', 'Emphasis', 'Equation', 'Media'];

/** The effect menu's value for an entry: what it does and how. */
function effectValue(entry: TimelineEntry, slide: Slide): string {
  const effect = buildEffect(entry, slide);
  return codeActionValue(entry) ?? equationActionValue(entry) ?? (isParagraphBuild(entry, slide) ? 'appear:paragraph'
    : effect ? `${entry.action.type}:${effect}` : entry.action.type);
}

/** Put the menu's options under their headings, each named for what it does. */
function groupEffectOptions(select: HTMLSelectElement): void {
  const groups = new Map<string, HTMLOptGroupElement>();
  for (const option of [...select.options]) {
    const known = EFFECT_LABELS[option.value];
    const group = known?.group ?? 'Emphasis';
    if (known) option.textContent = known.label;
    let optgroup = groups.get(group);
    if (!optgroup) {
      optgroup = document.createElement('optgroup');
      optgroup.label = group;
      groups.set(group, optgroup);
    }
    optgroup.appendChild(option);
  }
  select.replaceChildren(...EFFECT_GROUPS.map((name) => groups.get(name)).filter((g): g is HTMLOptGroupElement => !!g));
}

/** A delay or duration in words: "0.6 s", "no delay". */
function seconds(ms: number): string {
  return `${Math.round(ms / 100) / 10} s`;
}

/**
 * Authoring for builds.
 *
 * Entries are shown grouped by the step they belong to, because "what appears
 * on the third click" is the question you actually ask while writing a talk.
 * The underlying array stays flat and ordered — the grouping is presentation.
 */
export class TimelinePanel {
  private host: HTMLElement;
  private store: EditorStore;
  private preview: BuildPreview | null;
  private previewButtons: { selection: HTMLButtonElement; slide: HTMLButtonElement } | null = null;
  /** Which of the two buttons started the preview playing now: that one reads Stop. */
  private previewStartedBy: 'selection' | 'slide' | null = null;
  private draggingEntryId: string | null = null;
  /** The builds of the click whose pill is being dragged, in build order. */
  private draggingGroup: string[] | null = null;
  /** Where a dragged pill would land now: beside or into the click `group`. */
  private groupDrop: { group: string[]; mode: BuildDropMode } | null = null;
  /** Each click's builds in the overview, keyed by the click's first build. */
  private groups = new Map<string, string[]>();
  /** Where the pointer is while a build is dragged, for scrolling the list under it. */
  private dragScroll: { x: number; y: number; frame: number; stop: () => void } | null = null;
  /** The build whose settings show under the overview. */
  private selectedEntryId: string | null = null;
  /**
   * Builds picked together in the overview with Shift or Cmd/Ctrl, in build
   * order; empty unless there are two or more. Picking them selects their
   * objects on the slide, and the pick lasts only while that selection does.
   */
  private multiEntryIds: string[] = [];
  private multiSelectionKey: string | null = null;
  /** Where a Shift-click range starts: the last build clicked. */
  private entryAnchorId: string | null = null;
  /** The overview's builds in the order its rows show them, for Shift ranges. */
  private overviewOrder: string[] = [];
  /** The row to give focus once the panel is drawn again (after a keyboard delete). */
  private focusAfterRender: string | null = null;
  private stale = false;
  /** Lights up objects on the slide while their builds are pointed at here. */
  private highlightObjects: (elementIds: string[] | null) => void;
  /** Whether this panel is lighting objects up now, so a redraw can let go. */
  private highlighting = false;

  constructor(
    host: HTMLElement,
    store: EditorStore,
    preview: BuildPreview | null = null,
    highlightObjects: (elementIds: string[] | null) => void = () => {},
  ) {
    this.host = host;
    this.store = store;
    this.preview = preview;
    this.highlightObjects = highlightObjects;
    preview?.onChange(() => this.syncPreviewButtons());
    store.subscribe(() => {
      if (this.host.hidden) {
        this.stale = true;
        return;
      }
      this.render();
    });
    new MutationObserver(() => {
      if (!this.host.hidden && this.stale) this.render();
    }).observe(this.host, { attributes: true, attributeFilter: ['hidden'] });
    this.render();
  }

  render(): void {
    // Every render draws new rows. A row that had focus gets it back, so the
    // keys meant for the build order (Delete, Cmd/Ctrl+A) keep reaching it
    // rather than the window, where they act on the slide's objects.
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && this.host.contains(active)
      ? active.closest<HTMLElement>('.build-overview-row')?.dataset.entryId ?? null
      : null;
    this.renderPanel();
    const refocus = this.focusAfterRender ?? focused;
    this.focusAfterRender = null;
    if (refocus) {
      [...this.host.querySelectorAll<HTMLElement>('.build-overview-row')]
        .find((row) => row.dataset.entryId === refocus)?.focus({ preventScroll: true });
    }
  }

  private renderPanel(): void {
    this.stale = false;
    this.overviewOrder = [];
    const slide = this.store.slide;
    // Every render draws a new list; keep it scrolled where it was, so
    // picking or dropping a build far down does not jump back to the top.
    const oldList = this.host.querySelector<HTMLElement>('.build-overview');
    const listScroll = oldList?.dataset.slideId === slide?.id ? oldList?.scrollTop ?? 0 : 0;
    this.host.replaceChildren();
    this.previewButtons = null;
    // The row being pointed at is gone; the slide must not stay lit for it.
    if (this.highlighting) this.highlight(null);
    if (!slide) return;

    const header = document.createElement('div');
    header.className = 'panel-header';
    const title = document.createElement('h3');
    title.className = 'insp-title';
    title.textContent = 'Build';
    header.appendChild(title);
    this.host.appendChild(header);
    if (this.preview) this.host.appendChild(this.previewControls(slide.timeline.length > 0));

    const selection = this.store.get().selection;

    const elements = panelSection('Elements', 'build-elements-section');
    this.host.appendChild(elements.section);

    // Builds are numbered by the click they run on, as the badges on the
    // canvas are, so a card can be matched to its object and its moment at a
    // glance. A by-paragraph card spans several units, one per paragraph,
    // collected under its id.
    const clicks = unitClicks(slide);
    const numbersBySource = new Map<string, number[]>();
    const numbersByTarget = new Map<string, number[]>();
    expandTimeline(slide).forEach((unit, i) => {
      const list = numbersBySource.get(unit.sourceId) ?? [];
      list.push(clicks[i]);
      numbersBySource.set(unit.sourceId, list);
      const entry = slide.timeline.find((e) => e.id === unit.sourceId);
      if (entry) {
        const byTarget = numbersByTarget.get(entry.action.target) ?? [];
        if (!byTarget.includes(clicks[i])) byTarget.push(clicks[i]);
        numbersByTarget.set(entry.action.target, byTarget);
      }
    });

    // Text with several paragraphs can build in line by line: one stored
    // entry that fans out into a step per paragraph, in document order.
    const selected = slide.elements.filter((el) => selection.has(el.id));
    const paraTarget =
      selected.length === 1 && selected[0].type === 'text' ? selected[0] : null;
    if (paraTarget && (countParagraphs(paraTarget.html) > 1 || countParagraphs(paraTarget.html, true) > 1)) {
      const addPara = document.createElement('button');
      addPara.className = 'ghost build-add-paragraph';
      addPara.textContent = 'Add animation by paragraph';
      addPara.title = 'Reveal this text one paragraph per click';
      addPara.addEventListener('click', () => this.addParagraphAnimation(paraTarget.id));
      elements.head.appendChild(addPara);
    }
    // An equation with marked terms builds term by term; anything can pulse.
    elements.head.append(...equationBuildButtons(selected, (entry, label) => this.store.commit((deck) => {
      deck.slides[this.store.get().slideIndex].timeline.push(entry);
    }, { label })));
    // A code block builds by lines as text builds by paragraphs: the whole
    // block one line per click, or (below) just the lines picked in its gutter.
    const codeTarget = selected.length === 1 && selected[0].type === 'code' ? selected[0] : null;
    const picked = codeTarget ? this.store.codeLineSelection() : null;
    if (codeTarget) {
      const addLines = document.createElement('button');
      addLines.className = 'ghost build-add-paragraph build-add-lines';
      addLines.textContent = 'Add animation by line';
      addLines.title = 'Reveal this code one line per click';
      addLines.addEventListener('click', () => this.store.commit((deck) => {
        deck.slides[this.store.get().slideIndex].timeline.push(byLineBuild(codeTarget.id));
      }, { label: 'Add animation by line' }));
      elements.head.appendChild(addLines);
    }

    // The list mirrors the canvas selection: picking an object on the slide
    // lights up its row here, and picking a row selects it on the slide, so
    // "add animation" never requires hunting through the list. Each row
    // carries the clicks that animate it, so the answer to
    // "is this built yet" is on the row rather than in the cards below.
    const list = document.createElement('div');
    list.className = 'build-element-list';
    for (const element of slide.elements) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'build-element-row';
      row.dataset.elementId = element.id;
      row.dataset.kind = elementKind(element);
      row.classList.toggle('selected', selection.has(element.id));
      renderElementLabel(row, element);
      const steps = numbersByTarget.get(element.id);
      // Written as the canvas badge writes them, so the two read alike.
      if (steps) row.dataset.steps = steps.join(',');
      row.title = steps
        ? `${describeElement(element)} · ${steps.length > 1 ? 'clicks' : 'click'} ${steps.join(', ')}`
        : describeElement(element);
      row.addEventListener('click', () => this.store.select([element.id]));
      list.appendChild(row);
    }
    elements.section.appendChild(list);

    const add = document.createElement('button');
    add.className = 'panel-action';
    const pickedLines = picked
      ? describeLines(Array.from({ length: picked.to - picked.from + 1 }, (_, i) => picked.from + i)) : null;
    add.textContent = pickedLines ? `Add animation to ${pickedLines}` : 'Add animation';
    add.disabled = selection.size === 0;
    add.title = add.disabled
      ? 'Select an element on the slide or in the list first'
      : pickedLines
        ? `Hide ${pickedLines} until the next click; change it to a highlight or a dim below`
        : selected.length === 1
          ? `Hide “${describeElement(selected[0])}” until the next click`
          : `Hide the ${selected.length} selected elements until the next click`;
    add.addEventListener('click', () => {
      if (picked) {
        const entry = pickedLinesBuild(picked);
        this.selectedEntryId = entry.id;
        this.store.commit((deck) => {
          deck.slides[this.store.get().slideIndex].timeline.push(entry);
        }, { label: `Add animation to ${pickedLines}` });
      } else this.addAnimationForSelection();
    });
    elements.section.appendChild(add);
    if (codeTarget && !picked) {
      const hint = document.createElement('p');
      hint.className = 'insp-hint build-lines-hint';
      hint.textContent = codeTarget.lineNumbers
        ? 'Click a line number on the slide to animate just that line; Shift-click for a range.'
        : 'Click left of a line on the slide to animate just that line; Shift-click for a range.';
      elements.section.appendChild(hint);
    }

    const stepsSection = panelSection('Build order', 'build-steps-section').section;
    this.host.appendChild(stepsSection);

    if (slide.timeline.length === 0) {
      const hint = document.createElement('p');
      hint.className = 'insp-hint';
      hint.textContent =
        'No build steps. Everything is visible when the slide appears, and clips with autoplay start immediately.';
      stepsSection.appendChild(hint);
      return;
    }

    const multi = this.currentMultiPick(slide, selection);
    // The build whose settings show below: the one picked in the overview,
    // or else the first one that animates what is selected on the slide.
    let chosen = slide.timeline.find((e) => e.id === this.selectedEntryId);
    if (multi.length > 0) {
      chosen = undefined;
    } else if (selection.size > 0 && (!chosen || !selection.has(chosen.action.target))) {
      chosen = slide.timeline.find((e) => selection.has(e.action.target));
    }
    // Lines picked in a block's gutter pick the build on exactly those lines.
    if (picked && multi.length === 0) {
      const range = (entry: TimelineEntry) => lineBuildRange(entry);
      const onPicked = slide.timeline.find((e) => e.action.target === picked.elementId
        && range(e)?.from === picked.from && range(e)?.to === picked.to);
      if (onPicked && !(chosen && range(chosen)?.from === picked.from && range(chosen)?.to === picked.to)) {
        chosen = onPicked;
      }
    }
    if (multi.length === 0) this.selectedEntryId = chosen?.id ?? null;
    const pickedIds = new Set(multi.length > 0 ? multi : chosen ? [chosen.id] : []);

    // The overview: one single-line row per build, the builds of each click
    // beside one pill with that click's number, so the whole slide's
    // choreography reads at a glance. Steps are expanded units, but rows are
    // stored entries: a by-paragraph entry is one row, at the step where its
    // first paragraph fires, and its pill spans the clicks it takes.
    const rendered = new Set<string>();
    const steps = groupIntoSteps(slide);
    const overview = document.createElement('div');
    overview.className = 'build-overview';
    overview.dataset.slideId = slide.id;
    overview.setAttribute('role', 'list');
    const groups: Array<{ first: number; last: number; rows: HTMLElement[] }> = [];
    this.groups.clear();
    steps.forEach((units, stepIndex) => {
      const rows: HTMLElement[] = [];
      for (const unit of units) {
        if (rendered.has(unit.sourceId)) continue;
        rendered.add(unit.sourceId);
        const entry = slide.timeline.find((e) => e.id === unit.sourceId);
        if (!entry) continue;
        this.overviewOrder.push(entry.id);
        rows.push(this.orderRow(entry, slide, pickedIds.has(entry.id)));
      }
      if (rows.length > 0) groups.push({ first: stepIndex, last: stepIndex, rows });
      else if (groups.length > 0) groups[groups.length - 1].last = stepIndex;
    });
    for (const { first, last, rows } of groups) {
      const ids = rows.map((row) => row.dataset.entryId!);
      for (const row of rows) row.dataset.group = ids[0];
      const clicksText = last > first ? `${first}–${last}` : String(first);
      const pill = document.createElement('span');
      pill.className = 'build-click-pill';
      pill.textContent = clicksText;
      pill.title = first === 0 ? 'Builds as the slide appears' : `Builds on click ${clicksText}`;
      pill.setAttribute('aria-hidden', 'true');
      pill.style.gridRow = `span ${rows.length}`;
      pill.addEventListener('pointerenter', () => this.highlight(rows.map((row) => row.dataset.target!)));
      pill.addEventListener('pointerleave', () => this.highlight(null));
      // The pill takes a drop as the gap above its click's first build: a much
      // bigger target than that row's top edge when moving a build up. A
      // dragged pill lands above or below this click by the pointer's half.
      pill.dataset.group = ids[0];
      this.dropTarget(pill, ids[0], (event) => {
        if (!this.draggingGroup) return 'before';
        const bounds = pill.getBoundingClientRect();
        return bounds.height > 0 && event.clientY > bounds.top + bounds.height / 2 ? 'after' : 'before';
      }, ids);
      // Dragging the pill moves its whole click, every build beside it.
      pill.draggable = true;
      pill.addEventListener('dragstart', (event) => {
        this.draggingGroup = ids;
        pill.classList.add('dragging');
        for (const row of rows) row.classList.add('dragging');
        event.dataTransfer?.setData('text/plain', ids.join(' '));
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        this.startDragScroll();
      });
      pill.addEventListener('dragend', () => {
        this.draggingGroup = null;
        this.showGroupDrop(null);
        pill.classList.remove('dragging');
        for (const row of rows) row.classList.remove('dragging');
      });
      rows[0].dataset.clickStart = '';
      for (const row of rows) row.setAttribute('aria-label', `${first === 0 ? 'On enter' : `Click ${clicksText}`}: ${row.title}`);
      overview.append(pill, ...rows);
      this.groups.set(ids[0], ids);
    }
    overview.addEventListener('keydown', (event) => this.overviewKey(event, multi));
    stepsSection.appendChild(overview);
    overview.scrollTop = listScroll;

    const detail = panelSection(multi.length > 0 ? 'Selected builds' : 'Selected build', 'build-detail-section').section;
    this.host.appendChild(detail);
    if (multi.length > 0) {
      detail.appendChild(this.multiPickCard(multi));
    } else if (chosen) {
      detail.appendChild(this.entryRow(chosen, slide, numbersBySource.get(chosen.id) ?? []));
    } else {
      const hint = document.createElement('p');
      hint.className = 'insp-hint';
      hint.textContent = 'Pick a build above to change its effect, when it starts and how long it takes.';
      detail.appendChild(hint);
    }
  }

  /**
   * One build in the overview: what it animates, the effect and how it
   * starts. Pointing at it lights its object up on the slide; clicking picks
   * it (and its object); dragging reorders, or drops it in the middle of
   * another row to run with it.
   */
  private orderRow(entry: TimelineEntry, slide: Slide, picked: boolean): HTMLElement {
    const row = document.createElement('div');
    row.className = 'build-overview-row';
    row.setAttribute('role', 'listitem');
    row.setAttribute('aria-selected', String(picked));
    row.dataset.entryId = entry.id;
    row.dataset.target = entry.action.target;
    row.dataset.trigger = entry.trigger.on;
    row.classList.toggle('selected', picked);
    row.draggable = true;
    row.tabIndex = 0;
    const targetEl = slide.elements.find((el) => el.id === entry.action.target);
    const name = document.createElement('span');
    name.className = 'build-target-name';
    const linesName = lineBuildName(entry);
    if (linesName) name.textContent = linesName;
    else if (targetEl) renderElementLabel(name, targetEl);
    else name.textContent = '(missing element)';
    const effect = buildEffect(entry, slide);
    const what = document.createElement('span');
    what.className = 'build-overview-effect';
    const effectName = EFFECT_LABELS[effectValue(entry, slide)]?.short ?? effectValue(entry, slide);
    what.textContent = effect ? `${effectName} · ${seconds(effectDuration(entry, effect))}` : effectName;
    const when = document.createElement('span');
    when.className = 'build-overview-when';
    const trigger = TRIGGER_CHOICES.find((choice) => choice.value === entry.trigger.on);
    const delay = entry.trigger.delay > 0 ? `+${seconds(entry.trigger.delay)}` : '';
    when.textContent = [trigger?.short ?? entry.trigger.on, delay].filter(Boolean).join(' ');
    row.title = `${linesName ?? (targetEl ? describeElement(targetEl) : 'Missing element')}: ${what.textContent}, `
      + `${(trigger?.label ?? entry.trigger.on).toLowerCase()}${delay ? ` ${delay}` : ''}`;
    row.append(name, what, when);
    row.addEventListener('pointerenter', () => this.highlight([entry.action.target]));
    row.addEventListener('pointerleave', () => this.highlight(null));
    row.addEventListener('click', (event) => this.clickRow(entry, event));
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.entryAnchorId = entry.id;
        this.pickEntry(entry);
      }
    });
    row.addEventListener('dragstart', (event) => {
      this.draggingEntryId = entry.id;
      row.classList.add('dragging');
      event.dataTransfer?.setData('text/plain', entry.id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      this.startDragScroll();
    });
    row.addEventListener('dragend', () => {
      this.draggingEntryId = null;
      row.classList.remove('dragging');
    });
    this.dropTarget(row, entry.id, (event) => {
      const bounds = row.getBoundingClientRect();
      const ratio = bounds.height > 0 ? (event.clientY - bounds.top) / bounds.height : 0.5;
      return ratio > 0.33 && ratio < 0.67 ? 'fuse' : ratio <= 0.33 ? 'before' : 'after';
    });
    return row;
  }

  /**
   * Lights up the builds of the object pointed at on the slide (null: none),
   * as pointing at a build here lights up its object there.
   */
  highlightBuildsOf(elementId: string | null): void {
    for (const row of this.host.querySelectorAll<HTMLElement>('.build-overview-row')) {
      row.classList.toggle('linked', elementId !== null && row.dataset.target === elementId);
    }
  }

  private highlight(elementIds: string[] | null): void {
    this.highlighting = elementIds !== null;
    this.highlightObjects(elementIds);
  }

  /**
   * Lets a dragged build drop on `el`, placed relative to the build `targetId`
   * as `modeAt` says for the pointer's position; `el` shows that as its
   * `data-drop-mode` while the build hovers over it. A dragged pill drops
   * beside or into the click `el` belongs to instead (its `data-group`).
   */
  private dropTarget(
    el: HTMLElement,
    targetId: string,
    modeAt: (event: DragEvent) => BuildDropMode,
    group?: string[],
  ): void {
    const targetGroup = () => group ?? this.groups.get(el.dataset.group ?? '') ?? [targetId];
    el.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      if (this.draggingGroup) {
        const into = targetGroup();
        if (into[0] === this.draggingGroup[0]) this.showGroupDrop(null);
        else this.showGroupDrop({ group: into, mode: modeAt(event) });
        return;
      }
      el.dataset.dropMode = modeAt(event);
    });
    el.addEventListener('dragleave', () => delete el.dataset.dropMode);
    el.addEventListener('drop', (event) => {
      event.preventDefault();
      if (this.draggingGroup) {
        const dragged = this.draggingGroup;
        const drop = this.groupDrop;
        this.showGroupDrop(null);
        if (!drop || drop.group[0] === dragged[0]) return;
        this.store.commit((deck) => {
          moveBuildGroup(deck.slides[this.store.get().slideIndex].timeline, dragged, drop.group, drop.mode);
        }, { label: drop.mode === 'fuse' ? 'Group build animations' : 'Reorder build animations' });
        return;
      }
      const visualMode = el.dataset.dropMode as BuildDropMode | undefined;
      delete el.dataset.dropMode;
      const dragged = this.draggingEntryId;
      if (!dragged || dragged === targetId) return;
      const mode = visualMode ?? 'after';
      this.store.commit((deck) => {
        const timeline = deck.slides[this.store.get().slideIndex].timeline;
        reorderBuildEntry(timeline, dragged, targetId, mode);
      }, { label: mode === 'fuse' ? 'Group build animations' : 'Reorder build animations' });
    });
  }

  /**
   * Marks where a dragged pill would land: a line above the click's first
   * build or below its last, or an outline round every build of the click it
   * would join. Null clears it.
   */
  private showGroupDrop(drop: { group: string[]; mode: BuildDropMode } | null): void {
    this.groupDrop = drop;
    const edge = drop?.mode === 'before' ? drop.group[0] : drop?.group.at(-1);
    for (const row of this.host.querySelectorAll<HTMLElement>('.build-overview-row')) {
      const id = row.dataset.entryId!;
      if (drop?.mode === 'fuse' && drop.group.includes(id)) row.dataset.groupDrop = 'fuse';
      else if (drop && drop.mode !== 'fuse' && id === edge) row.dataset.groupDrop = drop.mode;
      else delete row.dataset.groupDrop;
    }
  }

  /**
   * While a build is dragged, scrolls the build order (and then the panel)
   * when the pointer nears its top or bottom edge, faster the closer it gets,
   * so a build can be carried to a click that is out of view. Browsers do not
   * reliably do this for a list scrolled inside a panel.
   */
  private startDragScroll(): void {
    this.dragScroll?.stop();
    const track = (event: DragEvent) => {
      if (!this.dragScroll) return;
      this.dragScroll.x = event.clientX;
      this.dragScroll.y = event.clientY;
    };
    // The pointer left the window: nothing to follow until it comes back.
    const leave = (event: DragEvent) => {
      if (this.dragScroll && event.relatedTarget === null) this.dragScroll.y = Number.NaN;
    };
    const stop = () => {
      if (!this.dragScroll) return;
      cancelAnimationFrame(this.dragScroll.frame);
      this.dragScroll = null;
      document.removeEventListener('dragover', track, true);
      document.removeEventListener('dragleave', leave, true);
      document.removeEventListener('drop', stop, true);
      document.removeEventListener('dragend', stop, true);
    };
    const tick = () => {
      const state = this.dragScroll;
      if (!state) return;
      const list = this.host.querySelector<HTMLElement>('.build-overview');
      if (list && !edgeScroll(list, state.x, state.y)) edgeScroll(this.host, state.x, state.y);
      state.frame = requestAnimationFrame(tick);
    };
    this.dragScroll = { x: Number.NaN, y: Number.NaN, frame: requestAnimationFrame(tick), stop };
    document.addEventListener('dragover', track, true);
    document.addEventListener('dragleave', leave, true);
    document.addEventListener('drop', stop, true);
    document.addEventListener('dragend', stop, true);
  }

  /**
   * A click on an overview row, as clicks pick in any list: plain picks this
   * build alone, Cmd/Ctrl adds or drops it, Shift picks the range from the
   * last build clicked (Cmd/Ctrl+Shift adds that range).
   */
  private clickRow(entry: TimelineEntry, event: MouseEvent): void {
    const toggle = event.metaKey || event.ctrlKey;
    const anchor = this.entryAnchorId !== null && this.overviewOrder.includes(this.entryAnchorId)
      ? this.entryAnchorId : null;
    if (!toggle && !(event.shiftKey && anchor)) {
      this.entryAnchorId = entry.id;
      this.pickEntry(entry);
      return;
    }
    const current = this.multiEntryIds.length > 0
      ? this.multiEntryIds
      : this.selectedEntryId ? [this.selectedEntryId] : [];
    let next: string[];
    if (event.shiftKey && anchor) {
      const from = this.overviewOrder.indexOf(anchor);
      const to = this.overviewOrder.indexOf(entry.id);
      const range = this.overviewOrder.slice(Math.min(from, to), Math.max(from, to) + 1);
      next = toggle ? [...current, ...range] : range;
    } else {
      next = current.includes(entry.id) ? current.filter((id) => id !== entry.id) : [...current, entry.id];
      this.entryAnchorId = entry.id;
    }
    this.pickEntries(next);
  }

  /** Pick one build: its settings show below and its object is selected on the slide. */
  private pickEntry(entry: TimelineEntry): void {
    this.multiEntryIds = [];
    this.multiSelectionKey = null;
    this.selectedEntryId = entry.id;
    // Selecting the object re-renders the panel with this build picked; a
    // build on some of a block's lines shows those lines picked too.
    const targetEl = this.store.slide?.elements.find((el) => el.id === entry.action.target);
    const lines = lineBuildRange(entry);
    if (targetEl && lines) this.store.setCodeLineRange(targetEl.id, lines.from, lines.to);
    else if (targetEl) this.store.select([targetEl.id]);
    else this.render();
  }

  /** Pick several builds at once and select every object they animate. */
  private pickEntries(ids: string[]): void {
    const slide = this.store.slide;
    if (!slide) return;
    const wanted = new Set(ids);
    const entries = this.overviewOrder
      .filter((id) => wanted.has(id))
      .map((id) => slide.timeline.find((entry) => entry.id === id))
      .filter((entry): entry is TimelineEntry => entry !== undefined);
    if (entries.length === 1) {
      this.pickEntry(entries[0]);
      return;
    }
    if (entries.length === 0) {
      this.multiEntryIds = [];
      this.multiSelectionKey = null;
      this.selectedEntryId = null;
      if (this.store.get().selection.size > 0) this.store.clearSelection();
      else this.render();
      return;
    }
    const targets = [...new Set(entries.map((entry) => entry.action.target))]
      .filter((id) => slide.elements.some((el) => el.id === id));
    this.multiEntryIds = entries.map((entry) => entry.id);
    this.multiSelectionKey = selectionKey(targets);
    if (selectionKey(this.store.get().selection) === this.multiSelectionKey) this.render();
    else this.store.select(targets);
  }

  /**
   * The builds picked together, or none. A pick lasts while the slide's
   * selection is still the one it made: picking an object on the slide, or
   * any other change of selection, ends it.
   */
  private currentMultiPick(slide: Slide, selection: Set<string>): string[] {
    const ids = this.multiEntryIds.filter((id) => slide.timeline.some((entry) => entry.id === id));
    if (ids.length < 2 || selectionKey(selection) !== this.multiSelectionKey) {
      this.multiEntryIds = [];
      this.multiSelectionKey = null;
      return [];
    }
    this.multiEntryIds = ids;
    return ids;
  }

  /**
   * Keys on a focused overview row. Delete and Backspace remove builds here,
   * never the objects they animate; Cmd/Ctrl+A picks every build.
   */
  private overviewKey(event: KeyboardEvent, multi: string[]): void {
    const row = event.target instanceof HTMLElement
      ? event.target.closest<HTMLElement>('.build-overview-row') : null;
    const id = row?.dataset.entryId;
    if (!id) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      // The focused row goes with the builds picked alongside it; on its own
      // otherwise, as a list deletes what the keyboard is on.
      this.deleteEntries(multi.includes(id) ? multi : [id], true);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      event.stopPropagation();
      this.pickEntries(this.overviewOrder);
    }
  }

  /** What the detail section shows while several builds are picked. */
  private multiPickCard(ids: string[]): HTMLElement {
    const card = document.createElement('div');
    card.className = 'build-multi-pick';
    const note = document.createElement('p');
    note.className = 'insp-hint';
    note.textContent = `${ids.length} builds selected. Shift-click picks a range, Cmd/Ctrl-click adds or removes one.`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'panel-action build-delete-picked';
    remove.textContent = `Delete ${ids.length} builds`;
    remove.title = 'Remove these build steps; the objects stay on the slide (Delete)';
    remove.addEventListener('click', () => this.deleteEntries(ids, false));
    card.append(note, remove);
    return card;
  }

  /**
   * Remove builds in one undoable step. Nothing is left selected on the slide
   * afterwards, so a second Delete that lands on the window cannot take the
   * objects too; from the keyboard, focus moves on to the next build.
   */
  private deleteEntries(ids: string[], fromKeyboard: boolean): void {
    if (ids.length === 0) return;
    const doomed = new Set(ids);
    // The build that takes the first deleted one's place, else the one before it.
    const order = this.overviewOrder;
    const first = Math.max(0, order.findIndex((id) => doomed.has(id)));
    const next = order.slice(first + 1).find((id) => !doomed.has(id))
      ?? order.slice(0, first).reverse().find((id) => !doomed.has(id))
      ?? null;
    this.multiEntryIds = [];
    this.multiSelectionKey = null;
    this.selectedEntryId = null;
    this.entryAnchorId = next;
    if (fromKeyboard) this.focusAfterRender = next;
    const slideIndex = this.store.get().slideIndex;
    // Selection first: cleared after, the panel would pick a remaining build
    // on the same object in between and keep it picked.
    this.store.clearSelection();
    this.store.commit((deck) => {
      const slide = deck.slides[slideIndex];
      slide.timeline = slide.timeline.filter((entry) => !doomed.has(entry.id));
    }, { label: ids.length === 1 ? 'Delete build' : `Delete ${ids.length} builds` });
  }

  /**
   * Preview, as Keynote's Animate inspector has it: play the selected
   * element's build on the slide (or, with Shift, or nothing animated
   * selected, the whole slide). Play slide runs every click in turn. A
   * playing preview's button turns into its Stop. They head the panel, so
   * the row stays put as builds come and go; with none, they are disabled.
   */
  private previewControls(enabled: boolean): HTMLElement {
    const controls = document.createElement('div');
    controls.className = 'build-preview-controls';
    const selection = document.createElement('button');
    selection.type = 'button';
    selection.className = 'build-preview';
    selection.disabled = !enabled;
    selection.addEventListener('click', (event) => {
      if (!this.preview) return;
      if (this.previewStartedBy === 'selection') return this.preview.stop();
      if (event.shiftKey) this.preview.previewSlide();
      else this.preview.previewSelection();
      this.previewStartedBy = 'selection';
      this.syncPreviewButtons();
    });
    const slide = document.createElement('button');
    slide.type = 'button';
    slide.className = 'build-preview-slide';
    slide.disabled = !enabled;
    slide.addEventListener('click', () => {
      if (!this.preview) return;
      if (this.previewStartedBy === 'slide') return this.preview.stop();
      this.preview.previewSlide();
      this.previewStartedBy = 'slide';
      this.syncPreviewButtons();
    });
    controls.append(selection, slide);
    this.previewButtons = { selection, slide };
    this.syncPreviewButtons();
    return controls;
  }

  private syncPreviewButtons(): void {
    if (!this.preview) return;
    if (!this.preview.playing) this.previewStartedBy = null;
    if (!this.previewButtons) return;
    const { selection, slide } = this.previewButtons;
    const show = (
      button: HTMLButtonElement, active: boolean, glyph: string, label: string, title: string,
    ): void => {
      const icon = document.createElement('span');
      icon.className = 'build-preview-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = active ? '■' : glyph;
      const text = document.createElement('span');
      text.className = 'build-preview-label';
      text.textContent = active ? 'Stop' : label;
      button.replaceChildren(icon, text);
      button.title = button.disabled ? 'Add an animation to preview it'
        : active ? 'Stop the preview (Esc)' : title;
      // The one playing takes the accent, so Stop is the first thing seen.
      button.classList.toggle('primary', active);
      button.setAttribute('aria-pressed', String(active));
    };
    show(selection, this.previewStartedBy === 'selection', '▶', 'Preview', this.preview.selectedSteps()
      ? 'Play the selected build on the slide (Shift-click: the whole slide)'
      : 'Play this slide\'s builds (select an animated element to preview only its build)');
    show(slide, this.previewStartedBy === 'slide', '▶▶', 'Play slide',
      'Play every build on this slide from the start, advancing through each click');
  }

  private entryRow(entry: TimelineEntry, slide: Slide, numbers: number[]): HTMLElement {
    const elements = slide.elements;
    const byParagraph = isParagraphBuild(entry, slide);
    // A code block's whole-block line build lists its steps like paragraphs.
    const byLines = isLineBuild(entry, slide) && !isRangedLineBuild(entry);
    const effect = buildEffect(entry, slide);
    const row = document.createElement('div');
    row.className = 'timeline-row';
    row.dataset.entryId = entry.id;
    const targetEl = elements.find((el) => el.id === entry.action.target);

    const action = document.createElement('select');
    action.className = 'build-action';
    action.title = 'What this step does to the element';
    for (const t of ['appear', 'disappear', 'play', 'pause'] as const) {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = t;
      action.appendChild(opt);
    }
    // Text can build in a paragraph at a time; switching back and forth keeps
    // the same card, so changing your mind never means recreating the entry.
    if (targetEl?.type === 'text') {
      const opt = document.createElement('option');
      opt.value = 'appear:paragraph';
      opt.textContent = 'appear by paragraph';
      action.insertBefore(opt, action.children[1]);
    }
    // Any element can dissolve in or out; a line or arrow can also be drawn
    // in from its start to its end. Each is one more choice on the same card.
    const optionAfter = (value: string, label: string, after: string): void => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      const anchor = [...action.options].find((candidate) => candidate.value === after);
      action.insertBefore(opt, anchor?.nextSibling ?? null);
    };
    optionAfter('appear:dissolve', 'dissolve in', 'appear');
    optionAfter('appear:blur', 'blur in', 'appear:dissolve');
    optionAfter('appear:pop', 'pop in', 'appear:blur');
    // Keynote's name for it: a shape drawn in as if by a pen.
    if (targetEl?.type === 'shape') optionAfter('appear:draw', 'line draw', 'appear:blur');
    optionAfter('disappear:dissolve', 'dissolve out', 'disappear');
    optionAfter('disappear:blur', 'blur out', 'disappear:dissolve');
    addEquationActionOptions(action, entry, targetEl);
    addCodeActionOptions(action, entry, targetEl);
    // Group first: moving options into their headings resets the choice.
    groupEffectOptions(action);
    action.value = effectValue(entry, slide);
    action.setAttribute('aria-label', 'Effect');
    action.addEventListener('change', () =>
      this.mutate(entry.id, (e) => {
        const [type, variant] = action.value.split(':') as ['appear', string | undefined];
        e.action.type = type;
        if (variant !== 'paragraph') delete e.action.revealSubBullets;
        if (variant === 'paragraph') e.action.value = 'byParagraph';
        else if (variant === 'draw' || variant === 'dissolve' || variant === 'blur' || variant === 'pop') e.action.value = variant;
        else if (['byParagraph', 'draw', 'dissolve', 'blur', 'pop'].includes(String(e.action.value))) {
          e.action.value = null;
        }
        // A time belongs to an animation; switching between two keeps the author's.
        if (variant === 'draw' || variant === 'dissolve' || variant === 'blur' || variant === 'pop') {
          e.action.duration ??= variant === 'draw' ? DEFAULT_DRAW_DURATION
            : variant === 'blur' ? DEFAULT_BLUR_DURATION
            : variant === 'pop' ? DEFAULT_POP_DURATION : DEFAULT_DISSOLVE_DURATION;
        } else delete e.action.duration;
        if (variant !== 'pop') {
          delete e.action.popFrom;
          delete e.action.popPeak;
        }
        applyEquationActionChoice(e, action.value, this.store.get().deck.themeStyle?.colors.accent);
        applyCodeActionChoice(e, action.value);
      }),
    );

    // How long the animation takes, beside the action that uses it.
    const durationWrap = durationField(
      effect ? effectDuration(entry, effect) : 0,
      (ms) => this.mutate(entry.id, (e) => { e.action.duration = ms; }),
      { inputClass: 'delay-input build-duration', label: 'Animation time' },
    );
    durationWrap.classList.add('build-duration-wrap');

    // A pop's two sizes, in percent of the object's own: where it starts and
    // how far it overshoots before settling.
    const sizes = popScales(entry);
    const percentField = (
      label: string,
      inputClass: string,
      value: number,
      min: number,
      max: number,
      commit: (e: TimelineEntry, size: number) => void,
    ): HTMLElement => {
      const input = document.createElement('input');
      input.type = 'number';
      input.className = `delay-input ${inputClass}`;
      input.min = String(min);
      input.max = String(max);
      input.step = '1';
      input.value = String(Math.round(value * 100));
      input.title = `${label}, in percent of the object's size`;
      input.setAttribute('aria-label', `${label} in percent`);
      input.addEventListener('change', () => {
        const percent = Math.min(max, Math.max(min, Number(input.value) || 0));
        input.value = String(percent);
        this.mutate(entry.id, (e) => commit(e, percent / 100));
      });
      const unit = document.createElement('span');
      unit.className = 'field-unit';
      unit.textContent = '%';
      unit.setAttribute('aria-hidden', 'true');
      const wrap = document.createElement('span');
      wrap.className = 'field-unit-wrap pop-size';
      wrap.append(input, unit);
      return wrap;
    };
    const popFrom = percentField('Starting size', 'build-pop-from', sizes.from, 0, 100,
      (e, size) => { e.action.popFrom = size; });
    const popPeak = percentField('Overshoot size', 'build-pop-peak', sizes.peak, 100, 200,
      (e, size) => { e.action.popPeak = size; });

    // Each card is bound to one element — matching the numbered badge on the
    // canvas — rather than offering a dropdown to retarget it. A by-paragraph
    // card carries its numbers on the paragraph rows below instead.
    const numChip = document.createElement('span');
    numChip.className = 'build-num';
    numChip.textContent = String(numbers[0] ?? 0);
    numChip.title = 'Matches the numbered badge on the slide';

    const name = document.createElement('span');
    name.className = 'build-target-name';
    const linesName = lineBuildName(entry);
    if (linesName) name.textContent = linesName;
    else if (targetEl) renderElementLabel(name, targetEl);
    else name.textContent = '(missing element)';
    name.title = linesName ?? (targetEl ? describeElement(targetEl) : '(missing element)');

    // The trigger is a strip because there are four choices and they are
    // compared, not browsed. A hidden <select> carries the value for keyboard
    // users and the tests; the buttons are its face.
    // "After it ends" only means something when the build before this one
    // plays a video or a sound; anywhere else it is not offered.
    const index = slide.timeline.findIndex((e) => e.id === entry.id);
    const previous = index > 0 ? slide.timeline[index - 1] : undefined;
    const previousPlaysVideo = previous !== undefined
      && (previous.action.type === 'play' || previous.action.type === 'appear')
      && ['video', 'audio'].includes(elements.find((el) => el.id === previous.action.target)?.type ?? '');
    const choices = TRIGGER_CHOICES.filter((choice) =>
      choice.value !== 'mediaEnd' || previousPlaysVideo || entry.trigger.on === 'mediaEnd');
    const trigger = document.createElement('select');
    trigger.className = 'build-trigger segmented-select';
    trigger.setAttribute('aria-label', 'Trigger');
    for (const choice of choices) {
      const opt = document.createElement('option');
      opt.value = choice.value;
      opt.textContent = choice.title;
      trigger.appendChild(opt);
    }
    trigger.value = entry.trigger.on;
    const triggerStrip = document.createElement('div');
    triggerStrip.className = 'segmented-buttons build-trigger-strip';
    triggerStrip.dataset.count = String(choices.length);
    const triggerButtons: HTMLButtonElement[] = [];
    const reflectTrigger = () => {
      for (const b of triggerButtons) {
        const on = b.dataset.value === trigger.value;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', String(on));
      }
    };
    for (const choice of choices) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'segment-button';
      b.dataset.value = choice.value;
      b.textContent = choice.label;
      b.title = choice.title;
      b.setAttribute('aria-label', choice.title);
      b.addEventListener('click', () => {
        if (trigger.value === choice.value) return;
        trigger.value = choice.value;
        trigger.dispatchEvent(new Event('change', { bubbles: true }));
      });
      triggerButtons.push(b);
      triggerStrip.appendChild(b);
    }
    trigger.addEventListener('change', () => {
      reflectTrigger();
      this.mutate(entry.id, (e) => {
        e.trigger.on = trigger.value as 'click';
      });
    });
    reflectTrigger();

    // A wait only applies to a build that starts on its own (after or with
    // the one before it): a stepper in quarter seconds beside that choice,
    // rather than a millisecond field on every build.
    const delayWrap = document.createElement('span');
    delayWrap.className = 'build-wait';
    const waitLabel = document.createElement('span');
    waitLabel.className = 'build-wait-label';
    waitLabel.textContent = entry.trigger.delay > 0 ? `then waits ${seconds(entry.trigger.delay)}` : 'no wait';
    const step = (delta: number): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'build-wait-step';
      b.textContent = delta < 0 ? '−' : '+';
      b.title = delta < 0 ? 'Wait a quarter second less' : 'Wait a quarter second more';
      b.setAttribute('aria-label', b.title);
      b.disabled = delta < 0 && entry.trigger.delay <= 0;
      b.addEventListener('click', () => this.mutate(entry.id, (e) => {
        e.trigger.delay = Math.max(0, Math.round((e.trigger.delay + delta) / 250) * 250);
      }));
      return b;
    };
    delayWrap.append(step(-250), waitLabel, step(250));

    const remove = document.createElement('button');
    remove.className = 'icon-button';
    remove.textContent = '×';
    remove.title = 'Remove this step';
    remove.addEventListener('click', () => {
      this.store.commit((deck) => {
        const slide = deck.slides[this.store.get().slideIndex];
        slide.timeline = slide.timeline.filter((e) => e.id !== entry.id);
      });
    });

    // Selecting the card selects what it targets, so you can see what you're editing.
    row.addEventListener('click', (ev) => {
      const target = ev.target as HTMLElement;
      if (target.closest('select, input, button')) return;
      const lines = lineBuildRange(entry);
      if (lines) this.store.setCodeLineRange(entry.action.target, lines.from, lines.to);
      else this.store.select([entry.action.target]);
    });

    // The element heads the card, as the canvas badge points at it; below it
    // each setting is a labelled row: what happens, how long it takes, when
    // it starts and after what wait, then the same in one sentence.
    const head = document.createElement('div');
    head.className = 'build-card-head';
    if (byParagraph || byLines) head.append(name, remove);
    else head.append(numChip, name, remove);
    const field = (label: string, ...controls: HTMLElement[]): HTMLElement => {
      const line = document.createElement('div');
      line.className = 'build-card-body build-field';
      const caption = document.createElement('span');
      caption.className = 'build-action-label';
      caption.textContent = label;
      line.append(caption, ...controls);
      return line;
    };
    const what = field('Effect', action);
    const fields: HTMLElement[] = [what];
    if (byParagraph && targetEl?.type === 'text' && (entry.action.revealSubBullets ||
        countParagraphs(targetEl.html, true) > countParagraphs(targetEl.html))) {
      const option = document.createElement('label');
      option.className = 'field field-check build-sub-bullets';
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = !!entry.action.revealSubBullets;
      check.addEventListener('change', () => {
        const focused = document.activeElement === check;
        this.mutate(entry.id, (e) => {
          if (check.checked) e.action.revealSubBullets = true;
          else delete e.action.revealSubBullets;
        });
        if (focused) this.host.querySelector<HTMLInputElement>('.build-sub-bullets input')?.focus({ preventScroll: true });
      });
      const label = document.createElement('span');
      label.textContent = 'Reveal sub-bullets individually';
      option.append(check, label);
      what.appendChild(option);
    }
    if (effect) fields.push(field('Duration', durationWrap));
    if (effect === 'pop') fields.push(field('Starts at', popFrom), field('Overshoot', popPeak));
    fields.push(field('Starts', trigger, triggerStrip));
    if (entry.trigger.on !== 'click' || entry.trigger.delay > 0) fields.push(field('', delayWrap));
    const choice = TRIGGER_CHOICES.find((c) => c.value === entry.trigger.on);
    const sentence = document.createElement('p');
    sentence.className = 'insp-hint build-timing-sentence';
    const wait = entry.trigger.delay > 0 ? `, then waits ${seconds(entry.trigger.delay)}` : '';
    const takes = effect ? ` It takes ${seconds(effectDuration(entry, effect))}.` : ' It happens at once.';
    sentence.textContent = `${choice?.sentence ?? 'Starts'}${wait}.${takes}`;
    const equation = equationBuildControls(entry, slide, numbers, (fn) => this.mutate(entry.id, fn));
    what.append(...equation.fields);
    const code = lineBuildControls(
      entry, slide, numbers, this.store.codeLineSelection(), (fn) => this.mutate(entry.id, fn),
    );
    fields.splice(1, 0, ...code.fields.map((line) => field(line.label, ...line.controls)));
    row.append(head, ...fields, sentence);
    if (equation.list) row.appendChild(equation.list);
    if (code.list) row.appendChild(code.list);

    // The paragraphs build in document order and cannot be reordered, so they
    // are a read-only sub-list: each row's number matches its canvas badge.
    if (byParagraph && targetEl?.type === 'text') {
      const list = document.createElement('div');
      list.className = 'build-paragraph-list';
      paragraphTexts(targetEl.html, entry.action.revealSubBullets).forEach((text, i) => {
        const para = document.createElement('div');
        para.className = 'build-paragraph-row';
        const chip = document.createElement('span');
        chip.className = 'build-num';
        chip.textContent = String(numbers[i] ?? '');
        chip.title = 'Matches the numbered badge on the slide';
        const label = document.createElement('span');
        label.className = 'build-paragraph-text';
        label.textContent = text || '(empty)';
        label.title = text;
        para.append(chip, label);
        list.appendChild(para);
      });
      row.appendChild(list);
    }
    return row;
  }

  /** One stored entry that reveals the text a paragraph per click. */
  private addParagraphAnimation(target: string): void {
    const id = makeId('t');
    this.selectedEntryId = id;
    this.store.commit((deck) => {
      deck.slides[this.store.get().slideIndex].timeline.push({
        id,
        trigger: { on: 'click', ref: null, delay: 0 },
        action: { type: 'appear', target, value: 'byParagraph' },
      });
    }, { label: 'Add animation by paragraph' });
  }

  private mutate(entryId: string, fn: (entry: TimelineEntry) => void): void {
    this.store.commit((deck) => {
      const slide = deck.slides[this.store.get().slideIndex];
      const entry = slide.timeline.find((e) => e.id === entryId);
      if (entry) fn(entry);
    });
  }

  /**
   * Add one `appear`-on-click entry per selected element. The first takes the
   * click; the rest chain with `afterPrev` at zero delay so a multi-selection
   * reveals as a single group rather than needing one click each.
   */
  private addAnimationForSelection(): void {
    const ids = [...this.store.get().selection];
    if (ids.length === 0) return;
    this.store.commit((deck) => {
      const slide = deck.slides[this.store.get().slideIndex];
      ids.forEach((target, i) => {
        slide.timeline.push({
          id: makeId('t'),
          trigger: {
            on: i === 0 ? 'click' : 'afterPrev',
            ref: null,
            delay: 0,
          },
          action: { type: 'appear', target, value: null },
        });
      });
    }, { label: 'Add animation' });
  }
}

export type BuildDropMode = 'before' | 'after' | 'fuse';

/** How close to a scrolled list's edge (px) a dragged build starts scrolling it. */
const DRAG_SCROLL_EDGE = 36;
/** The fastest a dragged build scrolls a list, in px per frame. */
const DRAG_SCROLL_MAX_SPEED = 16;

/**
 * Scrolls `el` one frame's worth if a pointer at (x, y) is over it and near
 * its top or bottom edge (or just past it), and says whether it moved.
 */
export function edgeScroll(el: HTMLElement, x: number, y: number): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const bounds = el.getBoundingClientRect();
  if (x < bounds.left || x > bounds.right) return false;
  const edge = Math.min(DRAG_SCROLL_EDGE, bounds.height / 4);
  if (edge <= 0) return false;
  let depth = 0;
  if (y < bounds.top + edge && y > bounds.top - edge) depth = (y - (bounds.top + edge)) / edge;
  else if (y > bounds.bottom - edge && y < bounds.bottom + edge) depth = (y - (bounds.bottom - edge)) / edge;
  if (depth === 0) return false;
  const speed = Math.sign(depth) * Math.ceil(Math.min(Math.abs(depth), 1) * DRAG_SCROLL_MAX_SPEED);
  const before = el.scrollTop;
  el.scrollTop = before + speed;
  return el.scrollTop !== before;
}

function selectionKey(ids: Iterable<string>): string {
  return [...ids].sort().join('\n');
}

/** Reorder one build entry; fuse means reveal alongside the target click. */
export function reorderBuildEntry(
  timeline: TimelineEntry[],
  draggedId: string,
  targetId: string,
  mode: BuildDropMode,
): void {
  const draggedIndex = timeline.findIndex((entry) => entry.id === draggedId);
  if (draggedIndex < 0 || draggedId === targetId) return;
  const [dragged] = timeline.splice(draggedIndex, 1);
  const targetIndex = timeline.findIndex((entry) => entry.id === targetId);
  if (targetIndex < 0) {
    timeline.push(dragged);
    return;
  }
  if (mode === 'fuse') {
    dragged.trigger.on = 'withPrev';
    dragged.trigger.delay = 0;
    timeline.splice(targetIndex + 1, 0, dragged);
  } else {
    dragged.trigger.on = 'click';
    timeline.splice(targetIndex + (mode === 'after' ? 1 : 0), 0, dragged);
  }
}

/**
 * Moves the builds of one click (`draggedIds`, a run of the timeline) as a
 * block: above or below the click `targetIds`, or into it to run with it.
 * Landing above what builds as the slide appears makes the moved click build
 * on entry in its place, and the old one becomes the first click; anywhere
 * else the moved builds start on a click of their own.
 */
export function moveBuildGroup(
  timeline: TimelineEntry[],
  draggedIds: string[],
  targetIds: string[],
  mode: BuildDropMode,
): void {
  const draggedSet = new Set(draggedIds);
  if (targetIds.length === 0 || targetIds.some((id) => draggedSet.has(id))) return;
  const dragged = timeline.filter((entry) => draggedSet.has(entry.id));
  if (dragged.length === 0) return;
  const rest = timeline.filter((entry) => !draggedSet.has(entry.id));
  const first = rest.findIndex((entry) => entry.id === targetIds[0]);
  const last = rest.findIndex((entry) => entry.id === targetIds.at(-1));
  if (first < 0 || last < 0) return;
  const lead = dragged[0];
  if (mode === 'fuse') {
    lead.trigger.on = 'withPrev';
    lead.trigger.delay = 0;
    rest.splice(last + 1, 0, ...dragged);
  } else if (mode === 'before' && first === 0 && rest[0].trigger.on !== 'click') {
    lead.trigger = { ...rest[0].trigger };
    rest[0].trigger = { ...rest[0].trigger, on: 'click', delay: 0 };
    rest.splice(0, 0, ...dragged);
  } else {
    if (lead.trigger.on !== 'click') lead.trigger = { ...lead.trigger, on: 'click', delay: 0 };
    rest.splice(mode === 'before' ? first : last + 1, 0, ...dragged);
  }
  timeline.splice(0, timeline.length, ...rest);
}
