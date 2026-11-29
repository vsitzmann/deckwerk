import type { SlideElement } from '@shared/deck.js';
import { htmlToText, slideTitle } from '@shared/deckDigest.js';
import { BASE_VARIANT, slidesForVariant, variantOptions } from '@shared/deckVariants.js';
import { compareVariantSlides, variantComparisonLabel, type VariantComparisonRow } from '@shared/variantComparison.js';
import { releasePreviewVideos } from '../player/previewPoster.js';
import { previewSurface } from './slideRail.js';
import type { EditorStore } from './store.js';

function makeButton(label: string, click: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', click);
  return button;
}

function option(value: string, label: string): HTMLOptionElement {
  return new Option(label, value);
}

function objectLabel(element: SlideElement, index: number): string {
  const content = element.type === 'text' ? htmlToText(element.html)
    : 'src' in element ? element.src.split('/').at(-1) ?? '' : '';
  return `${index + 1}. ${element.type}${content ? ` · ${content.slice(0, 55)}` : ''}`;
}

export function openVariantComparison(store: EditorStore, returnFocus: HTMLButtonElement): void {
  const initial = variantOptions(store.document);
  if (initial.length < 2) return;
  const dir = store.get().dir;
  let documentSnapshot = store.document;
  let rows: VariantComparisonRow[] = [];
  let cursor = 0;

  const dialog = document.createElement('dialog');
  dialog.className = 'workflow-dialog variant-compare-dialog';
  dialog.setAttribute('aria-labelledby', 'variant-compare-title');
  const title = document.createElement('h2');
  title.id = 'variant-compare-title';
  title.textContent = 'Compare variants';

  const header = document.createElement('header');
  header.append(title, makeButton('Close', () => dialog.close()));
  const pair = document.createElement('select');
  pair.setAttribute('aria-label', 'Slide pair');
  pair.addEventListener('change', () => {
    cursor = Number(pair.value);
    renderPair();
  });
  const move = (delta: number): void => {
    const next = Math.min(Math.max(cursor + delta, 0), rows.length - 1);
    if (next < 0 || next === cursor) return;
    cursor = next;
    renderPair();
  };
  const prev = makeButton('Previous', () => move(-1));
  const next = makeButton('Next', () => move(1));
  const navigator = document.createElement('div');
  navigator.className = 'variant-compare-nav';
  navigator.append(prev, pair, next);

  const columns = document.createElement('div');
  columns.className = 'variant-compare-columns';
  const result = document.createElement('p');
  result.className = 'variant-compare-result';
  result.setAttribute('role', 'status');
  const resize = new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) {
      const inner = target.querySelector<HTMLElement>('.rail-thumb-inner');
      if (inner) inner.style.transform = `scale(${contentRect.width / store.document.canvas.w})`;
    }
  });

  const createSide = (side: 'left' | 'right') => {
    const panel = document.createElement('section');
    panel.className = 'variant-compare-side';
    const chooser = document.createElement('select');
    chooser.setAttribute('aria-label', `${side === 'left' ? 'Left' : 'Right'} variant`);
    chooser.addEventListener('change', () => refresh());
    const caption = document.createElement('div');
    caption.className = 'variant-compare-caption';
    const stage = document.createElement('div');
    stage.className = 'variant-compare-stage';
    resize.observe(stage);
    const objects = document.createElement('select');
    objects.setAttribute('aria-label', `Object on the ${side}`);
    const other = side === 'left' ? 'right' : 'left';
    const copy = makeButton(side === 'left' ? 'Copy to right →' : '← Copy to left', () => {
      const row = rows[cursor];
      const source = row?.[side]?.slide;
      const target = row?.[other]?.slide;
      if (source && target && store.copyVariantObject(source.id, objects.value, target.id, chooser.value)) {
        result.textContent = `Object copied to the ${other} slide.`;
      }
    });
    const edit = makeButton('Edit slide', () => {
      const position = rows[cursor]?.[side];
      if (!position) return;
      dialog.close();
      store.switchVariant(chooser.value);
      store.selectSlide(position.index);
    });
    const actions = document.createElement('div');
    actions.className = 'variant-compare-actions';
    actions.append(objects, copy, edit);
    objects.addEventListener('change', () => updateCopyButton());
    const updateCopyButton = (): void => {
      const row = rows[cursor];
      copy.disabled = Boolean(store.editLocked || !row?.[side] || !row[other]
        || row[side].slide.id === row[other].slide.id || !objects.value);
    };
    panel.append(chooser, caption, stage, actions);
    columns.append(panel);
    return { chooser, caption, stage, objects, edit, updateCopyButton };
  };
  const sides = { left: createSide('left'), right: createSide('right') };
  const active = store.activeVariantId;
  const rightId = active !== BASE_VARIANT ? BASE_VARIANT : initial.find(({ id }) => id !== active)!.id;

  function renderPair(): void {
    const row = rows[cursor];
    prev.disabled = cursor <= 0;
    next.disabled = cursor >= rows.length - 1;
    pair.value = row ? String(cursor) : '';
    result.textContent = row ? variantComparisonLabel(row) : 'There are no slides in these variants.';
    const { canvas } = store.document;
    for (const side of ['left', 'right'] as const) {
      const view = sides[side];
      const position = row?.[side];
      const selectedObject = view.objects.value;
      view.stage.style.aspectRatio = `${canvas.w} / ${canvas.h}`;
      releasePreviewVideos(view.stage);
      view.stage.replaceChildren();
      view.edit.disabled = !position;
      view.objects.replaceChildren(option('', 'Choose an object'));
      view.objects.disabled = !position?.slide.elements.length;
      if (position) {
        const { slide, index } = position;
        const label = slide.name || slideTitle(slide);
        view.caption.textContent = label ? `${index + 1}. ${label}` : `Slide ${index + 1}`;
        const preview = previewSurface(slide, canvas);
        preview.style.transform = `scale(${view.stage.clientWidth / canvas.w})`;
        view.stage.append(preview);
        view.objects.append(...slide.elements.map((element, i) => option(element.id, objectLabel(element, i))));
        if (slide.elements.some((element) => element.id === selectedObject)) view.objects.value = selectedObject;
      } else {
        view.caption.textContent = 'No matching slide';
      }
      view.updateCopyButton();
    }
  }

  function refresh(anchor = rows[cursor]?.left?.slide.id ?? rows[cursor]?.right?.slide.id ?? store.slide?.id): void {
    const variants = variantOptions(store.document);
    if (variants.length < 2) {
      dialog.close();
      return;
    }
    const left = sides.left.chooser.value || active;
    const right = sides.right.chooser.value || rightId;
    const leftChoice = variants.find(({ id }) => id === left) ?? variants[0];
    const rightChoice = variants.find(({ id }) => id === right && id !== leftChoice.id)
      ?? variants.find(({ id }) => id !== leftChoice.id)!;
    for (const [view, selected, opposite] of [
      [sides.left, leftChoice, rightChoice], [sides.right, rightChoice, leftChoice],
    ] as const) {
      view.chooser.replaceChildren(...variants.map(({ id, name }) => {
        const choice = option(id, name);
        choice.disabled = id === opposite.id;
        return choice;
      }));
      view.chooser.value = selected.id;
    }
    rows = compareVariantSlides(slidesForVariant(store.document, leftChoice.id), slidesForVariant(store.document, rightChoice.id));
    pair.replaceChildren(...rows.map((row, index) => {
      const slide = row.left?.slide ?? row.right!.slide;
      const leftNumber = row.left ? row.left.index + 1 : '–';
      const rightNumber = row.right ? row.right.index + 1 : '–';
      const name = slide.name || slideTitle(slide);
      return option(String(index), `${leftNumber} / ${rightNumber} · ${variantComparisonLabel(row)}${name ? ` · ${name}` : ''}`);
    }));
    pair.disabled = rows.length === 0;
    const index = rows.findIndex((row) => row.left?.slide.id === anchor || row.right?.slide.id === anchor);
    cursor = index === -1 ? Math.max(0, Math.min(cursor, rows.length - 1)) : index;
    renderPair();
  }

  dialog.append(header, navigator, columns, result);
  document.body.append(dialog);
  dialog.showModal();
  refresh();
  pair.focus();
  const unsubscribe = store.subscribe((state) => {
    if (state.dir !== dir) dialog.close();
    else if (documentSnapshot !== store.document) {
      documentSnapshot = store.document;
      refresh();
    } else {
      sides.left.updateCopyButton();
      sides.right.updateCopyButton();
    }
  });
  dialog.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.target instanceof HTMLSelectElement || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowLeft') move(-1);
    else if (event.key === 'ArrowRight') move(1);
    else return;
    event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    unsubscribe();
    resize.disconnect();
    for (const side of Object.values(sides)) releasePreviewVideos(side.stage);
    dialog.remove();
    returnFocus.focus();
  }, { once: true });
}
