import type { Deck, Slide } from '@shared/deck.js';
import { slideTitle } from '@shared/deckDigest.js';
import { slidesForVariant, variantOptions } from '@shared/deckVariants.js';
import { compareVariantSlides, variantComparisonLabel, type VariantComparisonRow } from '@shared/variantComparison.js';
import { releasePreviewVideos } from '../player/previewPoster.js';
import type { EditorStore } from './store.js';

type Side = 'left' | 'right';
const sides = ['left', 'right'] as const;

interface Cell {
  button: HTMLButtonElement;
  stage: HTMLElement;
  number: HTMLElement;
  position?: VariantComparisonRow[Side];
  variantId: string;
  canvas: Deck['canvas'];
}

interface Pair {
  node: HTMLElement;
  left: Cell;
  right: Cell;
  status: HTMLElement;
}

export class VariantCompareRail {
  private readonly header = document.createElement('div');
  private readonly list = document.createElement('div');
  private readonly picks = { left: document.createElement('select'), right: document.createElement('select') };
  private readonly cells = new Map<Element, Cell>();
  private readonly pairs = new Map<string, Pair>();
  private readonly visibility: IntersectionObserver;
  private readonly resize: ResizeObserver;
  private readonly dir: string | null;
  private rendered: Deck | null = null;
  private ordered: Pair[] = [];
  private marked: Cell | null = null;
  private leftId: string;
  private rightId: string;

  constructor(
    private readonly host: HTMLElement,
    private readonly store: EditorStore,
    private readonly preview: (slide: Slide, canvas: Deck['canvas']) => HTMLElement,
    private readonly activate: (variantId: string, index: number, event?: MouseEvent) => void,
    close: () => void,
  ) {
    this.dir = store.get().dir;
    this.leftId = store.activeVariantId;
    this.rightId = variantOptions(store.document).find(({ id }) => id !== this.leftId)!.id;
    this.header.className = 'rail-comparison-header';
    const done = document.createElement('button');
    done.type = 'button';
    done.textContent = 'Close comparison';
    done.addEventListener('click', close);
    for (const side of sides) {
      const select = this.picks[side];
      select.className = 'panel-action-select';
      select.setAttribute('aria-label', `${side === 'left' ? 'Left' : 'Right'} rail variant`);
      select.addEventListener('change', () => {
        if (side === 'left') this.leftId = select.value;
        else this.rightId = select.value;
        this.rendered = null;
        this.update();
      });
    }
    this.header.append(done, this.picks.left, this.picks.right);
    this.list.className = 'rail-comparison-list';
    this.visibility = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const cell = this.cells.get(entry.target);
        if (!cell) continue;
        if (entry.isIntersecting) this.draw(cell);
        else this.unload(cell);
      }
    }, { root: host, rootMargin: '180px 0px' });
    this.resize = new ResizeObserver((entries) => {
      for (const { target } of entries) {
        const cell = this.cells.get(target);
        if (cell) this.scale(cell);
      }
    });
    host.replaceChildren(this.header, this.list);
    this.update();
  }

  update(): boolean {
    const deck = this.store.document;
    const variants = variantOptions(deck);
    if (this.store.get().dir !== this.dir || variants.length < 2) return false;
    if (this.rendered !== deck) {
      const previousLeft = this.leftId;
      const previousRight = this.rightId;
      this.leftId = variants.some(({ id }) => id === previousLeft) ? previousLeft : variants[0].id;
      this.rightId = variants.some(({ id }) => id === previousRight && id !== this.leftId)
        ? previousRight : variants.find(({ id }) => id !== this.leftId)!.id;
      for (const side of sides) {
        const select = this.picks[side];
        const selectedId = side === 'left' ? this.leftId : this.rightId;
        const oppositeId = side === 'left' ? this.rightId : this.leftId;
        select.replaceChildren(...variants.map(({ id, name }) => {
          const option = new Option(name, id);
          option.disabled = id === oppositeId;
          return option;
        }));
        select.value = selectedId;
      }

      const rows = compareVariantSlides(slidesForVariant(deck, this.leftId), slidesForVariant(deck, this.rightId));
      const keys = new Set<string>();
      this.ordered = rows.map((row) => {
        const key = JSON.stringify([row.left?.slide.id, row.right?.slide.id]);
        keys.add(key);
        const pair = this.pairs.get(key) ?? this.makePair();
        this.pairs.set(key, pair);
        this.updateCell(pair.left, row.left, this.leftId, deck.canvas);
        this.updateCell(pair.right, row.right, this.rightId, deck.canvas);
        pair.status.textContent = variantComparisonLabel(row);
        return pair;
      });
      for (const [key, pair] of this.pairs) {
        if (keys.has(key)) continue;
        this.removeCell(pair.left);
        this.removeCell(pair.right);
        pair.node.remove();
        this.pairs.delete(key);
      }
      // Move only rows whose position changed so editing a slide does not
      // remount all of the rail's media or interrupt an ongoing click.
      this.ordered.forEach(({ node }, index) => {
        const current = this.list.children[index];
        if (current !== node) this.list.insertBefore(node, current ?? null);
      });
      this.rendered = deck;
    }
    const activeId = this.store.activeVariantId;
    const slideId = this.store.slide?.id;
    const activePair = this.ordered
      .find((pair) => sides.some((side) => pair[side].variantId === activeId && pair[side].position?.slide.id === slideId));
    const marked = activePair ? (activePair.left.variantId === activeId ? activePair.left : activePair.right) : null;
    if (marked !== this.marked) {
      this.marked?.button.removeAttribute('aria-current');
      marked?.button.setAttribute('aria-current', 'true');
      marked?.button.scrollIntoView({ block: 'nearest' });
      this.marked = marked;
    }
    return true;
  }

  navigate(delta: number): void {
    const current = this.ordered.findIndex((pair) => pair.left === this.marked || pair.right === this.marked);
    const candidate = this.ordered[current === -1 ? 0 : current + delta];
    if (!candidate) return;
    const preferred = candidate.left.variantId === this.store.activeVariantId ? candidate.left : candidate.right;
    const cell = preferred.position ? preferred : candidate.left.position ? candidate.left : candidate.right;
    if (cell.position) this.activate(cell.variantId, cell.position.index);
  }

  destroy(): void {
    this.visibility.disconnect();
    this.resize.disconnect();
    for (const cell of this.cells.values()) this.unload(cell);
    this.host.replaceChildren();
  }

  private makePair(): Pair {
    const node = document.createElement('div');
    node.className = 'rail-comparison-pair';
    const left = this.makeCell();
    const right = this.makeCell();
    const status = document.createElement('span');
    status.className = 'rail-comparison-status';
    node.append(left.button, right.button, status);
    return { node, left, right, status };
  }

  private makeCell(): Cell {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'rail-comparison-cell';
    const stage = document.createElement('span');
    stage.className = 'rail-thumb';
    const number = document.createElement('span');
    button.append(stage, number);
    const cell: Cell = { button, stage, number, variantId: '', canvas: this.store.document.canvas };
    button.addEventListener('click', () => {
      if (cell.position) this.activate(cell.variantId, cell.position.index);
    });
    button.addEventListener('contextmenu', (event) => {
      if (cell.position) this.activate(cell.variantId, cell.position.index, event);
    });
    this.cells.set(stage, cell);
    this.visibility.observe(stage);
    this.resize.observe(stage);
    return cell;
  }

  private updateCell(cell: Cell, position: Cell['position'], variantId: string, canvas: Deck['canvas']): void {
    const changed = cell.position?.slide !== position?.slide || cell.canvas !== canvas;
    if (!changed && cell.position?.index === position?.index && cell.variantId === variantId) return;
    cell.position = position;
    cell.canvas = canvas;
    cell.variantId = variantId;
    cell.button.disabled = !position;
    cell.button.classList.toggle('skipped', Boolean(position?.slide.skipped));
    cell.number.textContent = position ? String(position.index + 1) : '—';
    const title = position ? slideTitle(position.slide) : '';
    cell.button.title = position
      ? `Slide ${position.index + 1}${position.slide.skipped ? ' · Hidden' : ''}${title ? ` · ${title}` : ''}`
      : 'No matching slide';
    cell.button.setAttribute('aria-label', cell.button.title);
    cell.stage.style.aspectRatio = `${canvas.w} / ${canvas.h}`;
    if (changed && cell.stage.firstElementChild) {
      this.unload(cell);
      this.draw(cell);
    }
  }

  private draw(cell: Cell): void {
    if (!cell.position || cell.stage.firstElementChild) return;
    cell.stage.append(this.preview(cell.position.slide, cell.canvas));
    this.scale(cell);
  }

  private scale(cell: Cell): void {
    const inner = cell.stage.firstElementChild as HTMLElement | null;
    if (inner) inner.style.transform = `scale(${cell.stage.clientWidth / cell.canvas.w})`;
  }

  private unload(cell: Cell): void {
    releasePreviewVideos(cell.stage);
    cell.stage.replaceChildren();
  }

  private removeCell(cell: Cell): void {
    this.visibility.unobserve(cell.stage);
    this.resize.unobserve(cell.stage);
    this.cells.delete(cell.stage);
    this.unload(cell);
  }
}
