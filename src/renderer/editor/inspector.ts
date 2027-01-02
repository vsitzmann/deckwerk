import { codeTypeSection } from './codeInspector.js';
import {
  MAX_VIDEO_SPEED, MIN_VIDEO_SPEED, STROKE_DASHES, STROKE_STYLES, videoSpeed, type Deck, type MediaEffect, type ShapeEl, type Slide, type SlideElement, type StrokeDash,
  type StrokeStyle,
} from '@shared/deck.js';
import type { AudioDisplay } from '@shared/deck.js';
import { isPendingSrc } from '@shared/media.js';
import { AUDIO_BOX } from '@shared/audio.js';
import { braceDepthOf } from '@shared/brace.js';
import { flipElement, normalizeDegrees, type FlipAxis } from '@shared/flip.js';
import { drawnAtPixelScale, redrawPathAtSize } from '@shared/pathNodes.js';
import {
  STROKE_DASH_GLYPHS, STROKE_DASH_LABELS, STROKE_STYLE_GLYPHS, STROKE_STYLE_LABELS, strokeStyleOf,
} from '@shared/strokeStyles.js';
import {
  LINE_END_STYLES, capOf, endStyleOf, isClosedOutline, isLineFamily, openEnds, setEndStyle,
  type LineEnd, type LineEndStyle,
} from '@shared/lineFamily.js';
import {
  paragraphsToList,
  paragraphsToOrderedList,
  changeListType,
  hasList,
  listMarkerColorState,
  listToParagraphs,
  setListMarkerColor,
  type ListMarkerColorState,
} from '@shared/paragraphs.js';
import type {
  SelectionBlockValue,
  TableBorderPreset,
  TableBorderSettings,
  TableSelection,
} from './canvas.js';
import { type AlignMode, alignElements } from './align.js';
import { sameDeckDrawing, type EditorStore } from './store.js';
import { LAYOUT_LABELS, applySlideLayout, type SlideLayout } from './slideLayouts.js';
import { effectiveLayoutMasters, elementFollowsLayout, layoutGeometryFor, realignElementToLayout } from '@shared/layoutMasters.js';
import { MorphPanel } from './morphPanel.js';
import { fontFamilyField, primaryFamily } from './fontPicker.js';
import {
  deckTheme,
  deckThemes,
  followThemeOnText,
  hasOwnTextType,
  newObjectColors,
  textOverrides,
  themeById,
  type ThemeTextRole,
} from '@shared/themes.js';
import { ARRANGE_LABELS, arrangeSelection } from './arrange.js';
import { COLOR_LIVE_END, COLOR_LIVE_START, colorField, colorForInput } from './colorPicker.js';
import { restoreMediaAspect, setCircularMask } from '@shared/mediaMask.js';
import {
  DEFAULT_WIPE,
  syncLengthOf,
  wipeLayers,
  wipeOfPair,
  type CompareMedia,
  type SyncLength,
} from '@shared/compare.js';
import {
  SYNC_LENGTH_CHOICES,
  arrangeWipe,
  clearWipe,
  setSyncLength,
  setWipe,
} from './compareEdits.js';
import {
  hasTextBox,
  setTextBoxBorder,
  setTextBoxFill,
  setTextBoxRadius,
  textBoxPaint,
} from '@shared/shapeText.js';
import {
  DEFAULT_SHAPE_SHADOW,
  DEFAULT_TEXT_SHADOW,
  boxShadow,
  setBoxShadow,
  setShapeShadow,
  setTextShadow,
  shadowOffset,
  shadowPolar,
  shapeShadow,
  textShadow,
  curvedShadow,
  setCurvedShadow,
  DEFAULT_CURVED_SHADOW,
  type ShapeShadow,
} from '@shared/shapeShadow.js';
import { mediaNaturalSize } from './mediaNatural.js';
import { openLocalPdf } from '../player/pdfPages.js';
import { openPdfForPicker, showPdfPagePicker } from './pdfPagePicker.js';
import type { OperationHandle } from './operationProgress.js';
import { LINE_SPACING_MAX, LINE_SPACING_MIN, lineSpacingValue } from '@shared/lineHeight.js';
import { angleDial, setDialAngle } from './angleDial.js';
import {
  cssMediaBorder,
  cssMediaRadius,
  cssNoWrap,
  cssVisualEffects,
  isMediaBorderPaint,
} from '@shared/nativeCss.js';
import {
  setWholeTextAlignment,
  setWholeTextColor,
  setWholeTextFormat,
  setWholeTextLineHeight,
  setWholeTextParagraphSpacing,
  setWholeTextStyle,
  wholeTextFormatState,
  applyTextRole,
  isBaselineFormat,
  recordTextOverride,
  type InlineTextFormat,
} from './textFormatting.js';

interface TextPaintInfo {
  value: string | null;
  inheritedValue: string | null;
  source?: { kind: 'theme' | 'css'; preview?: string | null; label?: string };
  clear: { kind: 'theme' | 'css'; label: string };
}

type ListStyle = 'None' | 'Bulleted' | 'Numbered';

function listStyleOfHtml(html: string): ListStyle {
  if (hasList(html, true)) return 'Numbered';
  if (hasList(html, false)) return 'Bulleted';
  return 'None';
}

function applyListStyleToHtml(html: string, style: ListStyle): string {
  if (style === 'None') return listToParagraphs(html);
  if (style === 'Numbered') {
    return hasList(html, false) ? changeListType(html, true) : paragraphsToOrderedList(html);
  }
  return hasList(html, true) ? changeListType(html, false) : paragraphsToList(html);
}

/** Display labels for the video behaviour flags. */
const VIDEO_FLAG_LABELS = {
  autoplay: 'Autoplay',
  loop: 'Loop',
  muted: 'Mute',
  controls: 'Controls',
} as const;

/** An audio clip's flags, as the inspector names them. */
const AUDIO_FLAG_LABELS = {
  controls: 'Show controls while presenting',
  autoplay: 'Play when the slide appears',
  loop: 'Loop',
} as const;

/** What fits in one stop of the playback toggle strip. */
const VIDEO_FLAG_SHORT = {
  autoplay: 'auto',
  loop: 'loop',
  muted: 'mute',
  controls: 'ctrl',
} as const;

/**
 * The properties panel.
 *
 * It covers geometry and per-type behaviour — the things that are awkward or
 * impossible to express by dragging (exact coordinates, autoplay, loop, fit).
 * Typography and colour are exposed through dedicated controls below; broader
 * deck styling belongs in the theme editor.
 */
export class Inspector {
  private host: HTMLElement;
  private store: EditorStore;
  /** Clip lengths, probed on demand so the trim sliders can be scaled. */
  private durations = new Map<string, number>();

  onTrimRequest?: (el: Extract<SlideElement, { type: 'video' }>) => void;
  /** Open the desktop-only raster paint window for an image. */
  onRasterRequest?: (el: Extract<SlideElement, { type: 'image' }>) => void;
  /** The shell's delayed status-bar activity, for "Change page…" on a large
   *  PDF. Absent in bare harnesses. */
  beginOperation?: (message: string) => OperationHandle;
  /** Play/pause the video on the editing canvas; returns the new playing state. */
  onTogglePlay?: (elementId: string) => boolean;
  /** Run or stop a web element's page on the canvas; returns whether it is live now. */
  onToggleWebLive?: (elementId: string) => boolean;
  /** Whether a web element's page is running on the canvas right now. */
  isWebLive?: (elementId: string) => boolean;
  /** Start editing a text element in place on the canvas. */
  onEditText?: (elementId: string) => void;
  /** Whether the canvas currently owns a live text selection. */
  editingText?: () => boolean;
  /**
   * Whether the typography controls address something narrower than the whole
   * box — an expanded character selection or a selected table cell. The box's
   * authored declarations are then only the backdrop those characters inherit
   * from, so the fields must read the selection rather than the box.
   */
  textStyleTargetsSelection?: () => boolean;
  /** Apply weight to only the selected characters in the live text edit. */
  onApplyTextSelectionWeight?: (weight: number) => boolean;
  onToggleTextSelectionFormat?: (format: InlineTextFormat) => boolean;
  textSelectionFormatState?: (format: InlineTextFormat) => boolean;
  /** Apply a family to only the selected characters in the live text edit. */
  onApplyTextSelectionFontFamily?: (value: string) => boolean;
  onApplyTextSelectionFontSize?: (value: number) => boolean;
  /**
   * This inspector edits layout masters. A master carries no type scale (see
   * layoutMasters.ts), so its size field is shown for what a placeholder
   * inherits and cannot be typed into: the deck's sizes live in the theme.
   */
  editsLayoutMasters = false;
  /** Apply spacing after only the paragraphs covered by the live text selection. */
  onApplyTextSelectionParagraphSpacing?: (value: number | null) => boolean;
  /** Authored spacing shared by the paragraphs in the live text selection. */
  textSelectionParagraphSpacing?: () => SelectionBlockValue | null;
  /** Set line spacing on only the paragraphs covered by the live text selection. */
  onApplyTextSelectionLineHeight?: (value: number | null) => boolean;
  /** Line spacing shared by the paragraphs in the live text selection. */
  textSelectionLineHeight?: () => SelectionBlockValue | null;
  onApplyTextSelectionColor?: (value: string | null) => boolean;
  onApplyTextSelectionAlignment?: (value: 'left' | 'center' | 'right' | 'justify') => boolean;
  /** Convert only the paragraphs covered by the live text selection. */
  onApplyTextSelectionListStyle?: (style: ListStyle) => boolean;
  textSelectionListStyle?: () => ListStyle | null;
  /** Marker paint for the list items touched by the live text selection. */
  textSelectionMarkerColor?: () => ListMarkerColorState | null;
  onApplyTextSelectionMarkerColor?: (value: string | null) => boolean;
  /** Indent or outdent the paragraphs and list items the live selection touches. */
  onShiftTextIndent?: (direction: 'in' | 'out') => boolean;
  tableSelection?: () => TableSelection | null;
  tableBorderSettings?: () => TableBorderSettings;
  onSetTableBorderColor?: (color: string) => void;
  onSetTableBorderWidth?: (width: number) => void;
  onApplyTableBorderPreset?: (preset: TableBorderPreset) => void;
  onSetTableBorderDrawing?: (active: boolean) => void;
  onApplyTableCellColor?: (property: 'backgroundColor' | 'color', value: string | null) => void;
  onApplyTableCellTextStyle?: (
    property: 'fontFamily' | 'fontSize' | 'fontWeight' | 'fontStyle'
      | 'textDecorationLine' | 'textAlign' | 'verticalAlign',
    value: string | null,
  ) => boolean;
  textComputedTypography?: (elementId: string) => {
    fontFamily: string | null;
    fontSize: number | null;
    fontWeight: number | null;
    fontFamilyExplicit: boolean;
    fontSizeExplicit: boolean;
    fontWeightExplicit: boolean;
    fittedFontSize: number | null;
    paragraphSpacing: number | null;
    lineHeight: number | null;
  };
  onInsertTableColumn?: (after: boolean) => void;
  onDeleteTableColumn?: () => void;
  onInsertTableRow?: (after: boolean) => void;
  onDeleteTableRow?: () => void;
  /** Toggle crop-editing mode on the canvas for an image or video. */
  onToggleMask?: (elementId: string) => void;
  /** Which element is currently in mask mode, so the button can reflect it. */
  maskingElement?: () => string | null;
  /** Start or stop editing a path's points on the canvas. */
  onTogglePathEdit?: (elementId: string) => void;
  /** Which path's points are being edited, so the button can reflect it. */
  pathEditingElement?: () => string | null;
  /** Show the frame at a given time on the canvas while a trim handle moves. */
  onSeekPreview?: (elementId: string, time: number) => void;
  /** Clip length from the canvas video element, when ffprobe cannot say. */
  videoDuration?: (elementId: string) => number | null;
  /** The X/Y/W/H/angle readouts, refreshed in place during a canvas gesture. */
  private geometryInputs = new Map<'x' | 'y' | 'w' | 'h' | 'rot', HTMLInputElement>();
  /** The rotation dial beside the angle readout, refreshed with it. */
  private rotationDial: HTMLElement | null = null;
  /** What the panel showed last, to skip re-renders that would change nothing. */
  private lastDeck: Deck | null = null;
  private lastSelection = '';
  private lastSlide = -1;
  private lastSlideSelection = '';
  /** Keep the opacity slider mounted while its live drag updates the deck. */
  private continuousEdit = false;
  /** The slide and selection the panel was last built for; see `render`. */
  private lastRenderShown = '';
  /** A field typed into since it last committed, and a rebuild held for it. */
  private typingIn: HTMLInputElement | HTMLTextAreaElement | null = null;
  private renderAfterTyping = false;
  /** A pointer pressed in the panel and not yet released, and a rebuild held for it. */
  private pressing = false;
  private renderAfterPress = false;
  private morphHost = document.createElement('section');
  private morphPanel: MorphPanel;
  /** Enter the dedicated editor for the three fixed layout masters. */
  onEditLayouts?: (layout: SlideLayout) => void;
  /** Show a dry-run slide on the canvas in place of the real one; `null` clears it. */
  onPreviewSlide?: (slide: Slide | null, label: string) => void;


  constructor(host: HTMLElement, store: EditorStore) {
    this.host = host;
    this.host.classList.add('editor-inspector');
    this.store = store;
    // A rebuild between a control's press and its release replaces the
    // control, the release meets another node and the browser fires no
    // click: a collaborator's keystroke landing mid-click (on any slide) ate
    // the click. A rebuild asked for while a pointer is down here waits until
    // just after the click it is part of.
    this.host.addEventListener('pointerdown', () => { this.pressing = true; }, true);
    const released = () => {
      if (!this.pressing) return;
      this.pressing = false;
      if (!this.renderAfterPress) return;
      // After the click this release produces, which is dispatched next.
      setTimeout(() => {
        if (this.renderAfterPress && !this.pressing && !this.host.hidden) this.render();
      }, 0);
    };
    window.addEventListener('pointerup', released, true);
    window.addEventListener('pointercancel', released, true);
    window.addEventListener('blur', released);
    // A click is a press that is over, however it came (a release outside
    // the window, a script's click()): the control's own handler then
    // rebuilds as it always did.
    this.host.addEventListener('click', released, true);
    // A drag in any colour picker of this panel is one edit, applied live.
    this.host.dataset.colorLive = '';
    this.host.addEventListener(COLOR_LIVE_START, (event) => {
      if (this.continuousEdit) return;
      event.preventDefault();
      this.continuousEdit = true;
      this.store.beginTransaction('Change colour');
    });
    this.host.addEventListener(COLOR_LIVE_END, () => {
      if (!this.continuousEdit) return;
      this.store.endTransaction();
      this.continuousEdit = false;
      this.render();
    });
    // A field typed into holds a value nobody has committed. Rebuilding the
    // panel removes it while it has focus; Chromium blurs it on the way out,
    // and the blur commits what it holds: a collaborator's edit landing
    // between the 2 and the 0 of "20" set the font size to 2 (6, clamped),
    // and the 0 typed into the rebuilt field made it 60. A rebuild waits for
    // the field to commit or lose focus. Capture phase, so the field's own
    // commit, which runs next, rebuilds the panel at once as before.
    this.host.addEventListener('input', (event) => {
      const target = event.target;
      if (target instanceof HTMLTextAreaElement
        || (target instanceof HTMLInputElement && TYPED_INPUT_TYPES.has(target.type))) {
        this.typingIn = target;
      }
    });
    this.host.addEventListener('change', (event) => {
      if (event.target === this.typingIn) this.typingIn = null;
    }, true);
    this.host.addEventListener('change', () => this.renderHeldForTyping());
    this.host.addEventListener('focusout', (event) => {
      if (event.target !== this.typingIn) return;
      this.typingIn = null;
      // After focus has landed, so the rebuild hands it back to the control
      // that took it.
      setTimeout(() => this.renderHeldForTyping(), 0);
    });
    this.morphHost.className = 'morph-section';
    this.morphPanel = new MorphPanel(this.morphHost, store, false);
    // Only re-render when the deck, selection or slide actually changed. The
    // store also emits for bookkeeping (autosave's markClean among them), and
    // rebuilding then destroys whatever control the user is holding — the trim
    // slider died ~800ms into every drag this way.
    store.subscribe(() => {
      const { deck, selection, slideIndex, slideSelection } = this.store.get();
      const sel = [...selection].sort().join(',');
      const slideSel = [...slideSelection].sort().join(',');
      // Opacity and a shadow's angle dial preview continuously on the canvas.
      // Those transient deck updates must not replace the control currently
      // under the pointer.
      // A genuine selection change still rebuilds the panel as usual.
      if (
        this.continuousEdit
        && sel === this.lastSelection
        && slideIndex === this.lastSlide
        && slideSel === this.lastSlideSelection
      ) {
        return;
      }
      if (this.continuousEdit) {
        // A selection change can remove the focused slider before its normal
        // pointerup/blur cleanup. Close the drag transaction before rendering
        // the newly selected object's controls.
        this.store.endTransaction();
        this.continuousEdit = false;
      }
      // A drag or resize on the canvas replaces the deck on every pointermove.
      // Rebuilding the whole panel for each of those frames recreated every
      // control, and for a video the trim preview with them — a new <video>
      // that loaded the clip and decoded its in-point frame on every frame of
      // the gesture, so resizing a large or trimmed clip stuttered. Only the
      // geometry readouts change during a gesture; refresh those in place.
      // endTransaction emits once more when the gesture ends, and that emit
      // rebuilds the panel against the finished edit (lastDeck still holds
      // the deck from before the gesture, so it cannot read as unchanged).
      if (
        this.store.isTransactionActive()
        && this.lastDeck !== null
        && sel === this.lastSelection
        && slideIndex === this.lastSlide
        && slideSel === this.lastSlideSelection
      ) {
        this.refreshGeometryReadouts();
        return;
      }
      // Speaker notes are not shown here. Each keystroke in the notes drawer
      // commits a fresh deck, and rebuilding for it re-mounted the layout and
      // Morph previews — every slide picture in the panel flickered per key.
      if (
        this.lastDeck !== null
        && sameDeckDrawing(deck, this.lastDeck)
        && sel === this.lastSelection
        && slideIndex === this.lastSlide
        && slideSel === this.lastSlideSelection
      ) {
        return;
      }
      if (this.host.hidden) return;
      this.render();
    });
    this.render();
  }

  render(): void {
    if (this.typingIn?.isConnected && document.activeElement === this.typingIn) {
      this.renderAfterTyping = true;
      return;
    }
    if (this.pressing) {
      this.renderAfterPress = true;
      return;
    }
    this.renderAfterTyping = false;
    this.renderAfterPress = false;
    // Rebuilding the panel destroys whatever control holds the keyboard. When
    // that control is a form field, Chromium hands focus to the element that
    // owns the document selection — during a text edit, the contenteditable —
    // so the Tab meant for the next panel field indented a list instead.
    // Remember the focused control and give the rebuilt panel's equivalent
    // control the keyboard back.
    const focused = this.captureFocusedControl();
    // A rebuild empties the panel for a moment, which scrolls whatever holds
    // it back to the top: changing a value far down the panel threw the
    // author back to Geometry. While the panel still shows the same objects,
    // put every scrolled ancestor back where it was; a new selection starts
    // at the top as before.
    const { selection, slideIndex } = this.store.get();
    const shown = `${slideIndex}|${[...selection].sort().join(',')}`;
    const scrolled = shown === this.lastRenderShown ? scrolledAncestors(this.host) : [];
    this.lastRenderShown = shown;
    this.renderPanel();
    for (const [node, top] of scrolled) node.scrollTop = top;
    this.restoreFocusedControl(focused);
  }

  /** The rebuild `render` held while a field was being typed into, if any. */
  private renderHeldForTyping(): void {
    if (this.renderAfterTyping && !this.typingIn) this.render();
  }

  /**
   * The stylesheet changed under the panel. Font family, size, weight and
   * paragraph spacing readouts for the selected elements are computed styles,
   * so they go stale the moment theme.css does — but only the element sections
   * read them. With nothing selected the panel shows slide layout and the
   * Morph previews, and rebuilding those re-mounts every preview video: the
   * torn-down surfaces keep fetching until the load gate's watchdog notices,
   * so for a moment twice the budgeted videos are on the wire.
   */
  noteThemeChanged(): void {
    if (this.store.selectedElements().length > 0) this.render();
  }

  private static controlKey(node: Element): string {
    const label = node.closest('label, .field-number, .field')?.querySelector('span')
      ?.textContent
      ?? node.getAttribute('aria-label')
      ?? '';
    return `${node.tagName}|${label}`;
  }

  /** The deck theme's font families (title→base order), primary names only. */
  private deckThemeFamilies(): string[] {
    const deck = this.store.get().deck;
    const fonts = deck.themeStyle?.fonts ?? themeById(deck.themePreset, deckThemes(deck))?.fonts;
    if (!fonts) return [];
    const roles = [fonts.title, fonts.heading, fonts.body, fonts.caption, fonts.base];
    return [...new Set(roles.map((role) => primaryFamily(role.family)).filter(Boolean))];
  }

  private captureFocusedControl(): {
    key: string;
    index: number;
    selection: [number, number] | null;
  } | null {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !this.host.contains(active)) return null;
    if (!active.matches('input, select, textarea')) return null;
    const key = Inspector.controlKey(active);
    const peers = [...this.host.querySelectorAll('input, select, textarea')]
      .filter((node) => Inspector.controlKey(node) === key);
    let selection: [number, number] | null = null;
    try {
      const field = active as HTMLInputElement;
      if (typeof field.selectionStart === 'number' && typeof field.selectionEnd === 'number') {
        selection = [field.selectionStart, field.selectionEnd];
      }
    } catch {
      // Some input types refuse selection access; focus alone is enough there.
    }
    return { key, index: Math.max(0, peers.indexOf(active)), selection };
  }

  private restoreFocusedControl(
    memo: { key: string; index: number; selection: [number, number] | null } | null,
  ): void {
    if (!memo) return;
    const peers = [...this.host.querySelectorAll<HTMLElement>('input, select, textarea')]
      .filter((node) => Inspector.controlKey(node) === memo.key);
    const control = peers[memo.index] ?? peers[0];
    if (!control) return;
    control.focus({ preventScroll: true });
    if (memo.selection) {
      try {
        (control as HTMLInputElement).setSelectionRange(memo.selection[0], memo.selection[1]);
      } catch {
        // Selection restore is a nicety; number inputs refuse it.
      }
    }
  }

  /** Write the selection's current box into the geometry readouts. */
  private refreshGeometryReadouts(): void {
    const selected = this.store.selectedElements();
    if (selected.length === 0) return;
    for (const [key, input] of this.geometryInputs) {
      // A field being typed into keeps what the author is typing.
      if (!input.isConnected || document.activeElement === input) continue;
      const value = commonValue(selected.map((element) => element[key]));
      const text = value === null ? '' : String(round(value));
      if (input.value !== text) input.value = text;
      input.placeholder = value === null ? '—' : '';
    }
    if (this.rotationDial?.isConnected) {
      const rot = commonValue(selected.map((element) => element.rot));
      setDialAngle(this.rotationDial, rot === null ? null : rotationToDial(rot));
    }
  }

  private renderPanel(): void {
    const { deck, selection, slideIndex, slideSelection } = this.store.get();
    this.geometryInputs.clear();
    this.rotationDial = null;
    this.lastDeck = deck;
    this.lastSelection = [...selection].sort().join(',');
    this.lastSlide = slideIndex;
    this.lastSlideSelection = [...slideSelection].sort().join(',');
    const selected = this.store.selectedElements();
    this.host.replaceChildren();
    if (selected.length > 0) this.morphPanel.dismiss();
    if (slideSelection.size > 1 && selected.length === 0) {
      this.host.appendChild(sectionTitle('slides'));
      this.host.appendChild(hint(`${slideSelection.size} slides selected`));
      this.host.appendChild(this.slideLayoutSection(this.store.selectedSlides()));
      this.appendMorph();
      return;
    }

    if (selected.length === 0) {
      this.host.appendChild(sectionTitle('slide'));
      const slide = deck.slides[slideIndex];
      if (slide) this.host.appendChild(this.slideLayoutSection([slide]));
      this.appendMorph();
      return;
    }
    if (selected.length > 1) {
      this.host.appendChild(sectionTitle(`${selected.length} elements`));
      this.host.appendChild(this.alignSection());
      this.host.appendChild(this.geometrySection(selected));
      const first = selected[0];
      const sameType = selected.every((element) => element.type === first.type);
      if (selected.every(isLineFamily)) {
        // Lines, arrows, curves and paths are one family, edited alike.
        const lines = selected as ShapeEl[];
        if (lines.every((line) => isClosedOutline(line) || line.fill)) this.host.appendChild(this.fillSection(lines));
        this.host.appendChild(this.strokeSection(lines));
      } else if (
        first.type === 'shape' &&
        selected.every((element) => element.type === 'shape' && element.shape === first.shape)
      ) {
        this.host.appendChild(this.multiShapeSection(
          selected as Array<Extract<SlideElement, { type: 'shape' }>>,
        ));
      }
      if (sameType && first.type === 'shape') {
        // A shadow means the same thing on every kind of shape, so a mixed
        // selection of boxes, lines and arrows can still share one.
        this.host.appendChild(this.shadowSection(
          selected as Array<Extract<SlideElement, { type: 'shape' }>>, 'shape',
        ));
      } else if (sameType && first.type === 'text') {
        this.host.appendChild(this.multiTextSection(
          selected as Array<Extract<SlideElement, { type: 'text' }>>,
        ));
        this.host.appendChild(this.shadowSection(
          selected as Array<Extract<SlideElement, { type: 'text' }>>, 'text',
        ));
      } else if (sameType && (first.type === 'image' || first.type === 'video')) {
        this.host.appendChild(this.multiMediaSection(
          selected as Array<Extract<SlideElement, { type: 'image' | 'video' }>>,
        ));
      }
      return;
    }

    const el = selected[0];
    if (el.type === 'image' || el.type === 'video') {
      const header = document.createElement('div');
      header.className = 'type-heading-row';
      header.append(sectionTitle(el.type), mediaSourceButton(el.src));
      this.host.appendChild(header);
    } else {
      this.host.appendChild(sectionTitle(el.type));
    }
    this.host.appendChild(this.geometrySection(selected));
    const specific = this.typeSection(el);
    if (specific) this.host.appendChild(specific);
  }

  private appendMorph(): void {
    this.morphPanel.render();
    this.host.appendChild(this.morphHost);
  }

  /** Slide-level controls apply uniformly to every slide selected in the rail. */
  private slideLayoutSection(slides: Slide[]): HTMLElement {
    const section = optionSection('Layout', 'slide-layout-options');
    const selectedIds = new Set(slides.map((slide) => slide.id));
    const layouts = sharedValue(slides.map((slide) => slide.layout ?? 'freeform'));
    const layout = document.createElement('label');
    layout.className = 'field';
    const layoutLabel = document.createElement('span');
    layoutLabel.textContent = 'Preset';
    const layoutSelect = document.createElement('select');
    if (layouts.mixed) {
      const mixed = document.createElement('option');
      mixed.value = '__mixed__';
      mixed.textContent = 'Mixed';
      mixed.disabled = true;
      layoutSelect.appendChild(mixed);
    }
    for (const [value, label] of LAYOUT_LABELS) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      layoutSelect.appendChild(option);
    }
    const editLayouts = document.createElement('option');
    editLayouts.value = '__edit_layouts__';
    editLayouts.textContent = 'Edit layouts…';
    layoutSelect.appendChild(editLayouts);
    layoutSelect.value = layouts.mixed ? '__mixed__' : layouts.value ?? 'freeform';
    layoutSelect.addEventListener('change', () => {
      if (layoutSelect.value === '__mixed__') return;
      if (layoutSelect.value === '__edit_layouts__') {
        const current = layouts.mixed ? 'freeform' : layouts.value ?? 'freeform';
        layoutSelect.value = layouts.mixed ? '__mixed__' : current;
        this.onEditLayouts?.(current);
        return;
      }
      this.store.commit((next) => {
        for (const slide of next.slides) {
          if (selectedIds.has(slide.id)) {
            applySlideLayout(slide, layoutSelect.value as SlideLayout, next.layoutMasters, next.canvas);
          }
        }
      }, {
        label: `Apply ${layoutSelect.selectedOptions[0]?.textContent ?? 'slide'} layout`,
      });
    });
    layout.append(layoutLabel, layoutSelect);
    section.content.appendChild(layout);

    const masters = this.store.get().deck.layoutMasters;
    const backgroundValues = slides.map((slide) => (
      slide.layoutBackgroundInherited ? null : slide.background.color ?? null
    ));
    const backgrounds = sharedValue(backgroundValues);
    const inheritedBackground = sharedValue(slides.map((slide) => {
      const layoutName = (slide.layout ?? 'freeform') as SlideLayout;
      return masters?.[layoutName].background.color
        ?? this.store.get().deck.themeStyle?.colors.background
        ?? null;
    }));
    section.content.appendChild(colorField(
      backgrounds.mixed ? 'Background (mixed)' : 'Background',
      backgrounds.value,
      (value) => {
        this.store.commit((next) => {
          for (const slide of next.slides) {
            if (!selectedIds.has(slide.id)) continue;
            const layoutName = (slide.layout ?? 'freeform') as SlideLayout;
            if (value === null && next.layoutMasters) {
              slide.background = structuredClone(next.layoutMasters[layoutName].background);
              slide.layoutBackgroundInherited = true;
            } else {
              slide.background = { color: value, image: null };
              slide.layoutBackgroundInherited = false;
            }
          }
        }, { label: slides.length > 1 ? 'Set slide backgrounds' : 'Set slide background' });
      },
      {
        inheritedValue: inheritedBackground.mixed ? null : inheritedBackground.value,
        clear: {
          kind: 'theme',
          label: masters ? 'Use layout background' : 'Use theme background',
        },
        mixed: backgrounds.mixed,
      },
    ));
    return section.section;
  }

  /**
   * Which page of a PDF the picture shows, and "Change page…", which opens
   * the same picker a drop does. The box keeps its place and size; the new
   * page fits inside it as the old one did.
   */
  private pdfPageControls(el: Extract<SlideElement, { type: 'image' }>): HTMLElement {
    const section = optionSection('PDF', 'pdf-page-options');
    const current = el.pdfPage ?? 1;
    const row = document.createElement('div');
    row.className = 'pdf-page-row';
    const label = document.createElement('span');
    label.className = 'pdf-page-label';
    label.textContent = `Page ${current}`;
    const change = button('Change page…', () => void choose(), 'panel-action');
    row.append(label, change);
    section.content.appendChild(row);

    // Harnesses without the app bridge show the page alone.
    const url = window.api?.assetUrl?.(el.src) ?? null;
    const showCount = (count: number | null): void => {
      if (count === null) return;
      // A page past the end shows the last one (pdfPages.ts); say so.
      label.textContent = `Page ${Math.min(current, count)} of ${count}`;
      // One page: nothing to choose.
      section.section.hidden = count <= 1;
    };
    const known = url === null ? undefined : pdfPageCounts.get(url);
    if (typeof known === 'number') showCount(known);
    else if (url !== null) void pdfPageCount(url).then((count) => { if (label.isConnected) showCount(count); });
    change.disabled = url === null;

    const elementId = el.id;
    const slideId = this.store.slide?.id;
    const originalSrc = el.src;
    const fileName = el.alt || el.src.split('/').pop() || 'this PDF';
    const choose = async (): Promise<void> => {
      if (url === null) return;
      change.disabled = true;
      const pdf = await openPdfForPicker(url, fileName, this.beginOperation);
      change.disabled = false;
      if (!pdf) {
        label.textContent = "Can't read this PDF's pages";
        return;
      }
      let page: number | null;
      try {
        pdfPageCounts.set(url, pdf.pageCount);
        page = await showPdfPagePicker(pdf, fileName, {
          initialPage: Math.min(current, pdf.pageCount),
          purpose: 'change',
          returnFocus: change,
        });
      } finally {
        pdf.close();
      }
      if (page === null || page === current) return;
      const chosen = page;
      this.store.commit((deck) => {
        // Another editor may have changed the page or replaced the PDF while the picker was open.
        const target = deck.slides.find(slide => slide.id === slideId)?.elements.find(item => item.id === elementId);
        if (target?.type !== 'image' || target.src !== originalSrc || (target.pdfPage ?? 1) !== current) return;
        if (chosen > 1) target.pdfPage = chosen;
        else delete target.pdfPage;
      }, { label: `Show PDF page ${chosen}` });
    };
    return section.section;
  }

  /**
   * The crop control. Cropping is done in CSS, so it is instant and
   * reversible — the media is never re-encoded and the original is untouched.
   */
  private maskButton(elementId: string): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'mask-action-row';
    const active = this.maskingElement?.() === elementId;

    wrap.appendChild(button(
      active ? 'Done editing mask' : 'Edit mask',
      () => this.onToggleMask?.(elementId),
      'panel-action',
    ));

    const el = this.store
      .selectedElements()
      .find((e) => e.id === elementId);
    if (el && (el.type === 'image' || el.type === 'video') && el.sourceBox && !active) {
      const reset = smallButton(
        '×',
        'Reset mask',
        () => this.store.updateSelected((target) => {
          if (target.type !== 'image' && target.type !== 'video') return;
          target.sourceBox = null;
          // A circle has no corners to fill, so dropping the crop entirely
          // would leave slide showing through it. Re-centre the picture in the
          // circle instead -- that is what "the whole frame" means here.
          if (target.maskShape === 'circle') {
            setCircularMask(target, true, mediaNaturalSize(target.id));
          }
        }, { label: 'Reset mask' }),
      );
      reset.classList.add('mask-reset-segment');
      wrap.classList.add('has-reset');
      wrap.appendChild(reset);
    }
    return wrap;
  }

  private restoreAspectButton(): HTMLButtonElement {
    const restore = button('Restore aspect ratio', () => {
      this.store.updateSelected((target) => {
        if (target.type === 'image' || target.type === 'video') {
          restoreMediaAspect(target, editableCircularMask(target), mediaNaturalSize(target.id));
        }
      }, { label: 'Restore aspect ratio' });
    }, 'panel-action');
    restore.dataset.action = 'restore-aspect';
    return restore;
  }

  /** Rounded corners clip media, so keep them with the other mask controls. */
  private mediaMaskControls(elementId: string): HTMLElement {
    const el = this.store.selectedElements().find((element) => element.id === elementId);
    const masking = optionSection('Mask', 'media-masking-options', 'non-destructive');
    if (!el || (el.type !== 'image' && el.type !== 'video')) return masking.section;

    const settings = document.createElement('div');
    settings.className = 'media-mask-settings';
    settings.appendChild(
      numberField('Corner radius', editableMediaRadius(el), (value) =>
        this.store.updateSelected((target) => {
          if (target.type === 'image' || target.type === 'video') {
            setMediaRadius(target, value);
          }
        }), { unit: 'px' }),
    );
    // Circle squares the window and crops the picture to it, so the mask is a
    // true circle whatever the media's aspect ratio. Mask editing then drags
    // the picture around behind that fixed window.
    settings.appendChild(
      checkboxField('Circular mask', editableCircularMask(el), (on) =>
        this.store.updateSelected((target) => {
          if (target.type === 'image' || target.type === 'video') {
            setMediaMask(target, on);
          }
        }, { label: on ? 'Circular mask' : 'Rectangular mask' })),
    );
    masking.content.appendChild(settings);
    // 'contain' letterboxes inside the box (aspect ratio fixed); 'fill'
    // stretches with it, which is what resizing feels like it should do
    // when this is off. It clips like the mask does, so it lives here.
    masking.content.appendChild(
      checkboxField('Keep aspect ratio', el.fit !== 'fill', (on) =>
        this.store.updateSelected((target) => {
          if (target.type === 'image' || target.type === 'video') {
            target.fit = on ? 'contain' : 'fill';
          }
        }),
      ),
    );
    masking.content.append(this.restoreAspectButton(), this.maskButton(elementId));
    return masking.section;
  }

  /**
   * Trim, in the sidebar rather than under the video.
   *
   * Trimming is non-destructive: `start` and `end` are honoured by the player,
   * which also loops between them — the native `loop` attribute cannot, since
   * it always restarts at zero.
   */
  /**
   * How fast the selected videos play, as a multiple of normal speed. Empty
   * means normal speed. A synced clip's partners take the same speed: the
   * group plays from one clock, so a partner at another speed could not
   * stay on its frame.
   */
  private videoSpeedField(videos: Array<Extract<SlideElement, { type: 'video' | 'audio' }>>): HTMLElement {
    const setSpeed = (value: number): void => {
      const speed = Math.min(MAX_VIDEO_SPEED, Math.max(MIN_VIDEO_SPEED, value));
      const selection = this.store.get().selection;
      const groups = new Set(videos.map((video) => (video.type === 'video' ? video.syncGroup : undefined)).filter(Boolean));
      const slideIndex = this.store.get().slideIndex;
      this.store.commit((deck) => {
        for (const element of deck.slides[slideIndex]?.elements ?? []) {
          if (element.type !== 'video' && element.type !== 'audio') continue;
          const grouped = element.type === 'video' && element.syncGroup && groups.has(element.syncGroup);
          if (!selection.has(element.id) && !grouped) continue;
          if (speed === 1) delete element.playbackRate;
          else element.playbackRate = speed;
        }
      }, { label: videos.every((video) => video.type === 'audio') ? 'Change audio speed' : 'Change video speed' });
    };
    const field = numberField('Speed', commonValue(videos.map(videoSpeed)), setSpeed, {
      step: 0.25,
      unit: '× normal',
      placeholder: 'Mixed',
      onClear: () => setSpeed(1),
    });
    field.classList.add('video-speed-field');
    field.title = 'Playback speed: 2 plays twice as fast, 0.5 at half speed. '
      + 'The file is untouched; the trim stays in the file\'s own seconds.';
    return field;
  }

  private trimSection(el: Extract<SlideElement, { type: 'video' }>): HTMLElement[] {
    const trim = optionSection('Trim', 'video-trim-options');
    const wrap = trim.content;
    const duration = this.durations.get(el.id) ?? null;

    if (duration === null) {
      // Probed once per element and cached; the value is needed to scale the
      // range control and is not stored in the deck. ffprobe occasionally
      // fails on containers Chromium itself can read (.m4v among them), so
      // the video element's own metadata is the fallback — without one, this panel says
      // "Reading clip length" forever and the trim cannot be touched.
      void window.api.probeAsset(el.src).then((info) => {
        const fromProbe = info.duration && info.duration > 0 ? info.duration : null;
        const fromElement = this.videoDuration?.(el.id) ?? null;
        const found = fromProbe ?? fromElement;
        if (found && found > 0) {
          this.durations.set(el.id, found);
          this.render();
        }
      });
      wrap.appendChild(hint('Reading clip length…'));
      return [trim.section];
    }

    const end = el.end ?? duration;
    const readout = trim.caption;
    readout.hidden = false;
    const setReadout = (from: number, to: number) => {
      readout.textContent = `${from.toFixed(2)} – ${to.toFixed(2)} s of ${duration.toFixed(2)}`;
    };
    setReadout(el.start, end);

    const commit = (start: number, stop: number) => {
      this.store.updateSelected((e) => {
        if (e.type !== 'video') return;
        e.start = Math.max(0, Math.min(start, stop - 0.05));
        // `null` means "to the end of the file", which survives the clip being
        // replaced by a longer one.
        e.end = stop >= duration - 0.01 ? null : stop;
      });
      const frame = el.editingPreviewTime ?? Math.max(0, Math.min(start, stop - 0.05));
      this.onSeekPreview?.(el.id, frame);
    };

    // While either handle moves: readout + live frame preview only. The store is
    // NOT touched — a commit re-renders this panel, which would destroy the
    // slider mid-drag and make it impossible to move at all. The value commits
    // once, on release.
    const range = trimRangeSlider(
      el.start,
      end,
      duration,
      (_edge, v, start, stop) => {
        setReadout(start, stop);
        this.onSeekPreview?.(el.id, v);
      },
      commit,
    );

    const frame = el.editingPreviewTime ?? el.start;

    wrap.append(range);
    const reset = button('Reset trim', () =>
      this.store.updateSelected((e) => {
        if (e.type !== 'video') return;
        e.start = 0;
        e.end = null;
      }),
      'ghost trim-reset',
    );
    reset.disabled = el.start === 0 && el.end === null;
    wrap.appendChild(reset);
    const editing = optionSection('Editing preview', 'video-editing-preview-options');
    const showFrame = (time: number) => {
      this.onSeekPreview?.(el.id, time);
    };
    const setFrame = (time: number | undefined) => {
      this.store.updateSelected((target) => {
        if (target.type !== 'video') return;
        if (time === undefined) delete target.editingPreviewTime;
        else target.editingPreviewTime = clamp(time, 0, duration);
      }, { label: 'Change editing preview' });
      showFrame(time === undefined ? el.start : clamp(time, 0, duration));
    };
    const scrubber = document.createElement('input');
    scrubber.type = 'range';
    scrubber.min = '0';
    scrubber.max = String(duration);
    scrubber.step = '0.01';
    scrubber.value = String(frame);
    scrubber.setAttribute('aria-label', 'Editing preview frame');
    const timeField = optionalNumberField('Frame', frame,
      setFrame, () => setFrame(undefined), 's',
      { min: 0, max: duration, step: 0.01, maxFractionDigits: 2 });
    const timeInput = timeField.querySelector('input')!;
    timeInput.placeholder = 'Trim start';
    timeField.querySelector('button.icon-button')!.setAttribute('title', 'Use trim start');
    timeField.querySelector('button.icon-button')!.setAttribute('aria-label', 'Use trim start');
    scrubber.addEventListener('input', () => {
      const time = Number(scrubber.value);
      timeInput.value = time.toFixed(2);
      showFrame(time);
    });
    scrubber.addEventListener('change', () => setFrame(Number(scrubber.value)));
    const follow = button('Use trim start', () => setFrame(undefined), 'ghost trim-reset');
    follow.disabled = el.editingPreviewTime === undefined;
    editing.content.append(scrubber, timeField, follow,
      hint('Frame shown while editing. Playback uses the trim range.'));
    return [trim.section, editing.section];
  }

  /** Align / distribute / match-size for a multi-selection, one undo entry. */
  private alignSection(): HTMLElement {
    const wrap = group('Align');
    const apply = (mode: AlignMode) => {
      const rects = this.store
        .selectedElements()
        .map((e) => ({ id: e.id, x: e.x, y: e.y, w: e.w, h: e.h }));
      const moves = alignElements(rects, mode);
      if (moves.size === 0) return;
      this.store.updateSelected((el) => {
        const m = moves.get(el.id);
        if (!m) return;
        const dx = m.x === undefined ? 0 : Math.round(m.x) - el.x;
        const dy = m.y === undefined ? 0 : Math.round(m.y) - el.y;
        if (m.x !== undefined) el.x += dx;
        if (m.y !== undefined) el.y += dy;
        if (el.type === 'shape' && el.control) {
          el.control.x += dx;
          el.control.y += dy;
        }
        if (m.w !== undefined) el.w = Math.round(m.w);
        if (m.h !== undefined) el.h = Math.round(m.h);
      });
    };
    const strip = (entries: Array<[AlignMode, string]>) => {
      const div = document.createElement('div');
      div.className = 'align-strip';
      for (const [mode, title] of entries) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'align-strip-button';
        b.title = title;
        b.setAttribute('aria-label', title);
        b.dataset.mode = mode;
        b.appendChild(alignModeGlyph(mode));
        b.addEventListener('click', () => apply(mode));
        div.appendChild(b);
      }
      return div;
    };
    const pair = document.createElement('div');
    pair.className = 'align-strip-pair';
    pair.appendChild(strip([['left', 'Align left'], ['hcenter', 'Align horizontal centres'], ['right', 'Align right']]));
    pair.appendChild(strip([['top', 'Align top'], ['vcenter', 'Align vertical centres'], ['bottom', 'Align bottom']]));
    wrap.appendChild(pair);
    wrap.appendChild(strip([
      ['distributeH', 'Distribute horizontally'],
      ['distributeV', 'Distribute vertically'],
      ['matchW', 'Match width of the first selected element'],
      ['matchH', 'Match height of the first selected element'],
    ]));
    return wrap;
  }

  /**
   * Position, size and rotation on rows of their own, as Keynote's Arrange
   * pane lays them out, then opacity and paint order. The same for every
   * kind of object, and applied to the whole selection: a field shows the
   * value the selection shares, or is blank when it is mixed.
   */
  private geometrySection(selected: SlideElement[]): HTMLElement {
    const geometry = optionSection('Geometry', 'geometry-options');
    geometry.section.classList.add('geometry-section');
    const wrap = geometry.content;
    const first = selected[0];
    const multi = selected.length > 1;
    const shared = (key: 'x' | 'y' | 'w' | 'h' | 'rot' | 'z'): number | null =>
      multi ? commonValue(selected.map((element) => element[key])) : first[key];

    const boxField = (key: 'x' | 'y' | 'w' | 'h'): HTMLElement => {
      const field = numberField(key.toUpperCase(), shared(key), (v) => {
        this.store.updateSelected((el) => {
          if (key === 'w' || key === 'h') {
            const redraw = el.type === 'shape' && drawnAtPixelScale(el)
              ? { path: el.path!, w: el.w, h: el.h }
              : null;
            el[key] = Math.max(8, v);
            if (redraw && el.type === 'shape') redrawPathAtSize(el, redraw.path, redraw);
          } else {
            const delta = v - el[key];
            el[key] = v;
            if (el.type === 'shape' && el.control) el.control[key] += delta;
          }
        });
      });
      const input = field.querySelector('input');
      if (input) this.geometryInputs.set(key, input);
      return field;
    };
    wrap.appendChild(geometryRow('Position', boxField('x'), boxField('y')));
    wrap.appendChild(geometryRow('Size', boxField('w'), boxField('h')));

    // The knob and the number are two faces of one rotation: turning the knob
    // previews on the canvas as it goes and is one undo step when let go.
    const rotation = shared('rot');
    const rotate = (degrees: number): void =>
      this.store.updateSelected((el) => { el.rot = degrees; }, { label: 'Rotate' });
    const angleField = numberField('Angle', rotation, rotate, { unit: '°' });
    const angleInput = angleField.querySelector('input');
    if (angleInput) this.geometryInputs.set('rot', angleInput);
    const dial = angleDial(rotation === null ? null : rotationToDial(rotation), {
      onBegin: () => {
        this.continuousEdit = true;
        this.store.beginTransaction('Rotate');
      },
      onInput: (degrees) => {
        const turned = rotationToDial(degrees);
        if (angleInput) angleInput.value = String(turned);
        rotate(turned);
      },
      onEnd: () => {
        this.store.endTransaction();
        this.continuousEdit = false;
        this.render();
      },
    }, 'Rotation');
    this.rotationDial = dial;
    const turn = document.createElement('div');
    turn.className = 'geometry-rotate';
    turn.append(dial, angleField);

    const flip = document.createElement('div');
    flip.className = 'field field-flip';
    const flipLabel = document.createElement('span');
    flipLabel.textContent = 'Flip';
    const flips = document.createElement('div');
    flips.className = 'align-strip flip-strip';
    for (const [axis, title] of [
      ['horizontal', 'Flip horizontally'],
      ['vertical', 'Flip vertically'],
    ] as Array<[FlipAxis, string]>) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'align-strip-button';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.dataset.flip = axis;
      b.appendChild(inlineGlyph(FLIP_GLYPHS[axis]));
      b.addEventListener('click', () =>
        this.store.updateSelected((el) => flipElement(el, axis), { label: title }));
      flips.appendChild(b);
    }
    flip.append(flipLabel, flips);
    wrap.appendChild(geometryRow('Rotate', turn, flip));

    const opacity = opacityField(
      multi ? commonValue(selected.map((element) => element.opacity)) : first.opacity,
      () => {
        this.continuousEdit = true;
        this.store.beginTransaction('Change opacity');
      },
      (value) => this.store.updateSelected((element) => {
        element.opacity = clamp(value, 0, 1);
      }, { label: 'Change opacity' }),
      () => {
        this.store.endTransaction();
        this.continuousEdit = false;
      },
    );
    opacity.classList.add('geometry-opacity');
    wrap.appendChild(geometryRow('Opacity', opacity));

    const depth = numberField('Z', shared('z'), (v) =>
      this.store.updateSelected((el) => (el.z = Math.round(v))),
    );

    const arrange = document.createElement('div');
    arrange.className = 'field field-arrange';
    const arrangeLabel = document.createElement('span');
    arrangeLabel.textContent = 'Arrange';
    const order = document.createElement('div');
    order.className = 'align-strip z-order-row';
    for (const [dir, title] of [
      ['front', `${ARRANGE_LABELS.front} (Shift+])`],
      ['forward', `${ARRANGE_LABELS.forward} (])`],
      ['backward', `${ARRANGE_LABELS.backward} ([)`],
      ['back', `${ARRANGE_LABELS.back} (Shift+[)`],
    ] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'align-strip-button';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.appendChild(inlineGlyph(ARRANGE_GLYPHS[dir]));
      b.addEventListener('click', () => arrangeSelection(this.store, dir));
      order.appendChild(b);
    }
    arrange.append(arrangeLabel, order);
    wrap.appendChild(geometryRow('Layer', depth, arrange));

    // A title or body box that has drifted off its layout slot has no way
    // back but trial and error; give it one. Shown only for the slot's own box
    // on a slide that has a layout, and idle while the box is already there.
    const slide = this.store.slide;
    if (!multi && slide && layoutGeometryFor(slide, first, effectiveLayoutMasters(this.store.get().deck))) {
      const aligned = elementFollowsLayout(slide, first, effectiveLayoutMasters(this.store.get().deck));
      const row = document.createElement('div');
      row.className = 'layout-reset-row';
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'layout-reset-button';
      reset.textContent = 'Reset to layout position';
      reset.title = aligned
        ? 'This box is already where its layout puts it'
        : 'Move and size this box exactly as its slide layout places it';
      reset.disabled = aligned;
      // Hovering shows where the box would land, on the canvas, before the
      // author commits to it: the whole point is knowing the right spot.
      const previewReset = () => {
        if (reset.disabled || !this.onPreviewSlide) return;
        const current = this.store.slide;
        if (!current) return;
        const shown = structuredClone(current);
        realignElementToLayout(shown, first.id, effectiveLayoutMasters(this.store.get().deck));
        this.onPreviewSlide(shown, 'Reset to layout position');
      };
      const clearPreview = () => this.onPreviewSlide?.(null, '');
      reset.addEventListener('mouseenter', previewReset);
      reset.addEventListener('focus', previewReset);
      reset.addEventListener('mouseleave', clearPreview);
      reset.addEventListener('blur', clearPreview);
      reset.addEventListener('click', () => {
        clearPreview();
        const id = first.id;
        this.store.commit((deck) => {
          const target = deck.slides.find((candidate) => candidate.elements.some((el) => el.id === id));
          if (target) realignElementToLayout(target, id, effectiveLayoutMasters(deck));
        }, { label: 'Reset to layout position' });
      });
      row.appendChild(reset);
      wrap.appendChild(row);
    }
    return geometry.section;
  }


  /**
   * Arrowhead size: blank follows the line's width (six stroke widths), a
   * number fixes the head's length so a thick line can keep a modest head.
   * A size shorter than the line is wide is kept as typed but drawn at the
   * line's width (`arrowHeadSize`), so thickening the line never buries it.
   */
  /**
   * The one Stroke section every line in the family shares — a line, an
   * arrow, a curve, a path from the pen or the pencil, a polygon's outline:
   * its colour and width, how it is drawn (pen, brush, pencil, marker),
   * solid or broken, the cap on each open end, and the way into its points.
   */
  private strokeSection(shapes: ShapeEl[]): HTMLElement {
    const section = optionSection('Stroke', 'shape-stroke-options');
    const first = shapes[0];
    const shared = <T,>(read: (shape: ShapeEl) => T): T | null => commonValue(shapes.map(read));

    const paint = document.createElement('div');
    paint.className = 'compact-field-row';
    const color = colorField('Color', shared((shape) => shape.stroke) ?? first.stroke, (value) =>
      this.store.updateSelected((element) => {
        if (element.type === 'shape') element.stroke = value;
      }, { label: value ? 'Change stroke colour' : 'Remove stroke' }),
      { clear: { kind: 'none', label: 'No stroke' } },
    );
    color.classList.add('field-color-stacked');
    paint.appendChild(color);
    paint.appendChild(numberField('WIDTH', shared((shape) => shape.strokeWidth), (value) =>
      this.store.updateSelected((element) => {
        if (element.type === 'shape') element.strokeWidth = Math.max(0, value);
      }, { label: 'Change stroke width' }), { unit: 'px', step: 0.5 },
    ));
    section.content.appendChild(paint);

    const style = shared((shape) => strokeStyleOf(shape));
    section.content.appendChild(segmentedSelectField(
      'Style',
      STROKE_STYLES.map((value) => ({ value, title: STROKE_STYLE_LABELS[value], icon: STROKE_STYLE_GLYPHS[value] })),
      style ?? '',
      (value) => this.store.updateSelected((element) => {
        if (element.type !== 'shape') return;
        if (value === 'pen') delete element.strokeStyle;
        else element.strokeStyle = value as StrokeStyle;
      }, { label: 'Change stroke style' }),
    ));

    // A brush stroke is an outline filled in: it has no dashes to break.
    if (style !== 'brush') {
      section.content.appendChild(segmentedSelectField(
        'Dash',
        (['solid', ...STROKE_DASHES] as const).map((value) => ({
          value, title: STROKE_DASH_LABELS[value], icon: STROKE_DASH_GLYPHS[value],
        })),
        shared((shape) => shape.strokeDash ?? 'solid') ?? '',
        (value) => this.store.updateSelected((element) => {
          if (element.type !== 'shape') return;
          if (value === 'solid') delete element.strokeDash;
          else element.strokeDash = value as StrokeDash;
        }, { label: 'Change stroke dash' }),
      ));
    }

    // Caps go on open ends only: a closed outline has none.
    const capped = (['start', 'end'] as const).filter((end) => shapes.every((shape) => openEnds(shape)[end]));
    if (capped.length > 0) {
      // One strip per end, a row each: every arrowhead shape sits beside the
      // dot and the bar, so choosing one is a single click, as in Illustrator.
      const caps = document.createElement('div');
      caps.className = 'line-cap-fields';
      for (const end of capped) {
        caps.appendChild(segmentedSelectField(
          end === 'start' ? 'Start' : 'End',
          LINE_END_STYLES.map((style) => ({ value: style, title: LINE_END_LABELS[style], icon: lineEndGlyph(style, end) })),
          shared((shape) => endStyleOf(shape, end)) ?? '',
          (value) => this.store.updateSelected((element) => {
            if (element.type === 'shape') setEndStyle(element, end, value as LineEndStyle);
          }, { label: `${end === 'start' ? 'Start' : 'End'} cap: ${LINE_END_LABELS[value as LineEndStyle]}` }),
        ));
      }
      section.content.appendChild(caps);
      if (shapes.some((shape) => capped.some((end) => capOf(shape, end) !== 'none'))) {
        section.content.appendChild(this.arrowSizeRow(shapes));
      }
    }

    if (shapes.length === 1 && this.onTogglePathEdit) {
      const editing = this.pathEditingElement?.() === first.id;
      section.content.appendChild(button(
        editing ? 'Done editing points' : 'Edit points',
        () => this.onTogglePathEdit?.(first.id),
        'panel-action path-edit-toggle',
      ));
    }
    return section.section;
  }

  /** The inside of a closed path: its colour, or a gradient. */
  private fillSection(shapes: ShapeEl[]): HTMLElement {
    const section = optionSection('Fill', 'shape-fill-options');
    const fill = colorField('Color', commonValue(shapes.map((shape) => shape.fill)) ?? shapes[0].fill, (value) =>
      this.store.updateSelected((element) => {
        if (element.type === 'shape') element.fill = value;
      }),
      { clear: { kind: 'none', label: 'No fill (transparent)' } },
    );
    fill.classList.add('field-color-stacked');
    section.content.appendChild(fill);
    section.content.appendChild(this.gradientFields(shapes));
    return section.section;
  }

  private arrowSizeRow(shapes: Array<Extract<SlideElement, { type: 'shape' }>>): HTMLElement {
    const row = document.createElement('div');
    row.className = 'compact-field-row';
    const authored = commonValue(shapes.map((shape) => shape.arrowSize ?? null));
    row.appendChild(numberField('CAP SIZE', authored, (value) =>
      this.store.updateSelected((element) => {
        if (element.type === 'shape') element.arrowSize = Math.max(1, Math.min(1000, value));
      }, { label: 'Change cap size' }), {
      unit: 'px',
      placeholder: 'Auto',
      onClear: () => this.store.updateSelected((element) => {
        if (element.type === 'shape') delete element.arrowSize;
      }, { label: 'Automatic cap size' }),
    }));
    return row;
  }

  /** Shared, safe style controls for a same-kind shape multi-selection. */
  /**
   * A shape's fill style: None (transparent), Solid, Linear or Radial, then
   * for a gradient the colour it runs to and, for a linear one, its direction
   * on the same knob as a shadow's. A gradient runs from the Fill colour above.
   */
  private gradientFields(shapes: Array<Extract<SlideElement, { type: 'shape' }>>): HTMLElement {
    const box = document.createElement('div');
    box.className = 'gradient-fields';
    const styleOf = (shape: (typeof shapes)[number]): string =>
      !shape.fill ? 'None'
        : !shape.fillGradient ? 'Solid'
          : shape.fillGradient.kind === 'radial' ? 'Radial gradient' : 'Linear gradient';
    const style = commonValue(shapes.map(styleOf)) ?? 'Solid';
    // Leaving None needs a colour to fill with: the theme's, as for a new shape.
    const fillColour = (): string => newObjectColors(this.store.get().deck).fill;
    box.appendChild(selectField('Fill style', ['None', 'Solid', 'Linear gradient', 'Radial gradient'], style, (value) =>
      this.store.updateSelected((element) => {
        if (element.type !== 'shape') return;
        if (value === 'None') {
          element.fill = null;
          element.fillGradient = null;
          return;
        }
        if (!element.fill) element.fill = fillColour();
        if (value === 'Solid') { element.fillGradient = null; return; }
        element.fillGradient = {
          to: element.fillGradient?.to ?? '#ec6b14',
          angle: element.fillGradient?.angle ?? 270,
          kind: value === 'Radial gradient' ? 'radial' : 'linear',
        };
      }, { label: value === 'None' ? 'No fill' : value === 'Solid' ? 'Solid fill' : 'Gradient fill' })));
    const gradients = shapes.map((shape) => shape.fillGradient).filter((g): g is NonNullable<typeof g> => Boolean(g));
    if (gradients.length === 0) return box;
    const change = (apply: (gradient: NonNullable<(typeof shapes)[number]['fillGradient']>) => void, label: string): void =>
      this.store.updateSelected((element) => {
        if (element.type !== 'shape' || !element.fillGradient) return;
        const next = { ...element.fillGradient };
        apply(next);
        element.fillGradient = next;
      }, { label });
    const to = commonValue(gradients.map((gradient) => gradient.to));
    box.appendChild(colorField('To', to ?? gradients[0].to, (value) => {
      if (value) change((gradient) => { gradient.to = value; }, 'Change gradient colour');
    }, { mixed: to === null }));
    if (gradients.every((gradient) => gradient.kind !== 'radial')) {
      const row = document.createElement('div');
      row.className = 'compact-field-row shadow-direction-row';
      const angle = commonValue(gradients.map((gradient) => gradient.angle));
      const turn = (value: number): void => change((gradient) => { gradient.angle = ((value % 360) + 360) % 360; }, 'Turn gradient');
      const angleField = numberField('ANGLE', angle, turn, { unit: '°' });
      row.appendChild(angleDial(angle, {
        onBegin: () => { this.continuousEdit = true; this.store.beginTransaction('Turn gradient'); },
        onInput: (degrees) => {
          const input = angleField.querySelector('input');
          if (input) input.value = String(degrees);
          turn(degrees);
        },
        onEnd: () => { this.store.endTransaction(); this.continuousEdit = false; this.render(); },
      }, 'Gradient direction'));
      row.appendChild(angleField);
      box.appendChild(row);
    }
    return box;
  }

  /**
   * Drop shadow for shapes or for text boxes, one or several: a toggle, then
   * colour, offset (as x/y and as angle/distance, two views of one value) and
   * blur. The values live in the element's CSS (see `shapeShadow.ts`), so the
   * canvas, the player and the HTML round trip need nothing new.
   */
  private shadowSection(
    targets: Array<Extract<SlideElement, { type: 'shape' | 'text' }>>,
    /** A shape's shadow, the shadow of a text box's glyphs, or of its filled box. */
    kind: 'shape' | 'text' | 'box',
  ): HTMLElement {
    const section = optionSection(
      kind === 'shape' ? 'Shadow' : kind === 'text' ? 'Text shadow' : 'Box shadow',
      `${kind}-shadow-options`,
    );
    const fallback = kind === 'text' ? DEFAULT_TEXT_SHADOW : DEFAULT_SHAPE_SHADOW;
    const read = (element: SlideElement): ShapeShadow | null => {
      if (kind === 'shape') return element.type === 'shape' ? shapeShadow(element.style) : null;
      if (element.type !== 'text') return null;
      return kind === 'text' ? textShadow(element.style) : boxShadow(element.style);
    };
    const write = (element: SlideElement, shadow: ShapeShadow | null): void => {
      if (kind === 'shape') {
        if (element.type === 'shape') setShapeShadow(element.style, shadow);
        return;
      }
      if (element.type !== 'text') return;
      const property = kind === 'text' ? 'text-shadow' : 'box-shadow';
      if (kind === 'text') setTextShadow(element.style, shadow);
      else setBoxShadow(element.style, shadow);
      // The theme may rewrite a text box's pinned styles; a shadow is the author's.
      recordTextOverride(element, property, shadow !== null);
    };

    if (kind === 'shape') {
      const curved = targets.map((element) => curvedShadow(element.style));
      if (curved.some((shadow) => shadow !== null)) {
        return this.curvedShadowSection(section, curved);
      }
    }

    const current = targets.map(read);
    const enabled = commonValue(current.map((shadow) => shadow !== null));
    section.content.appendChild(mixedCheckboxField('Drop shadow', enabled, (on) =>
      this.store.updateSelected((element) => {
        write(element, on ? read(element) ?? { ...fallback } : null);
      }, { label: on ? 'Add drop shadow' : 'Remove drop shadow' }),
    ));
    const shadows = current.filter((shadow): shadow is ShapeShadow => shadow !== null);
    // Nothing to tune until at least one selected object casts a shadow.
    if (shadows.length === 0) return section.section;
    if (kind === 'shape') section.content.appendChild(this.shadowStyleField('Drop'));

    // Editing a value on a mixed selection gives the unshadowed objects the
    // default shadow with that one value changed, so the selection ends alike.
    const change = (apply: (shadow: ShapeShadow) => void, label: string): void =>
      this.store.updateSelected((element) => {
        const next = { ...(read(element) ?? fallback) };
        apply(next);
        write(element, next);
      }, { label });

    const color = commonValue(shadows.map((shadow) => shadow.color));
    section.content.appendChild(colorField(
      'Color',
      color ?? shadows[0].color,
      (value) => {
        if (value === null) {
          this.store.updateSelected((element) => write(element, null),
            { label: 'Remove drop shadow' });
        } else change((shadow) => { shadow.color = value; }, 'Change shadow color');
      },
      { clear: { kind: 'none', label: 'No shadow' }, mixed: color === null },
    ));
    const numbers = document.createElement('div');
    numbers.className = 'compact-field-row';
    numbers.appendChild(numberField(
      'BLUR',
      commonValue(shadows.map((shadow) => shadow.blur)),
      (value) => change((shadow) => { shadow.blur = Math.max(0, value); }, 'Change shadow blur'),
      { unit: 'px' },
    ));
    section.content.appendChild(numbers);

    // The offset, as a direction and a distance (as Keynote shows it; X/Y
    // fields beside them would be a second control for the same value). Each
    // object keeps its own other half, so turning a mixed selection does not
    // also resize it.
    const polar = shadows.map(shadowPolar);
    const direction = document.createElement('div');
    direction.className = 'compact-field-row shadow-direction-row';
    const turn = (value: number): void => change((shadow) => {
      Object.assign(shadow, shadowOffset(value, shadowPolar(shadow).distance));
    }, 'Turn shadow');
    const angle = commonValue(polar.map((value) => value.angle));
    const angleField = numberField('ANGLE', angle, turn, { unit: '°' });
    // The knob and the number are two faces of one value: turning the knob
    // previews on the canvas as it goes and is one undo step when let go.
    direction.appendChild(angleDial(angle, {
      onBegin: () => {
        this.continuousEdit = true;
        this.store.beginTransaction('Turn shadow');
      },
      onInput: (degrees) => {
        const input = angleField.querySelector('input');
        if (input) input.value = String(degrees);
        turn(degrees);
      },
      onEnd: () => {
        this.store.endTransaction();
        this.continuousEdit = false;
        this.render();
      },
    }, 'Shadow angle'));
    direction.appendChild(angleField);
    direction.appendChild(numberField(
      'DISTANCE',
      commonValue(polar.map((value) => value.distance)),
      (value) => change((shadow) => {
        Object.assign(shadow, shadowOffset(shadowPolar(shadow).angle, value));
      }, 'Move shadow'),
      { unit: 'px' },
    ));
    section.content.appendChild(direction);
    return section.section;
  }

  /** Drop shadow or curved (paper) shadow, for shapes. Switching keeps the colour and blur. */
  private shadowStyleField(current: 'Drop' | 'Curved'): HTMLElement {
    return selectField('Style', ['Drop', 'Curved'], current, (value) =>
      this.store.updateSelected((element) => {
        if (element.type !== 'shape') return;
        if (value === 'Curved') {
          const drop = shapeShadow(element.style);
          setShapeShadow(element.style, null);
          setCurvedShadow(element.style, {
            ...DEFAULT_CURVED_SHADOW,
            ...(drop ? { color: drop.color, blur: drop.blur } : {}),
          });
        } else {
          const curved = curvedShadow(element.style);
          setCurvedShadow(element.style, null);
          setShapeShadow(element.style, {
            ...DEFAULT_SHAPE_SHADOW,
            ...(curved ? { color: curved.color, blur: curved.blur } : {}),
          });
        }
      }, { label: value === 'Curved' ? 'Curved shadow' : 'Drop shadow' }));
  }

  /**
   * A curved shadow's controls: the toggle, the style, its colour, blur and
   * how far the corners lift.
   */
  private curvedShadowSection(
    section: { section: HTMLElement; content: HTMLElement },
    current: Array<ReturnType<typeof curvedShadow>>,
  ): HTMLElement {
    const enabled = commonValue(current.map((shadow) => shadow !== null));
    section.content.appendChild(mixedCheckboxField('Drop shadow', enabled, (on) =>
      this.store.updateSelected((element) => {
        if (element.type !== 'shape') return;
        setCurvedShadow(element.style, on ? curvedShadow(element.style) ?? { ...DEFAULT_CURVED_SHADOW } : null);
      }, { label: on ? 'Add curved shadow' : 'Remove shadow' })));
    section.content.appendChild(this.shadowStyleField('Curved'));
    const shadows = current.filter((shadow): shadow is NonNullable<typeof shadow> => shadow !== null);
    const change = (apply: (shadow: NonNullable<ReturnType<typeof curvedShadow>>) => void, label: string): void =>
      this.store.updateSelected((element) => {
        if (element.type !== 'shape') return;
        const next = { ...(curvedShadow(element.style) ?? DEFAULT_CURVED_SHADOW) };
        apply(next);
        setCurvedShadow(element.style, next);
      }, { label });
    const color = commonValue(shadows.map((shadow) => shadow.color));
    section.content.appendChild(colorField('Color', color ?? shadows[0].color, (value) => {
      if (value === null) {
        this.store.updateSelected((element) => { if (element.type === 'shape') setCurvedShadow(element.style, null); },
          { label: 'Remove shadow' });
      } else change((shadow) => { shadow.color = value; }, 'Change shadow color');
    }, { clear: { kind: 'none', label: 'No shadow' }, mixed: color === null }));
    const numbers = document.createElement('div');
    numbers.className = 'compact-field-row';
    numbers.appendChild(numberField('LIFT', commonValue(shadows.map((shadow) => shadow.lift)),
      (value) => change((shadow) => { shadow.lift = Math.max(0, value); }, 'Change shadow lift'), { unit: 'px' }));
    numbers.appendChild(numberField('BLUR', commonValue(shadows.map((shadow) => shadow.blur)),
      (value) => change((shadow) => { shadow.blur = Math.max(0, value); }, 'Change shadow blur'), { unit: 'px' }));
    section.content.appendChild(numbers);
    return section.section;
  }

  /**
   * Fill, border and corner radius of a text box: what makes a label in a
   * rectangle one object. The values are CSS on the box (see `shapeText.ts`).
   */
  private textBoxSection(el: Extract<SlideElement, { type: 'text' }>): HTMLElement {
    const section = optionSection('Box', 'text-box-options');
    const paint = textBoxPaint(el.style);
    const update = (apply: (style: Record<string, string>) => void, label: string): void =>
      this.store.updateSelected((element) => {
        if (element.type !== 'text') return;
        apply(element.style);
      }, { label });

    const colors = document.createElement('div');
    colors.className = 'compact-field-row';
    const fill = colorField('Fill', paint.fill, (value) =>
      update((style) => setTextBoxFill(style, value), value ? 'Change box fill' : 'Remove box fill'),
      { clear: { kind: 'none', label: 'No fill (transparent)' } },
    );
    fill.classList.add('field-color-stacked');
    colors.appendChild(fill);
    const stroke = colorField('Border', paint.border?.color ?? null, (value) =>
      update((style) => setTextBoxBorder(
        style,
        value ? { color: value, width: textBoxPaint(style).border?.width ?? 2 } : null,
      ), value ? 'Change box border' : 'Remove box border'),
      { clear: { kind: 'none', label: 'No border' } },
    );
    stroke.classList.add('field-color-stacked');
    colors.appendChild(stroke);
    section.content.appendChild(colors);

    const numbers = document.createElement('div');
    numbers.className = 'compact-field-row';
    numbers.appendChild(numberField('WIDTH', paint.border?.width ?? 0, (value) =>
      update((style) => {
        const border = textBoxPaint(style).border;
        setTextBoxBorder(style, value > 0
          ? { color: border?.color ?? '#111111', width: value } : null);
      }, 'Change box border width'),
      { unit: 'px' },
    ));
    // A round box (50%) has no pixel radius to show; typing one makes it a rounded rectangle.
    numbers.appendChild(numberField('RADIUS', paint.round ? null : paint.radius, (value) =>
      update((style) => setTextBoxRadius(style, Math.max(0, value)), 'Change box radius'),
      { unit: 'px' },
    ));
    section.content.appendChild(numbers);
    return section.section;
  }

  private multiShapeSection(
    shapes: Array<Extract<SlideElement, { type: 'shape' }>>,
  ): HTMLElement {
    const kind = shapes[0].shape;
    const wrap = group(kind === 'brace' ? 'Brace style' : 'Shape style');

    if (kind === 'brace') {
      // A brace is shaped by its point handle on the slide; it has no fill.
    } else {
      wrap.appendChild(colorField(
        'Fill',
        commonValue(shapes.map((shape) => shape.fill)) ?? shapes[0].fill,
        (value) => this.store.updateSelected((element) => {
          if (element.type === 'shape') element.fill = value;
        }),
        { clear: { kind: 'none', label: 'No fill (transparent)' } },
      ));
      wrap.appendChild(this.gradientFields(shapes));
    }

    wrap.appendChild(colorField(
      'Stroke',
      commonValue(shapes.map((shape) => shape.stroke)) ?? shapes[0].stroke,
      (value) => this.store.updateSelected((element) => {
        if (element.type === 'shape') element.stroke = value;
      }),
      { clear: { kind: 'none', label: 'No stroke' } },
    ));
    const numbers = document.createElement('div');
    numbers.className = 'field-grid';
    numbers.appendChild(numberField(
      'WIDTH',
      commonValue(shapes.map((shape) => shape.strokeWidth)),
      (value) => this.store.updateSelected((element) => {
        if (element.type === 'shape') element.strokeWidth = Math.max(0, value);
      }),
      { step: 0.5 },
    ));
    if (kind === 'rect' || kind === 'ellipse') {
      numbers.appendChild(numberField(
        'RADIUS',
        commonValue(shapes.map((shape) => shape.radius)),
        (value) => this.store.updateSelected((element) => {
          if (element.type === 'shape') element.radius = Math.max(0, value);
        }),
      ));
    }
    wrap.appendChild(numbers);
    return wrap;
  }

  private multiTextSection(
    texts: Array<Extract<SlideElement, { type: 'text' }>>,
  ): HTMLElement {
    const wrap = group('Text');
    const roles = texts.map((text) =>
      text.class.find((name) => /^role-(title|heading|body|caption|base)$/.test(name)) ?? 'none');
    wrap.appendChild(mixedSelectField(
      'Role', ['none', ...ROLE_ORDER.map((role) => `role-${role}`)],
      commonValue(roles),
      (value) => {
        const role = value === 'none' ? null : value.slice(5);
        const defaults = this.roleTypeDefaults(role);
        this.store.updateSelected((element) => {
          if (element.type !== 'text') return;
          applyTextRole(element, role, defaults);
        }, { label: role ? `Set role to ${role}` : 'Clear role' });
      },
    ));

    wrap.appendChild(mixedCheckboxField(
      'Size box to text',
      commonValue(texts.map((text) => Boolean(text.autoSize))),
      (on) => this.store.updateSelected((element) => {
        if (element.type === 'text') setTextAutoSize(element, on);
      }, { label: on ? 'Size box to text' : 'Stop sizing box to text' }),
    ));
    wrap.appendChild(mixedCheckboxField(
      'Auto-fit text to box',
      commonValue(texts.map((text) => Boolean(text.autoFit))),
      (on) => this.store.updateSelected((element) => {
        if (element.type === 'text') {
          element.autoFit = on;
          if (on && element.style['font-size']) {
            setWholeTextStyle(element, 'font-size', element.style['font-size']);
          }
        }
      }),
    ));
    wrap.appendChild(mixedCheckboxField(
      'Disable automatic line breaks',
      commonValue(texts.map(editableTextNoWrap)),
      (on) => this.store.updateSelected((element) => {
        if (element.type === 'text') setTextNoWrap(element, on);
      }),
    ));
    if (texts.some(editableTextNoWrap)) {
      wrap.appendChild(mixedSelectField(
        'Compress by', ['shrink', 'condense'],
        commonValue(texts.map((text) => text.noWrapMode ?? 'shrink')),
        (v) => this.store.updateSelected((element) => {
          if (element.type === 'text') element.noWrapMode = v as 'shrink' | 'condense';
        }),
      ));
    }

    const computedTypography = texts.map((text) => this.textComputedTypography?.(text.id));
    const families = commonValue(texts.map((text) => text.style['font-family'] ?? ''));
    const themeFamilies = sharedValue(computedTypography.map((value) => value?.fontFamily ?? null));
    const inheritedFamiliesDiffer = families === '' && themeFamilies.mixed;
    wrap.appendChild(fontFamilyField(
      'Font family', families ?? '',
      (value) => this.store.updateSelected((element) => {
        if (element.type !== 'text') return;
        setWholeTextStyle(element, 'font-family', value || null);
      }, { label: 'Change font family' }),
      {
        mixed: families === null || inheritedFamiliesDiffer,
        themeValue: families === '' && !themeFamilies.mixed
          ? themeFamilies.value ?? undefined
          : undefined,
        themeFamilies: this.deckThemeFamilies(),
      },
    ));

    const sizes = sharedValue(texts.map((text) => {
      const size = Number.parseFloat(text.style['font-size'] ?? '');
      return Number.isFinite(size) ? size : null;
    }));
    const themeSizes = sharedValue(computedTypography.map((value) => value?.fontSize ?? null));
    const inheritedSizesDiffer = sizes.value === null && themeSizes.mixed;
    const sizeField = optionalNumberField(
      'Font size', sizes.mixed || inheritedSizesDiffer ? null : sizes.value,
      (value) => this.store.updateSelected((element) => {
        if (element.type === 'text') {
          setWholeTextStyle(element, 'font-size', `${fontSizeValue(value)}px`);
        }
      }),
      () => this.store.updateSelected((element) => {
        if (element.type === 'text') setWholeTextStyle(element, 'font-size', null);
      }),
      'px',
      {
        min: 6,
        max: 400,
        maxFractionDigits: 1,
        themeValue: !sizes.mixed && sizes.value === null && !themeSizes.mixed
          ? themeSizes.value
          : null,
      },
    );
    if (sizes.mixed || inheritedSizesDiffer) sizeField.querySelector('input')!.placeholder = 'Mixed';
    if (this.editsLayoutMasters) lockSizeToTheme(sizeField);
    wrap.appendChild(sizeField);

    const weights = sharedValue(texts.map((text) => {
      const weight = Number.parseFloat(text.style['font-weight'] ?? '');
      return Number.isFinite(weight) ? weight : null;
    }));
    const themeWeights = sharedValue(computedTypography.map((value) => value?.fontWeight ?? null));
    const inheritedWeightsDiffer = weights.value === null && themeWeights.mixed;
    const weightField = optionalNumberField(
      'Font weight', weights.mixed || inheritedWeightsDiffer ? null : weights.value,
      (value) => this.store.updateSelected((element) => {
        if (element.type !== 'text') return;
        setWholeTextStyle(
          element,
          'font-weight',
          String(Math.max(1, Math.min(1000, value))),
        );
      }),
      () => this.store.updateSelected((element) => {
        if (element.type === 'text') setWholeTextStyle(element, 'font-weight', null);
      }),
      '',
      {
        min: 1,
        max: 1000,
        step: 25,
        themeValue: !weights.mixed && weights.value === null && !themeWeights.mixed
          ? themeWeights.value
          : null,
      },
    );
    if (weights.mixed || inheritedWeightsDiffer) weightField.querySelector('input')!.placeholder = 'Mixed';
    wrap.appendChild(weightField);

    wrap.appendChild(mixedSelectField(
      'List', ['None', 'Bulleted', 'Numbered'],
      commonValue(texts.map((text) => listStyleOfHtml(text.html))),
      (style) => this.store.updateSelected((element) => {
        if (element.type === 'text') element.html = applyListStyleToHtml(element.html, style as ListStyle);
      }),
    ));

    const markerStates = texts.map((text) => listMarkerColorState(text.html))
      .filter((state) => state.hasList);
    if (markerStates.length > 0) {
      const markerMixed = markerStates.some((state) => state.mixed)
        || !markerStates.every((state) => state.value === markerStates[0].value);
      const inherited = this.textPaintInfo(texts[0]).inheritedValue;
      wrap.appendChild(colorField(
        markerMixed ? 'Marker colour (mixed)' : 'Marker colour',
        markerMixed ? null : markerStates[0].value,
        (value) => this.store.updateSelected((element) => {
          if (element.type === 'text') element.html = setListMarkerColor(element.html, value);
        }, { label: value ? 'Change list marker colour' : 'Make list markers follow text colour' }),
        {
          inheritedValue: inherited,
          clear: { kind: 'css', label: 'Follow text colour' },
        },
      ));
    }

    const colors = commonValue(texts.map((text) => text.style.color ?? ''));
    const paint = this.textPaintInfo(texts[0]);
    wrap.appendChild(colorField(
      colors === null ? 'Colour (mixed)' : 'Colour',
      colors === null ? paint.value : (colors || paint.value),
      (value) => this.store.updateSelected((element) => {
        if (element.type !== 'text') return;
        setWholeTextColor(element, value);
      }),
      {
        inheritedValue: paint.inheritedValue,
        source: paint.source,
        clear: paint.clear,
      },
    ));
    wrap.appendChild(alignButtonsField(
      'Align',
      commonValue(texts.map((text) => text.align)),
      (value) => this.store.updateSelected((element) => {
        if (element.type === 'text') setWholeTextAlignment(element, value);
      }, { label: 'Change text alignment' }),
    ));
    wrap.appendChild(mixedSelectField(
      'Vertical', ['top', 'middle', 'bottom'],
      commonValue(texts.map((text) => text.valign)),
      (value) => this.store.updateSelected((element) => {
        if (element.type === 'text') element.valign = value as 'top';
      }),
    ));
    const spacings = sharedValue(texts.map((text) => text.paragraphSpacing ?? null));
    const themeSpacings = sharedValue(
      computedTypography.map((value) => value?.paragraphSpacing ?? null),
    );
    const spacingField = optionalNumberField(
      'Paragraph spacing', spacings.mixed ? null : spacings.value,
      (value) => this.store.updateSelected((element) => {
        if (element.type === 'text') setWholeTextParagraphSpacing(element, value);
      }),
      () => this.store.updateSelected((element) => {
        if (element.type === 'text') setWholeTextParagraphSpacing(element, null);
      }),
      'px',
      {
        min: 0,
        themeValue: !spacings.mixed && spacings.value === null && !themeSpacings.mixed
          ? themeSpacings.value
          : null,
      },
    );
    if (spacings.mixed) spacingField.querySelector('input')!.placeholder = 'Mixed';
    wrap.appendChild(spacingField);

    const lineHeights = sharedValue(texts.map((text) => boxLineSpacing(text)));
    const themeLineHeights = sharedValue(computedTypography.map((value) => value?.lineHeight ?? null));
    const lineSpacing = lineSpacingField(
      lineHeights.mixed ? null : lineHeights.value,
      (value) => this.store.updateSelected((element) => {
        if (element.type === 'text') setWholeTextLineHeight(element, value);
      }, { label: 'Change line spacing' }),
      () => this.store.updateSelected((element) => {
        if (element.type === 'text') setWholeTextLineHeight(element, null);
      }, { label: 'Use theme line spacing' }),
      !lineHeights.mixed && lineHeights.value === null && !themeLineHeights.mixed
        ? themeLineHeights.value
        : null,
    );
    if (lineHeights.mixed) lineSpacing.querySelector('input')!.placeholder = 'Mixed';
    wrap.appendChild(lineSpacing);
    return wrap;
  }

  private multiMediaSection(
    media: Array<Extract<SlideElement, { type: 'image' | 'video' }>>,
  ): HTMLElement {
    const kind = media[0].type;
    const wrap = group(kind === 'image' ? 'Image' : 'Video');
    if (kind === 'video') {
      const playback = optionSection('Playback', 'video-playback-options');
      const flags = document.createElement('div');
      flags.className = 'video-checkbox-grid';
      for (const key of ['autoplay', 'loop', 'muted', 'controls'] as const) {
        flags.appendChild(toggleSegment(mixedCheckboxField(
          VIDEO_FLAG_LABELS[key],
          commonValue(media.map((element) => element.type === 'video' && element[key])),
          (value) => this.store.updateSelected((element) => {
            if (element.type === 'video') element[key] = value;
          }),
        ), VIDEO_FLAG_SHORT[key]));
      }
      playback.content.appendChild(flags);
      playback.content.appendChild(this.videoSpeedField(
        media.filter((element): element is Extract<SlideElement, { type: 'video' }> => element.type === 'video'),
      ));
      // Real next to simulated, before next to after: one clock while presenting.
      const groups = media.map((element) => (element.type === 'video' ? element.syncGroup ?? null : null));
      const shared = groups[0] !== null && groups.every((group) => group === groups[0]);
      const sync = checkboxField('Play in sync', shared, (on) => {
        const group = `sync-${media[0].id}`;
        this.store.updateSelected((element) => {
          if (element.type !== 'video') return;
          if (on) {
            element.syncGroup = group;
          } else {
            delete element.syncGroup;
            delete element.syncLength;
          }
        });
      });
      sync.title = 'While presenting, these videos play, pause and loop together, '
        + 'each measured from its own in-point';
      playback.content.appendChild(sync);
      // A wipe offers the same choice in its own section, below.
      const elements = this.store.slide?.elements ?? [];
      if (shared && groups[0] && !wipeOfPair(elements, media.map((element) => element.id))) {
        playback.content.appendChild(this.syncLengthField(groups[0]));
      }
      wrap.appendChild(playback.section);
    }
    if (media.length === 2) wrap.appendChild(this.wipeArrangeSection(media));
    const masking = optionSection('Mask', 'media-masking-options', 'non-destructive');
    const maskSettings = document.createElement('div');
    maskSettings.className = 'media-mask-settings';
    maskSettings.append(
      numberField(
        'Corner radius',
        commonValue(media.map(editableMediaRadius)),
        (value) => this.store.updateSelected((element) => {
          if (element.type === 'image' || element.type === 'video') {
            setMediaRadius(element, value);
          }
        }),
        { unit: 'px' },
      ),
      mixedCheckboxField(
        'Circular mask',
        commonValue(media.map(editableCircularMask)),
        (on) => this.store.updateSelected((element) => {
          if (element.type === 'image' || element.type === 'video') {
            setMediaMask(element, on);
          }
        }),
      ),
    );
    masking.content.appendChild(maskSettings);
    masking.content.appendChild(mixedCheckboxField(
      'Keep aspect ratio',
      commonValue(media.map((element) => element.fit !== 'fill')),
      (value) => this.store.updateSelected((element) => {
        if (element.type === 'image' || element.type === 'video') {
          element.fit = value ? 'contain' : 'fill';
        }
      }),
    ));
    masking.content.appendChild(this.restoreAspectButton());
    wrap.appendChild(masking.section);

    const editableBorders = media.map(editableMediaBorder);
    const borderColors = commonValue(editableBorders.map((border) => border.color ?? ''));
    const border = optionSection('Border', 'media-border-options');
    border.content.appendChild(colorField(
      borderColors === null ? 'Color (mixed)' : 'Color',
      borderColors === null ? editableBorders[0].color : (borderColors || null),
      (value) => this.store.updateSelected((element) => {
        if (element.type === 'image' || element.type === 'video') {
          clearLegacyMediaBorder(element);
          element.borderColor = value;
          if (value === null) element.borderWidth = 0;
        }
      }),
      { clear: { kind: 'none', label: 'No border' } },
    ));
    border.content.appendChild(
      numberField('Width', commonValue(editableBorders.map((border) => border.width)), (value) =>
        this.store.updateSelected((element) => {
          if (element.type === 'image' || element.type === 'video') {
            clearLegacyMediaBorder(element);
            element.borderWidth = Math.max(0, value);
          }
        }), { unit: 'px' }),
    );
    wrap.appendChild(border.section);
    if (commonValue(media.map((element) => JSON.stringify(editableVisualEffects(element)))) !== null) {
      wrap.appendChild(this.mediaEffectsControls());
    } else {
      const effects = optionSection('Effects', 'media-effects-controls');
      effects.content.appendChild(
        hint('Effects differ across the selection. Clear or align them individually first.'),
      );
      wrap.appendChild(effects.section);
    }
    return wrap;
  }

  /**
   * Two pictures selected: stack them as a before/after wipe, or, when they
   * already are one, the wipe's own controls.
   */
  private wipeArrangeSection(media: CompareMedia[]): HTMLElement {
    const layers = wipeOfPair(this.store.slide?.elements ?? [], media.map((element) => element.id));
    if (layers) return this.wipeSection(layers.top);
    const section = optionSection('Compare', 'media-compare-options', 'before / after');
    const arrange = button('Arrange as wipe', () => {
      arrangeWipe(this.store, [media[0].id, media[1].id]);
    }, 'panel-action');
    arrange.title = media[0].type === 'video'
      ? 'Stack both videos in one box, playing in sync, split by a divider the presenter can drag'
      : 'Stack both pictures in one box, split by a divider the presenter can drag';
    section.content.appendChild(arrange);
    return section.section;
  }

  /** The wipe this picture is a layer of, top or beneath, if any. */
  private wipeControls(el: CompareMedia): HTMLElement | null {
    const layers = wipeLayers(this.store.slide?.elements ?? [], el);
    return layers ? this.wipeSection(layers.top) : null;
  }

  /**
   * How long sync group `group` runs when its clips differ in length:
   * Shortest / Hold last / Black (shared/compare.ts `SyncLength`).
   */
  private syncLengthField(group: string): HTMLElement {
    const members = this.store.slide?.elements.filter((element) =>
      element.type === 'video' && element.syncGroup === group) ?? [];
    const field = segmentedSelectField(
      'Length',
      [...SYNC_LENGTH_CHOICES],
      syncLengthOf(members),
      (value) => setSyncLength(this.store, group, value as SyncLength),
    );
    field.classList.add('sync-length-field');
    field.title = 'When the clips differ in length';
    return field;
  }

  private wipeSection(top: CompareMedia): HTMLElement {
    const section = optionSection('Wipe', 'media-compare-options', 'before / after');
    section.content.appendChild(opacityField(
      top.wipe ?? DEFAULT_WIPE,
      () => {
        this.continuousEdit = true;
        this.store.beginTransaction('Move wipe divider');
      },
      (value) => setWipe(this.store, top.id, value),
      () => {
        this.store.endTransaction();
        this.continuousEdit = false;
      },
      'Divider',
    ));
    // Two clips: how long the pair runs when one is shorter.
    const under = wipeLayers(this.store.slide?.elements ?? [], top)?.under;
    if (top.type === 'video' && top.syncGroup && under?.type === 'video' && under.syncGroup === top.syncGroup) {
      section.content.appendChild(this.syncLengthField(top.syncGroup));
    }
    const off = button('Turn off wipe', () => clearWipe(this.store, top.id), 'panel-action');
    off.title = 'Show both layers whole again; they stay stacked in place';
    section.content.appendChild(off);
    return section.section;
  }

  /** Trim for a sound: the same in/out handles as a video's, without the frame preview. */
  private audioTrimSection(el: Extract<SlideElement, { type: 'audio' }>): HTMLElement {
    const trim = optionSection('Trim', 'video-trim-options');
    const wrap = trim.content;
    const duration = this.durations.get(el.id) ?? null;
    if (duration === null) {
      if (!isPendingSrc(el.src)) {
        void window.api.probeAsset(el.src).then((info) => {
          if (info.duration && info.duration > 0) {
            this.durations.set(el.id, info.duration);
            this.render();
          }
        });
      }
      wrap.appendChild(hint(isPendingSrc(el.src) ? 'Still uploading…' : 'Reading clip length…'));
      return trim.section;
    }
    const end = el.end ?? duration;
    const readout = trim.caption;
    readout.hidden = false;
    const setReadout = (from: number, to: number) => {
      readout.textContent = `${from.toFixed(2)} – ${to.toFixed(2)} s of ${duration.toFixed(2)}`;
    };
    setReadout(el.start, end);
    const range = trimRangeSlider(el.start, end, duration, (_edge, _v, start, stop) => setReadout(start, stop),
      (start, stop) => this.store.updateSelected((e) => {
        if (e.type !== 'audio') return;
        e.start = Math.max(0, Math.min(start, stop - 0.05));
        e.end = stop >= duration - 0.01 ? null : stop;
      }, { label: 'Trim audio' }));
    wrap.appendChild(range);
    const reset = button('Reset trim', () => this.store.updateSelected((e) => {
      if (e.type !== 'audio') return;
      e.start = 0;
      e.end = null;
    }, { label: 'Reset audio trim' }), 'ghost trim-reset');
    reset.disabled = el.start === 0 && el.end === null;
    wrap.appendChild(reset);
    return trim.section;
  }

  private typeSection(el: SlideElement): HTMLElement | null {
    switch (el.type) {
      case 'audio': {
        const wrap = typeSections();
        const look = optionSection('Audio', 'audio-display-options');
        look.content.appendChild(segmentedSelectField('Show', [
          { value: 'waveform', title: 'Waveform with a play button', text: 'Waveform' },
          { value: 'icon', title: 'Speaker icon, as in Keynote and PowerPoint', text: 'Icon' },
        ], el.display, (value) => this.store.updateSelected((e) => {
          if (e.type !== 'audio' || e.display === value) return;
          const display = value as AudioDisplay;
          // Each look has its own natural shape: keep the centre, take its box.
          const box = AUDIO_BOX[display];
          e.x = Math.round(e.x + (e.w - box.w) / 2);
          e.y = Math.round(e.y + (e.h - box.h) / 2);
          e.w = box.w;
          e.h = box.h;
          e.display = display;
        }, { label: value === 'icon' ? 'Show sound as an icon' : 'Show sound as a waveform' })));
        const color = colorField('Color', el.color ?? null, (value) => this.store.updateSelected((e) => {
          if (e.type !== 'audio') return;
          if (value) e.color = value;
          else delete e.color;
        }, { label: 'Change audio colour' }), { clear: { kind: 'none', label: 'Default blue' } });
        look.content.appendChild(color);
        wrap.appendChild(look.section);

        const playback = optionSection('Playback', 'video-playback-options');
        const play = document.createElement('button');
        play.className = 'panel-action video-preview-toggle';
        const setLabel = (playing: boolean) => {
          play.textContent = playing ? '❚❚ Pause preview' : '▶ Play preview';
          play.title = playing ? 'Stop listening' : 'Listen to the clip';
        };
        setLabel(false);
        play.disabled = isPendingSrc(el.src);
        play.addEventListener('click', () => setLabel(this.onTogglePlay?.(el.id) ?? false));
        playback.content.appendChild(play);
        const flags = document.createElement('div');
        flags.className = 'video-checkbox-grid';
        for (const key of ['controls', 'autoplay', 'loop'] as const) {
          flags.appendChild(toggleSegment(
            checkboxField(AUDIO_FLAG_LABELS[key], el[key], (v) => this.store.updateSelected((e) => {
              if (e.type === 'audio') e[key] = v;
            })),
            VIDEO_FLAG_SHORT[key],
          ));
        }
        playback.content.appendChild(flags);
        playback.content.appendChild(this.videoSpeedField([el]));
        if (!el.controls && el.display === 'icon') {
          playback.content.appendChild(hint('Hidden while presenting: only its builds play it.'));
        }
        wrap.appendChild(playback.section);
        wrap.appendChild(this.audioTrimSection(el));
        return wrap;
      }

      case 'video': {
        const wrap = typeSections();

        const playback = optionSection('Playback', 'video-playback-options');

        // Preview in place. Double-clicking the video on the canvas does the
        // same thing; this is the discoverable version.
        const play = document.createElement('button');
        play.className = 'panel-action video-preview-toggle';
        const setLabel = (playing: boolean) => {
          play.textContent = playing ? '❚❚ Pause preview' : '▶ Play preview';
          play.title = playing ? 'Pause the preview on the canvas' : 'Play the clip on the canvas';
        };
        setLabel(false);
        play.addEventListener('click', () => {
          setLabel(this.onTogglePlay?.(el.id) ?? false);
        });
        playback.content.appendChild(play);

        // Four independent on/off states read as one toggle strip, the same
        // idiom as Bold / Italic / Underline.
        const flags = document.createElement('div');
        flags.className = 'video-checkbox-grid';
        for (const key of ['autoplay', 'loop', 'muted', 'controls'] as const) {
          flags.appendChild(toggleSegment(
            checkboxField(VIDEO_FLAG_LABELS[key], el[key], (v) =>
              this.store.updateSelected((e) => {
                if (e.type === 'video') e[key] = v;
              }),
            ),
            VIDEO_FLAG_SHORT[key],
          ));
        }
        playback.content.appendChild(flags);
        playback.content.appendChild(this.videoSpeedField([el]));
        if (el.syncGroup) {
          const partners = this.store.slide?.elements.filter((other) =>
            other.id !== el.id && other.type === 'video' && other.syncGroup === el.syncGroup).length ?? 0;
          const note = document.createElement('div');
          note.className = 'insp-hint';
          note.textContent = partners > 0
            ? `Plays in sync with ${partners} other video${partners === 1 ? '' : 's'}`
            : 'In a sync group with no other video on this slide';
          const unsync = button('Unsync', () => this.store.updateSelected((e) => {
            if (e.type !== 'video') return;
            delete e.syncGroup;
            delete e.syncLength;
          }), 'panel-action');
          playback.content.append(note, unsync);
          // A layer of a wipe has the choice in the Wipe section instead.
          if (partners > 0 && !wipeLayers(this.store.slide?.elements ?? [], el)?.under) {
            playback.content.appendChild(this.syncLengthField(el.syncGroup));
          }
        }
        wrap.appendChild(playback.section);
        const videoWipe = this.wipeControls(el);
        if (videoWipe) wrap.appendChild(videoWipe);

        // Trim is about time, like playback, so it sits beside it rather than
        // after the mask and border sections.
        wrap.append(...this.trimSection(el));
        wrap.appendChild(this.mediaMaskControls(el.id));
        wrap.appendChild(this.mediaBorderControls());
        wrap.appendChild(this.mediaEffectsControls());

        // Last resort: the destructive ffmpeg editor. Writes a new file and
        // relinks — for when the non-destructive CSS path is not enough.
        // Desktop only: shells that can't spawn ffmpeg leave onTrimRequest unset.
        if (this.onTrimRequest) {
          const request = this.onTrimRequest;
          const advanced = optionSection('Advanced', 'media-advanced-options');
          const edit = button('Edit w/ ffmpeg…', () => request(el), 'panel-action');
          edit.title = 'Re-encodes to a new file; the original is kept';
          advanced.content.appendChild(edit);
          wrap.appendChild(advanced.section);
        }
        return wrap;
      }

      case 'image': {
        const wrap = typeSections();
        if (/\.pdf(?:$|[?#])/i.test(el.src) && !isPendingSrc(el.src)) wrap.appendChild(this.pdfPageControls(el));
        const imageWipe = this.wipeControls(el);
        if (imageWipe) wrap.appendChild(imageWipe);
        wrap.appendChild(this.mediaMaskControls(el.id));
        wrap.appendChild(this.mediaBorderControls());
        wrap.appendChild(this.mediaEffectsControls());
        // PDF is rendered by Chromium's document viewer rather than an image
        // decoder, so it cannot be used as a canvas source here.
        if (this.onRasterRequest && !/\.pdf(?:$|[?#])/i.test(el.src)) {
          const request = this.onRasterRequest;
          const advanced = optionSection('Advanced', 'media-advanced-options');
          const edit = button('Rasterize & paint…', () => request(el), 'panel-action');
          edit.title = 'Paints pixels into a new PNG; the original is kept';
          advanced.content.appendChild(edit);
          wrap.appendChild(advanced.section);
        }
        return wrap;
      }

      case 'text': {
        const wrap = typeSections();
        const typography = optionSection('Typography', 'text-typography-options');
        const layout = optionSection('Paragraph', 'text-layout-options');

        if (el.table) {
          layout.caption.textContent = 'rows fit their contents';
          layout.caption.hidden = false;
          layout.caption.title =
            'Table rows automatically fit their contents. Drag the outer handles or blue column dividers to resize.';
        } else {
          layout.content.appendChild(checkboxField('Size box to text', Boolean(el.autoSize), (on) =>
            this.store.updateSelected((target) => {
              if (target.type === 'text') setTextAutoSize(target, on);
            }, { label: on ? 'Size box to text' : 'Stop sizing box to text' }),
          ));
          layout.content.appendChild(checkboxField('Auto-fit text to box', Boolean(el.autoFit), (on) =>
            this.store.updateSelected((target) => {
              if (target.type === 'text') {
                target.autoFit = on;
                if (on && target.style['font-size']) {
                  setWholeTextStyle(target, 'font-size', target.style['font-size']);
                }
              }
            }, { label: on ? 'Enable text auto-fit' : 'Disable text auto-fit' }),
          ));
          layout.content.appendChild(checkboxField('Disable automatic line breaks', editableTextNoWrap(el), (on) =>
            this.store.updateSelected((target) => {
              if (target.type === 'text') setTextNoWrap(target, on);
            }, { label: on ? 'Disable automatic line breaks' : 'Enable automatic line breaks' }),
          ));
        }

        if (!el.table && editableTextNoWrap(el)) {
          layout.content.appendChild(selectField(
            'Compress by', ['shrink', 'condense'], el.noWrapMode ?? 'shrink',
            (v) => this.store.updateSelected((target) => {
              if (target.type === 'text') target.noWrapMode = v as 'shrink' | 'condense';
            }, { label: 'Change no-wrap compression' }),
          ));
        }

        const computedTypography = this.textComputedTypography?.(el.id);
        // A character selection (or a selected cell) reads its own typography.
        // The box declaration is what those characters inherit when they
        // declare nothing themselves, so letting it win here would report a
        // size the selection does not have — and every edit would then be
        // computed from, and snap back to, the box's number.
        const scoped = this.textStyleTargetsSelection?.() ?? false;
        const authoredFamily = scoped ? '' : el.style['font-family'] ?? '';
        const displayedFamily = authoredFamily
          || (computedTypography?.fontFamilyExplicit ? computedTypography.fontFamily ?? '' : '');
        typography.content.appendChild(fontFamilyField(
          'Font family', displayedFamily,
          (value) => {
            if (this.onApplyTextSelectionFontFamily?.(value)) return;
            this.store.updateSelected((target) => {
              if (target.type !== 'text') return;
              setWholeTextStyle(target, 'font-family', value || null);
            }, { label: 'Change font family' });
          },
          {
            themeValue: displayedFamily ? undefined : computedTypography?.fontFamily ?? undefined,
            themeFamilies: this.deckThemeFamilies(),
          },
        ));

        const authoredSize = scoped
          ? null
          : Number.parseFloat(el.style['font-size'] ?? '') || null;
        const displayedSize = authoredSize
          ?? (computedTypography?.fontSizeExplicit ? computedTypography.fontSize : null);
        const authoredWeight = scoped
          ? null
          : Number.parseFloat(el.style['font-weight'] ?? '') || null;
        const displayedWeight = authoredWeight
          ?? (computedTypography?.fontWeightExplicit ? computedTypography.fontWeight : null);
        const fontMetrics = document.createElement('div');
        fontMetrics.className = 'compact-field-row font-metrics-row';
        const fontSizeField = optionalNumberField(
          'Font size',
          displayedSize,
          (value) => {
            const normalized = fontSizeValue(value);
            const size = `${normalized}px`;
            if (this.onApplyTextSelectionFontSize?.(normalized)) return;
            this.store.updateSelected((target) => {
              if (target.type === 'text') setWholeTextStyle(target, 'font-size', size);
            }, { label: 'Change font size' });
          },
          () => {
            if (this.onApplyTableCellTextStyle?.('fontSize', null)) return;
            this.store.updateSelected((target) => {
              if (target.type === 'text') setWholeTextStyle(target, 'font-size', null);
            }, { label: 'Use theme font size' });
          },
          'px',
          {
            min: 6,
            max: 400,
            themeValue: displayedSize === null ? computedTypography?.fontSize ?? null : null,
            maxFractionDigits: 1,
          },
        );
        const ceilingSize = displayedSize ?? computedTypography?.fontSize ?? null;
        const fittedSize = computedTypography?.fittedFontSize ?? null;
        if (
          ceilingSize !== null && fittedSize !== null
          && !computedTypography?.fontSizeExplicit
          && fittedSize < ceilingSize - 0.05
        ) {
          const status = document.createElement('span');
          status.className = 'auto-fit-value';
          status.textContent = `Fitted to ${formatNumber(fittedSize, 1)} px`;
          status.title = `Auto-fit reduced the displayed text from ${formatNumber(ceilingSize, 1)} px to ${formatNumber(fittedSize, 1)} px to fit this box.`;
          fontSizeField.appendChild(status);
        }
        fontMetrics.appendChild(fontSizeField);
        if (this.editsLayoutMasters) lockSizeToTheme(fontSizeField);
        fontMetrics.appendChild(optionalNumberField(
          'Font weight',
          displayedWeight,
          (value) => {
            const weight = String(Math.max(1, Math.min(1000, value)));
            if (this.onApplyTextSelectionWeight?.(Number(weight))) return;
            this.store.updateSelected((target) => {
              if (target.type === 'text') setWholeTextStyle(target, 'font-weight', weight);
            }, { label: 'Change font weight' });
          },
          () => {
            if (this.onApplyTableCellTextStyle?.('fontWeight', null)) return;
            this.store.updateSelected((target) => {
              if (target.type === 'text') setWholeTextStyle(target, 'font-weight', null);
            }, { label: 'Use theme font weight' });
          },
          '',
          {
            min: 1,
            max: 1000,
            step: 25,
            themeValue: displayedWeight === null ? computedTypography?.fontWeight ?? null : null,
          },
        ));
        typography.content.appendChild(fontMetrics);

        // Shown whether or not a live edit is open: with a caret/selection the
        // buttons format the selected characters, and with the box merely
        // selected they fall through to the whole-box toggle below.
        {
          const editing = this.editingText?.() ?? false;
          const selectionStyle = document.createElement('div');
          selectionStyle.className = 'text-selection-style field';
          const styleLabel = document.createElement('span');
          styleLabel.textContent = 'Style';
          selectionStyle.appendChild(styleLabel);
          const formatButtons = document.createElement('div');
          formatButtons.className = 'button-row text-format-buttons';
          for (const [format, label, title] of [
            ['bold', 'B', 'Bold (Cmd/Ctrl+B)'],
            ['italic', 'I', 'Italic (Cmd/Ctrl+I)'],
            ['underline', 'U', 'Underline (Cmd/Ctrl+U)'],
            ['strikethrough', 'S', 'Strikethrough (Cmd/Ctrl+Shift+X)'],
            ['superscript', 'x²', 'Superscript (Cmd/Ctrl+Shift+=)'],
            ['subscript', 'x₂', 'Subscript (Cmd/Ctrl+Shift+-)'],
          ] as const) {
            const choice = button(label, () => {
              if (this.onToggleTextSelectionFormat?.(format)) return;
              // A baseline shift describes a run, never a whole block, so
              // there is no box-level fallback to fall through to.
              if (isBaselineFormat(format)) return;
              const active = wholeTextFormatState(el, format, computedTypography?.fontWeight ?? null);
              this.store.updateSelected((target) => {
                if (target.type === 'text') setWholeTextFormat(target, format, !active);
              }, { label: `${active ? 'Remove' : 'Apply'} ${format}` });
            });
            choice.classList.add(`text-format-${format}`);
            choice.title = title;
            choice.setAttribute('aria-label', title);
            choice.setAttribute(
              'aria-pressed',
              String(
                editing
                  ? this.textSelectionFormatState?.(format) ?? false
                  : !isBaselineFormat(format)
                    && wholeTextFormatState(el, format, computedTypography?.fontWeight ?? null),
              ),
            );
            if (!editing && isBaselineFormat(format)) {
              // Raised/lowered describes a run, so it needs a caret to act on.
              choice.disabled = true;
              choice.title = `${title} — select characters in the text first`;
            }
            choice.addEventListener('pointerdown', (event) => event.preventDefault());
            formatButtons.appendChild(choice);
          }
          selectionStyle.appendChild(formatButtons);
          typography.content.appendChild(selectionStyle);
        }

        // Semantic role, orthogonal to the free-form class field: the role is
        // what "Cast fonts" and theme.css target, so restyling the deck later
        // lands on the right elements.
        const carried = el.class.find((name) => ROLE_CLASS.test(name)) ?? '';
        const legacy = carried && !ROLE_ORDER.includes(carried.slice(5) as ThemeTypeRole)
          ? [[carried, ROLE_LABELS[carried.slice(5) as ThemeTypeRole]] as [string, string]]
          : [];
        const ROLES: Array<[string, string]> = [
          ...ROLE_ORDER.map((role): [string, string] => [`role-${role}`, ROLE_LABELS[role]]),
          ...legacy,
          ['', 'None'],
        ];
        const current = carried;
        const roleSelect = document.createElement('label');
        roleSelect.className = 'field';
        const roleSpan = document.createElement('span');
        roleSpan.textContent = 'Role';
        const roleDrop = document.createElement('select');
        // InDesign's convention: a "+" after the role says the author changed
        // something on this box that the role no longer decides.
        const overridden = textOverrides(el);
        for (const [value, label] of ROLES) {
          const opt = document.createElement('option');
          opt.value = value;
          opt.textContent = value && value === current && overridden.length > 0 ? `${label}+` : label;
          roleDrop.appendChild(opt);
        }
        roleDrop.value = current;
        if (overridden.length > 0) {
          roleDrop.title = `Customised on this box: ${overridden.join(', ')}. `
            + 'The theme changes everything else; Follow theme clears these too.';
        }
        roleDrop.addEventListener('change', () => {
          const role = roleDrop.value ? roleDrop.value.slice(5) : null;
          const defaults = this.roleTypeDefaults(role);
          this.store.updateSelected((e) => {
            if (e.type !== 'text') return;
            applyTextRole(e, role, defaults);
          }, { label: role ? `Set role to ${role}` : 'Clear role' });
        });
        roleSelect.append(roleSpan, roleDrop);
        roleSelect.classList.add('text-role');
        typography.content.prepend(roleSelect);

        // One click to drop every customisation (and any pinned copy or
        // importer class with it), so the theme decides all of the box's type
        // again: the "+" comes off. Always in the same place, idle only while
        // the theme already decides everything, like Reset to layout position
        // under Geometry. A pinned copy is no "+" -- the author did not choose
        // it -- but it still keeps the box from looking like the theme.
        {
          const followRow = document.createElement('div');
          followRow.className = 'follow-theme-row';
          const follow = document.createElement('button');
          follow.type = 'button';
          follow.className = 'follow-theme-button';
          follow.textContent = 'Reset to theme';
          follow.disabled = !hasOwnTextType(el);
          follow.title = follow.disabled
            ? 'This box has no customisations; the theme decides its type'
            : 'Remove this box’s own type so the theme decides its face, size, weight and colour';
          const id = el.id;
          const previewFollow = () => {
            if (follow.disabled) return;
            const slide = this.store.slide;
            if (!slide || !this.onPreviewSlide) return;
            const shown = structuredClone(slide);
            const target = shown.elements.find((candidate) => candidate.id === id);
            if (target?.type === 'text') followThemeOnText(target);
            this.onPreviewSlide(shown, 'Reset to theme');
          };
          const clearPreview = () => this.onPreviewSlide?.(null, '');
          follow.addEventListener('mouseenter', previewFollow);
          follow.addEventListener('focus', previewFollow);
          follow.addEventListener('mouseleave', clearPreview);
          follow.addEventListener('blur', clearPreview);
          follow.addEventListener('click', () => {
            clearPreview();
            this.store.updateSelected((target) => {
              if (target.type === 'text') followThemeOnText(target);
            }, { label: 'Reset to theme' });
          });
          followRow.appendChild(follow);
          roleSelect.after(followRow);
        }

        // One mutually-exclusive list style control. When a live selection is
        // inside a list, the canvas transforms that entire list in place.
        const selectedListStyle = this.textSelectionListStyle?.();
        const listStyle = segmentedSelectField(
          'List',
          [
            { value: 'None', title: 'No list', icon: LIST_GLYPHS.None },
            { value: 'Bulleted', title: 'Bulleted list', icon: LIST_GLYPHS.Bulleted },
            { value: 'Numbered', title: 'Numbered list', icon: LIST_GLYPHS.Numbered },
          ],
          selectedListStyle ?? listStyleOfHtml(el.html),
          (style) => {
            // The control is disabled for a table (below). A change that
            // reaches it anyway — automation, a click racing the disable —
            // must not fall through to the model rewrite, which would wrap
            // the table in a list.
            if (/<table\b/i.test(el.html)) return;
            if (this.onApplyTextSelectionListStyle?.(style as ListStyle)) return;
            this.store.updateSelected((e) => {
              if (e.type === 'text') e.html = applyListStyleToHtml(e.html, style as ListStyle);
            }, { label: `Change list style to ${style.toLowerCase()}` });
          },
        );
        listStyle.classList.add('text-list-style');
        if (/<table\b/i.test(el.html)) {
          const select = listStyle.querySelector('select');
          if (select) {
            select.disabled = true;
            select.title = 'List styles do not apply to tables';
          }
          for (const choice of listStyle.querySelectorAll('button')) choice.disabled = true;
        }
        const listRow = document.createElement('div');
        listRow.className = 'text-list-row';
        listRow.appendChild(listStyle);
        layout.content.appendChild(listRow);

        // The marker swatch sits beside List so it does not shift the layout
        // when a list is switched on.
        const authoredMarker = listMarkerColorState(el.html);
        if (authoredMarker.hasList) {
          const marker = this.textSelectionMarkerColor?.() ?? authoredMarker;
          listRow.appendChild(colorField(
            marker.mixed ? 'Marker colour (mixed)' : 'Marker colour',
            marker.value,
            (value) => {
              if (this.onApplyTextSelectionMarkerColor?.(value)) return;
              this.store.updateSelected((target) => {
                if (target.type === 'text') {
                  target.html = setListMarkerColor(target.html, value);
                }
              }, { label: value ? 'Change list marker colour' : 'Make list markers follow text colour' });
            },
            {
              inheritedValue: this.textPaintInfo(el).inheritedValue,
              clear: { kind: 'css', label: 'Follow text colour' },
            },
          ));
          listRow.lastElementChild?.classList.add('field-color-stacked');
        }

        // Indent acts on lines, so like superscript it needs a caret: a list
        // item moves a level (as Tab does), any other paragraph steps in.
        {
          const editing = this.editingText?.() ?? false;
          const table = /<table\b/i.test(el.html);
          const indentRow = document.createElement('div');
          indentRow.className = 'text-list-row text-indent-row';
          const indent = document.createElement('div');
          indent.className = 'field text-indent';
          const indentLabel = document.createElement('span');
          indentLabel.textContent = 'Indent';
          const strip = document.createElement('div');
          strip.className = 'segmented-buttons';
          strip.setAttribute('role', 'group');
          for (const [direction, title] of [
            ['out', 'Outdent (Cmd/Ctrl+[)'],
            ['in', 'Indent (Cmd/Ctrl+])'],
          ] as const) {
            const choice = document.createElement('button');
            choice.type = 'button';
            choice.className = 'segment-button';
            choice.dataset.direction = direction;
            choice.title = !editing
              ? `${title} — place the caret in the text first`
              : table ? 'Indent does not apply to tables' : title;
            choice.setAttribute('aria-label', title);
            choice.disabled = !editing || table;
            choice.appendChild(inlineGlyph(INDENT_GLYPHS[direction]));
            // Keep the caret: a focus change would end the edit first.
            choice.addEventListener('pointerdown', (event) => event.preventDefault());
            choice.addEventListener('click', () => this.onShiftTextIndent?.(direction));
            strip.appendChild(choice);
          }
          indent.append(indentLabel, strip);
          indentRow.appendChild(indent);
          layout.content.appendChild(indentRow);
        }

        if (/<table\b/i.test(el.html)) {
          const table = optionSection('Table', 'text-table-options');
          const selected = this.tableSelection?.();
          if (!selected || selected.elementId !== el.id) {
            table.caption.textContent = 'double-click to select cells';
            table.caption.hidden = false;
            table.caption.title =
              'Double-click the table, then drag horizontally, vertically, or diagonally across cells.';
          } else {
            const rowStart = Math.min(selected.row, selected.rowEnd) + 1;
            const rowEnd = Math.max(selected.row, selected.rowEnd) + 1;
            const columnStart = Math.min(selected.column, selected.columnEnd) + 1;
            const columnEnd = Math.max(selected.column, selected.columnEnd) + 1;
            const location = selected.mode === 'cell'
              ? `Row ${rowStart}, column ${columnStart}`
              : selected.mode === 'row'
                ? `Row ${rowStart}, columns ${columnStart}–${columnEnd}`
                : selected.mode === 'column'
                  ? `Column ${columnStart}, rows ${rowStart}–${rowEnd}`
                  : `Rows ${rowStart}–${rowEnd}, columns ${columnStart}–${columnEnd}`;
            table.caption.textContent = location;
            table.caption.hidden = false;
            table.caption.title = 'Drag to select a rectangular range';
            table.content.appendChild(colorField(
              'Cell fill', null,
              (value) => this.onApplyTableCellColor?.('backgroundColor', value),
              { clear: { kind: 'none', label: 'No fill' } },
            ));
            table.content.appendChild(colorField(
              'Cell text', null,
              (value) => this.onApplyTableCellColor?.('color', value),
              { clear: { kind: 'none', label: 'Inherited text colour' } },
            ));
            const borderSettings = this.tableBorderSettings?.() ?? {
              color: '#000000', width: 1, drawing: false,
            };
            const borderPaint = document.createElement('div');
            borderPaint.className = 'compact-field-row table-border-paint';
            borderPaint.append(
              colorField('Border color', borderSettings.color, (value) =>
                this.onSetTableBorderColor?.(value ?? '#000000')),
              numberField('Border width', borderSettings.width, (value) =>
                this.onSetTableBorderWidth?.(value), { step: 0.25 }),
            );
            table.content.appendChild(borderPaint);
            const borders = document.createElement('div');
            borders.className = 'button-row table-border-buttons';
            borders.append(
              button('No borders', () => this.onApplyTableBorderPreset?.('none')),
              button('Vertical borders', () => this.onApplyTableBorderPreset?.('vertical')),
              button('Horizontal borders', () => this.onApplyTableBorderPreset?.('horizontal')),
            );
            const draw = button('Draw borders', () =>
              this.onSetTableBorderDrawing?.(!borderSettings.drawing));
            draw.setAttribute('aria-pressed', String(borderSettings.drawing));
            borders.appendChild(draw);
            table.content.appendChild(borders);
            const columns = document.createElement('div');
            columns.className = 'button-row table-column-buttons';
            columns.append(
              button('Insert before', () => this.onInsertTableColumn?.(false)),
              button('Insert after', () => this.onInsertTableColumn?.(true)),
            );
            const remove = button('Delete column', () => this.onDeleteTableColumn?.());
            remove.classList.add('danger');
            (remove as HTMLButtonElement).disabled = selected.columns <= 1;
            columns.appendChild(remove);
            table.content.appendChild(columns);
            const rows = document.createElement('div');
            rows.className = 'button-row table-row-buttons';
            rows.append(
              button('Insert row above', () => this.onInsertTableRow?.(false)),
              button('Insert row below', () => this.onInsertTableRow?.(true)),
            );
            const removeRows = button('Delete row', () => this.onDeleteTableRow?.());
            removeRows.classList.add('danger');
            // Deleting every row would leave no table: at least one stays.
            (removeRows as HTMLButtonElement).disabled = rowEnd - rowStart + 1 >= selected.rows;
            rows.appendChild(removeRows);
            table.content.appendChild(rows);
          }
          // Table actions operate on the cell selection owned by the live
          // contenteditable. None of these buttons needs focus; keeping the
          // pointer-down on the canvas prevents a null-relatedTarget blur from
          // ending the edit and clearing that selection before click.
          table.content.addEventListener('pointerdown', (event) => {
            if (event.target instanceof Element && event.target.closest('button')) {
              event.preventDefault();
            }
          });
          layout.content.appendChild(table.section);
        }

        // Colour shares the row with the style buttons: both act on the
        // same run of characters, and the swatch was floating alone in an
        // otherwise empty row.
        const paint = this.textPaintInfo(el);
        const colour = colorField(
          'Colour',
          paint.value,
          (v) => {
            if (this.onApplyTextSelectionColor?.(v)) return;
            this.store.updateSelected((e) => {
              if (e.type === 'text') setWholeTextColor(e, v);
            });
          },
          {
            inheritedValue: paint.inheritedValue,
            source: paint.source,
            clear: paint.clear,
          },
        );
        colour.classList.add('field-color-stacked');
        const styleRow = typography.content.querySelector('.text-selection-style');
        if (styleRow) {
          const row = document.createElement('div');
          row.className = 'text-style-row';
          styleRow.replaceWith(row);
          row.append(styleRow, colour);
        } else {
          typography.content.appendChild(colour);
        }
        const alignment = document.createElement('div');
        alignment.className = 'compact-field-row';
        alignment.appendChild(
          alignButtonsField('Align', el.align, (v) =>
            this.onApplyTextSelectionAlignment?.(v) || this.store.updateSelected((e) => {
              if (e.type === 'text') setWholeTextAlignment(e, v);
            }, { label: 'Change text alignment' }),
          ),
        );
        alignment.appendChild(
          segmentedSelectField(
            'Vertical',
            [
              { value: 'top', title: 'Align top', icon: VALIGN_GLYPHS.top },
              { value: 'middle', title: 'Align middle', icon: VALIGN_GLYPHS.middle },
              { value: 'bottom', title: 'Align bottom', icon: VALIGN_GLYPHS.bottom },
            ],
            el.valign,
            (v) =>
              this.onApplyTableCellTextStyle?.('verticalAlign', v) || this.store.updateSelected((e) => {
                if (e.type === 'text') e.valign = v as 'top';
              }),
          ),
        );
        layout.content.appendChild(alignment);
        // Paragraphs that disagree show nothing, so whatever is typed applies
        // to all of them; a number shown there would be one paragraph's, and
        // typing that same number would change nothing.
        const selectedParagraphSpacing = this.textSelectionParagraphSpacing?.() ?? null;
        const shownParagraphSpacing = selectedParagraphSpacing?.mixed
          ? null
          : selectedParagraphSpacing?.value ?? el.paragraphSpacing ?? null;
        const paragraphSpacingField = optionalNumberField(
          'Paragraph spacing',
          shownParagraphSpacing,
          (value) => {
            const spacing = Math.max(0, value);
            if (this.onApplyTextSelectionParagraphSpacing?.(spacing)) return;
            this.store.updateSelected((e) => {
              if (e.type === 'text') setWholeTextParagraphSpacing(e, spacing);
            }, { label: 'Change paragraph spacing' });
          },
          () => {
            if (this.onApplyTextSelectionParagraphSpacing?.(null)) return;
            this.store.updateSelected((e) => {
              if (e.type === 'text') setWholeTextParagraphSpacing(e, null);
            }, { label: 'Use theme paragraph spacing' });
          },
          'px',
          {
            min: 0,
            themeValue: shownParagraphSpacing === null && !selectedParagraphSpacing?.mixed
              ? computedTypography?.paragraphSpacing ?? null
              : null,
          },
        );
        if (selectedParagraphSpacing?.mixed) {
          paragraphSpacingField.querySelector('input')!.placeholder = 'Mixed';
        }
        layout.content.appendChild(paragraphSpacingField);
        // Editing with a selection, the control is the selected paragraphs'
        // spacing (as Paragraph spacing is); otherwise the box's.
        const selectedLineHeight = this.textSelectionLineHeight?.() ?? null;
        const shownLineHeight = selectedLineHeight?.mixed
          ? null
          : selectedLineHeight?.value ?? boxLineSpacing(el);
        const lineHeightField = lineSpacingField(
          shownLineHeight,
          (value) => {
            if (this.onApplyTextSelectionLineHeight?.(value)) return;
            this.store.updateSelected((e) => {
              if (e.type === 'text') setWholeTextLineHeight(e, value);
            }, { label: 'Change line spacing' });
          },
          () => {
            if (this.onApplyTextSelectionLineHeight?.(null)) return;
            this.store.updateSelected((e) => {
              if (e.type === 'text') setWholeTextLineHeight(e, null);
            }, { label: 'Use theme line spacing' });
          },
          shownLineHeight === null && !selectedLineHeight?.mixed ? computedTypography?.lineHeight ?? null : null,
        );
        if (selectedLineHeight?.mixed) lineHeightField.querySelector('input')!.placeholder = 'Mixed';
        layout.content.appendChild(lineHeightField);
        wrap.append(typography.section, layout.section, this.textBoxSection(el));
        wrap.appendChild(this.shadowSection([el], 'text'));
        // A box shadow needs a box: it appears once the text has a fill or a border.
        if (hasTextBox(el.style)) wrap.appendChild(this.shadowSection([el], 'box'));
        return wrap;
      }

      case 'code':
        return codeTypeSection(el, this.store, {
          typeSections, optionSection, checkboxField, numberField,
        });

      case 'web': {
        const wrap = typeSections();
        const page = optionSection('Web page', 'web-page-options');
        // Interact in place. Double-clicking the page on the canvas does the
        // same thing; this is the discoverable version.
        const live = document.createElement('button');
        live.className = 'panel-action web-live-toggle';
        const setLabel = (on: boolean) => {
          live.textContent = on ? 'Back to editing' : 'Interact with page';
          live.title = on
            ? 'Stop the page and make it a draggable object again (Esc)'
            : 'Run the page on the canvas so you can hover, click and type in it';
        };
        setLabel(this.isWebLive?.(el.id) ?? false);
        live.addEventListener('click', () => {
          setLabel(this.onToggleWebLive?.(el.id) ?? false);
        });
        page.content.appendChild(live);
        page.content.appendChild(
          textAreaField('Document (deck-relative .html)', el.src, (v) =>
            this.store.updateSelected((e) => {
              if (e.type === 'web') e.src = v.trim();
            }),
          ),
        );
        page.content.appendChild(
          textAreaField('Title', el.title, (v) =>
            this.store.updateSelected((e) => {
              if (e.type === 'web') e.title = v.trim();
            }),
          ),
        );
        page.content.appendChild(
          textAreaField('Poster (deck-relative image, optional)', el.poster ?? '', (v) =>
            this.store.updateSelected((e) => {
              if (e.type === 'web') e.poster = v.trim() || null;
            }),
          ),
        );
        page.content.appendChild(
          checkboxField('Page receives clicks while presenting', el.interactive, (v) =>
            this.store.updateSelected((e) => {
              if (e.type === 'web') e.interactive = v;
            }),
          ),
        );
        wrap.appendChild(page.section);
        return wrap;
      }

      case 'html': {
        const wrap = typeSections();
        const markup = optionSection('Markup', 'html-markup-options');
        markup.content.appendChild(
          textAreaField('Markup', el.html, (v) =>
            this.store.updateSelected((e) => {
              if (e.type === 'html') e.html = v;
            }),
          ),
        );
        wrap.appendChild(markup.section);
        return wrap;
      }

      case 'shape': {
        const wrap = typeSections();
        if (isLineFamily(el)) {
          // A line, an arrow, a curve, a path: a Stroke section like every
          // other line's, and a Fill when it closes round an inside.
          if (isClosedOutline(el) || el.fill) wrap.appendChild(this.fillSection([el]));
          wrap.appendChild(this.strokeSection([el]));
          wrap.appendChild(this.shadowSection([el], 'shape'));
          return wrap;
        }
        const style = optionSection('Style', 'shape-style-options');
        // Lines and arrows are the Stroke section's (above): an arrow is a
        // line with an arrow cap, not a kind of box.
        const kinds: Array<{ value: string; title: string; icon: string }> = [
          { value: 'rect', title: 'Rectangle', icon: SHAPE_KIND_GLYPHS.rect },
          { value: 'ellipse', title: 'Ellipse', icon: SHAPE_KIND_GLYPHS.ellipse },
          { value: 'brace', title: 'Curly brace', icon: SHAPE_KIND_GLYPHS.brace },
        ];
        if (el.shape === 'path') kinds.push({ value: 'path', title: 'Path', icon: SHAPE_KIND_GLYPHS.path });
        style.content.appendChild(
          segmentedSelectField('Kind', kinds, el.shape, (v) =>
            this.store.updateSelected((e) => {
              if (e.type === 'shape') e.shape = v as 'rect';
            }),
          ),
        );
        const brace = el.shape === 'brace';
        const paint = document.createElement('div');
        paint.className = 'compact-field-row';
        // A brace has no interior, so Fill and Radius would do nothing; the
        // slot goes to the stroke width instead.
        if (!brace) {
          const fill = colorField('Fill', el.fill, (v) =>
            this.store.updateSelected((e) => {
              if (e.type === 'shape') e.fill = v;
            }),
            { clear: { kind: 'none', label: 'No fill (transparent)' } },
          );
          fill.classList.add('field-color-stacked');
          paint.appendChild(fill);
        }
        const stroke = colorField('Stroke', el.stroke, (v) =>
          this.store.updateSelected((e) => {
            if (e.type === 'shape') e.stroke = v;
          }),
          { clear: { kind: 'none', label: 'No stroke' } },
        );
        stroke.classList.add('field-color-stacked');
        paint.appendChild(stroke);
        const width = numberField('WIDTH', el.strokeWidth, (v) =>
          this.store.updateSelected((e) => {
            if (e.type === 'shape') e.strokeWidth = Math.max(0, v);
          }), { unit: 'px' },
        );
        if (brace) paint.appendChild(width);
        style.content.appendChild(paint);
        if (!brace) {
          style.content.appendChild(this.gradientFields([el]));
          const nums = document.createElement('div');
          nums.className = 'compact-field-row';
          nums.appendChild(width);
          nums.appendChild(
            numberField('RADIUS', el.radius, (v) =>
              this.store.updateSelected((e) => {
                if (e.type === 'shape') e.radius = Math.max(0, v);
              }), { unit: 'px' },
            ),
          );
          style.content.appendChild(nums);
        } else {
          const row = document.createElement('div');
          row.className = 'compact-field-row';
          row.appendChild(
            numberField('DEPTH', braceDepthOf(el), (v) =>
              this.store.updateSelected((e) => {
                if (e.type === 'shape') e.braceDepth = v;
              }, { label: 'Change brace depth' }), { unit: 'px' },
            ),
          );
          style.content.appendChild(row);
        }
        wrap.appendChild(style.section);
        wrap.appendChild(this.shadowSection([el], 'shape'));
        return wrap;
      }

      case 'unsupported': {
        const wrap = typeSections();
        const details = optionSection('Details', 'unsupported-details');
        details.content.appendChild(
          hint(
            `Imported from ${el.originalType}. Geometry was preserved; replace it with a native element.`,
          ),
        );
        wrap.appendChild(details.section);
        return wrap;
      }
    }
  }

  /**
   * The current theme's type for a role, or `null` when the deck wears no
   * theme at all.
   *
   * `deckTheme` is how every other surface — the theme card, the layout master
   * preview, a newly created slide — answers "which theme is this deck
   * wearing", including the deck's own edits to it. Resolving the role's type
   * anywhere else is how the control came to dress a box in whichever theme
   * happened to be installed in theme.css when the deck was made.
   */
  private roleTypeDefaults(role: string | null): {
    family: string;
    size: number;
    weight: number;
    lineHeight: number;
    letterSpacing: string;
  } | null {
    if (!role) return null;
    const theme = deckTheme(this.store.get().deck);
    return theme?.fonts[role as keyof typeof theme.fonts] ?? null;
  }

  /** The solid colour reported by the live canvas after the full CSS cascade. */
  private computedTextColor(el: Extract<SlideElement, { type: 'text' }>): string | null {
    const escapeCss = (globalThis.CSS as { escape?: (value: string) => string } | undefined)
      ?.escape;
    const escaped = escapeCss ? escapeCss(el.id) : el.id.replace(/["\\]/g, '\\$&');
    const wrapper = document.querySelector<HTMLElement>(
      `.canvas-host [data-element-id="${escaped}"]`,
    );
    const node = wrapper?.querySelector<HTMLElement>('.text-content') ?? wrapper;
    return node ? colorForInput(getComputedStyle(node).color) : null;
  }

  /** The installed theme colour for this semantic role, if the deck has one. */
  private themeTextColor(el: Extract<SlideElement, { type: 'text' }>): string | null {
    const style = this.store.get().deck.themeStyle;
    if (!style) return null;
    const role = el.class.find((name) =>
      /^role-(title|heading|body|caption)$/.test(name))?.slice(5) as
      | 'title' | 'heading' | 'body' | 'caption' | undefined;
    return colorForInput(
      (role ? style.fonts[role].color : undefined) ?? style.colors.text,
    );
  }

  /**
   * Distinguish an explicit solid from an installed theme value and from
   * arbitrary CSS paint (gradients, inline runs, or user-authored rules).
   * `null` alone is never enough evidence that a colour came from the theme.
   */
  private textPaintInfo(el: Extract<SlideElement, { type: 'text' }>): TextPaintInfo {
    const declarations = [el.contentStyle ?? {}, el.style];
    const declared = (property: string): string | undefined =>
      declarations.map((style) => style[property]).find((value) => value !== undefined);
    const declaredColor = declared('color') ?? declared('-webkit-text-fill-color') ?? null;
    const background = declared('background-image') ?? declared('background') ?? null;
    const clip = declared('background-clip') ?? declared('-webkit-background-clip') ?? '';
    const gradient = background && background !== 'none' && /gradient\(/i.test(background)
      ? background
      : null;
    const inlineRunPaint = /style\s*=\s*["'][^"']*(?:color|-webkit-text-fill-color|background(?:-image)?)\s*:/i
      .test(el.html);
    const cssPaint = Boolean(
      (gradient && /text/i.test(clip))
      || declared('-webkit-text-fill-color')
      || inlineRunPaint,
    );
    const computed = this.computedTextColor(el);
    const theme = this.themeTextColor(el);
    const explicitSolid = colorForInput(declaredColor);

    if (cssPaint || (declaredColor !== null && !explicitSolid)) {
      return {
        value: declaredColor,
        inheritedValue: computed ?? explicitSolid,
        source: {
          kind: 'css',
          preview: gradient ?? explicitSolid,
          label: gradient ? 'CSS gradient text' : 'CSS-defined text paint',
        },
        clear: { kind: 'css', label: 'Remove CSS text paint' },
      };
    }

    if (explicitSolid) {
      return {
        value: declaredColor,
        inheritedValue: computed ?? explicitSolid,
        clear: theme
          ? { kind: 'theme', label: 'Use theme text color' }
          : { kind: 'css', label: 'Use inherited text color' },
      };
    }

    if (theme && (!computed || computed === theme)) {
      return {
        value: null,
        inheritedValue: computed ?? theme,
        source: { kind: 'theme', label: 'Theme color' },
        clear: { kind: 'theme', label: 'Use theme text color' },
      };
    }

    return {
      value: null,
      inheritedValue: computed,
      source: { kind: 'css', preview: computed, label: 'CSS-defined text color' },
      clear: { kind: 'css', label: 'Use inherited text color' },
    };
  }

  private mediaBorderControls(): HTMLElement {
    const el = this.store.selectedElements()[0];
    const border = optionSection('Border', 'media-border-options');
    if (!el || (el.type !== 'image' && el.type !== 'video')) return border.section;
    const editable = editableMediaBorder(el);
    border.content.appendChild(colorField('Color', editable.color, (value) =>
      this.store.updateSelected((target) => {
        if (target.type === 'image' || target.type === 'video') {
          clearLegacyMediaBorder(target);
          target.borderColor = value;
          if (value === null) target.borderWidth = 0;
        }
      }), { clear: { kind: 'none', label: 'No border' } }));
    border.content.appendChild(
      numberField('Width', editable.width, (value) =>
        this.store.updateSelected((target) => {
          if (target.type === 'image' || target.type === 'video') {
            clearLegacyMediaBorder(target);
            target.borderWidth = Math.max(0, value);
          }
        }), { unit: 'px' }),
    );
    return border.section;
  }

  private mediaEffectsControls(): HTMLElement {
    const el = this.store.selectedElements()[0];
    const effects = optionSection('Effects', 'media-effects-controls');
    const wrap = effects.content;
    if (!el || !supportsVisualEffects(el)) return effects.section;

    const editableEffects = editableVisualEffects(el);
    for (const [index, effect] of editableEffects.entries()) {
      const row = document.createElement('div');
      row.className = effect.type === 'gaussianNoise'
        ? 'media-effect-row media-effect-row-noise'
        : 'media-effect-row';
      row.dataset.effectIndex = String(index);
      const name = document.createElement('span');
      name.textContent = effect.type === 'grayscale' ? 'Greyscale' :
        effect.type === 'gaussianNoise' ? 'Gaussian Noise' :
          effect.type[0].toUpperCase() + effect.type.slice(1);
      const value = document.createElement('input');
      value.type = 'number';
      value.min = effect.type === 'posterize' ? '2' : '0';
      value.max = effect.type === 'blur' ? '200' : effect.type === 'posterize' ? '32' : '1';
      value.step = effect.type === 'grayscale' || effect.type === 'gaussianNoise'
        ? '0.05' : '1';
      value.value = String(effectValue(effect));
      value.title = effect.type === 'blur' ? 'Blur radius in pixels' :
        effect.type === 'posterize' ? 'Number of colour levels' : 'Amount from 0 to 1';
      value.setAttribute('aria-label', value.title);
      value.addEventListener('change', () => {
        const next = Number(value.value);
        if (!Number.isFinite(next)) return;
        this.store.updateSelected((target) => {
          if (!supportsVisualEffects(target)) return;
          const current = takeVisualEffectsOwnership(target)[index];
          if (!current) return;
          if (current.type === 'blur') current.radius = clamp(next, 0, 200);
          else if (current.type === 'posterize') current.levels = Math.round(clamp(next, 2, 32));
          else current.amount = clamp(next, 0, 1);
        }, { label: `Adjust ${effect.type} effect` });
      });

      const cutoff = document.createElement('input');
      if (effect.type === 'gaussianNoise') {
        cutoff.type = 'number';
        cutoff.min = '0.001';
        cutoff.max = '1';
        cutoff.step = '0.01';
        cutoff.value = String(effect.frequencyCutoff);
        cutoff.title = 'Frequency cutoff from 0.001 to 1; higher values make finer grain';
        cutoff.setAttribute('aria-label', 'Frequency cutoff');
        cutoff.addEventListener('change', () => {
          const next = Number(cutoff.value);
          if (!Number.isFinite(next)) return;
          this.store.updateSelected((target) => {
            if (!supportsVisualEffects(target)) return;
            const current = takeVisualEffectsOwnership(target)[index];
            if (current?.type === 'gaussianNoise') {
              current.frequencyCutoff = clamp(next, 0.001, 1);
            }
          }, { label: 'Adjust Gaussian noise frequency cutoff' });
        });
      }

      const up = smallButton('↑', 'Move effect earlier', () => this.moveMediaEffect(index, -1));
      const down = smallButton('↓', 'Move effect later', () => this.moveMediaEffect(index, 1));
      up.disabled = index === 0;
      down.disabled = index === editableEffects.length - 1;
      const remove = smallButton('×', 'Remove effect', () => {
        this.store.updateSelected((target) => {
          if (!supportsVisualEffects(target)) return;
          target.effects = takeVisualEffectsOwnership(target)
            .filter((_, candidate) => candidate !== index);
        }, { label: `Remove ${effect.type} effect` });
      });
      row.append(name, value);
      if (effect.type === 'gaussianNoise') row.appendChild(cutoff);
      row.append(up, down, remove);
      wrap.appendChild(row);
    }

    const add = document.createElement('select');
    add.className = 'effect-add panel-action-select';
    for (const [value, label] of [
      ['', '+ Add effect'],
      ['blur', 'Blur'],
      ['posterize', 'Posterize'],
      ['grayscale', 'Greyscale'],
      ['gaussianNoise', 'Gaussian Noise'],
    ]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      add.appendChild(option);
    }
    add.addEventListener('change', () => {
      if (!add.value) return;
      const effect: MediaEffect = add.value === 'blur'
        ? { type: 'blur', radius: 8 }
        : add.value === 'posterize'
          ? { type: 'posterize', levels: 4 }
          : add.value === 'gaussianNoise'
            ? { type: 'gaussianNoise', amount: 0.35, frequencyCutoff: 0.12 }
            : { type: 'grayscale', amount: 1 };
      this.store.updateSelected((target) => {
        if (supportsVisualEffects(target)) {
          target.effects = [...takeVisualEffectsOwnership(target), structuredClone(effect)];
        }
      }, { label: `Add ${effect.type} effect` });
      add.value = '';
    });
    wrap.appendChild(add);
    return effects.section;
  }

  private moveMediaEffect(index: number, delta: -1 | 1): void {
    this.store.updateSelected((target) => {
      if (!supportsVisualEffects(target)) return;
      const effects = [...takeVisualEffectsOwnership(target)];
      const destination = index + delta;
      if (!effects[index] || destination < 0 || destination >= effects.length) return;
      [effects[index], effects[destination]] = [effects[destination], effects[index]];
      target.effects = effects;
    }, { label: 'Reorder media effects' });
  }
}

/* --- small DOM helpers, kept local so the panel stays self-contained --- */

/**
 * A multi-selection group. Same markup as `optionSection`, so a two-element
 * panel reads with the hierarchy of a one-element panel rather than as cards
 * nested under headings.
 */
function group(title: string): HTMLElement {
  const { section } = optionSection(title, 'insp-group-content');
  section.classList.add('insp-group');
  return section;
}

/** Type-specific sections; the selected element type is already named above. */
function typeSections(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'insp-type-sections';
  return el;
}

/** A compact, ellipsized media path that reveals and copies its full value. */
function mediaSourceButton(source: string): HTMLButtonElement {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = 'media-source';
  control.textContent = source;
  const defaultTitle = `${source}\nClick to copy path`;
  control.title = defaultTitle;
  control.setAttribute('aria-label', `Copy media path: ${source}`);
  control.addEventListener('click', () => {
    void copyText(source).then((copied) => {
      control.classList.toggle('copied', copied);
      control.title = copied ? `Copied: ${source}` : `Could not copy: ${source}`;
      window.setTimeout(() => {
        control.classList.remove('copied');
        control.title = defaultTitle;
      }, 1200);
    });
  });
  return control;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const scratch = document.createElement('textarea');
    scratch.value = text;
    scratch.style.position = 'fixed';
    scratch.style.opacity = '0';
    document.body.appendChild(scratch);
    scratch.select();
    const copied = document.execCommand('copy');
    scratch.remove();
    return copied;
  } catch {
    return false;
  }
}

function sectionTitle(text: string): HTMLElement {
  const el = document.createElement('div');
  el.className = 'insp-title';
  el.textContent = text;
  return el;
}

function hint(text: string): HTMLElement {
  const el = document.createElement('p');
  el.className = 'insp-hint';
  el.textContent = text;
  return el;
}

function effectValue(effect: MediaEffect): number {
  if (effect.type === 'blur') return effect.radius;
  if (effect.type === 'posterize') return effect.levels;
  return effect.amount;
}

/**
 * Visual effects are a media control. Text elements still carry `effects` in
 * the schema (and existing decks still render theirs), but the editor no
 * longer offers them: blur, posterize, greyscale and Gaussian noise on type
 * were never a good idea, and the controls are gone from every surface.
 */
function supportsVisualEffects(
  element: SlideElement,
): element is Extract<SlideElement, { type: 'image' | 'video' }> {
  return element.type === 'image' || element.type === 'video';
}

function clearLegacyMediaBorder(
  element: Extract<SlideElement, { type: 'image' | 'video' }>,
): void {
  const style = { ...element.style };
  for (const property of Object.keys(style)) {
    if (isMediaBorderPaint(property)) delete style[property];
  }
  element.style = style;
}

/**
 * A box sized to its text hugs it, so shrinking the text to fit the box has
 * nothing to do; turning the one on turns the other off.
 */
function setTextAutoSize(element: Extract<SlideElement, { type: 'text' }>, on: boolean): void {
  if (on) {
    element.autoSize = true;
    element.autoFit = false;
  } else {
    delete element.autoSize;
  }
}

function editableTextNoWrap(element: Extract<SlideElement, { type: 'text' }>): boolean {
  return element.noWrap ?? cssNoWrap(element.style['white-space']);
}

function setTextNoWrap(
  element: Extract<SlideElement, { type: 'text' }>,
  noWrap: boolean,
): void {
  const style = { ...element.style };
  delete style['white-space'];
  element.style = style;
  element.noWrap = noWrap;
}

/** The radius the media visibly has, including pre-typed Agent HTML imports. */
function editableMediaRadius(
  element: Extract<SlideElement, { type: 'image' | 'video' }>,
): number {
  if (element.borderRadius !== undefined) return element.borderRadius;
  const radius = cssMediaRadius(element.style['border-radius']);
  return radius && 'borderRadius' in radius ? radius.borderRadius : 0;
}

/** Move inspector-owned radius state out of the legacy CSS fallback. */
function setMediaRadius(
  element: Extract<SlideElement, { type: 'image' | 'video' }>,
  value: number,
): void {
  const style = { ...element.style };
  delete style['border-radius'];
  element.style = style;
  element.borderRadius = Math.max(0, value);
}

function editableCircularMask(
  element: Extract<SlideElement, { type: 'image' | 'video' }>,
): boolean {
  if (element.maskShape !== undefined) return element.maskShape === 'circle';
  const radius = cssMediaRadius(element.style['border-radius']);
  return Boolean(radius && 'maskShape' in radius && radius.maskShape === 'circle');
}

function setMediaMask(
  element: Extract<SlideElement, { type: 'image' | 'video' }>,
  circular: boolean,
): void {
  setCircularMask(element, circular, mediaNaturalSize(element.id));
}

function editableMediaBorder(
  element: Extract<SlideElement, { type: 'image' | 'video' }>,
): { width: number; color: string | null } {
  if (element.borderWidth !== undefined) {
    return { width: element.borderWidth, color: element.borderColor ?? null };
  }
  const border = cssMediaBorder(element.style);
  return border
    ? { width: border.width, color: element.borderColor ?? border.color }
    : { width: 0, color: element.borderColor ?? null };
}

function editableVisualEffects(
  element: Extract<SlideElement, { type: 'text' | 'image' | 'video' }>,
): MediaEffect[] {
  return element.effects ?? cssVisualEffects(element.style.filter) ?? [];
}

/** Promote or replace legacy filter CSS before an inspector effect mutation. */
function takeVisualEffectsOwnership(
  element: Extract<SlideElement, { type: 'text' | 'image' | 'video' }>,
): MediaEffect[] {
  const effects = structuredClone(editableVisualEffects(element));
  const style = { ...element.style };
  delete style.filter;
  element.style = style;
  element.effects = effects;
  return effects;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function smallButton(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = 'icon-button';
  control.textContent = label;
  control.title = title;
  control.addEventListener('click', onClick);
  return control;
}

/** The panel and every ancestor that is scrolled away from its top, with how far. */
function scrolledAncestors(node: HTMLElement): Array<[HTMLElement, number]> {
  const found: Array<[HTMLElement, number]> = [];
  for (let at: HTMLElement | null = node; at; at = at.parentElement) {
    if (at.scrollTop > 0) found.push([at, at.scrollTop]);
  }
  return found;
}

/** Input types an author types a value into, committed on change. */
const TYPED_INPUT_TYPES = new Set(['text', 'number', 'search', 'url', 'email', 'tel']);

/** One labelled row of the Geometry section: its name, then two cells. */
function geometryRow(label: string, ...cells: HTMLElement[]): HTMLElement {
  const row = document.createElement('div');
  row.className = 'geometry-row';
  row.dataset.row = label.toLowerCase();
  const name = document.createElement('span');
  name.className = 'geometry-row-label';
  name.textContent = label;
  row.append(name, ...cells);
  return row;
}

/**
 * Element rotation (clockwise degrees) as the angle dial reads it (counter-
 * clockwise from the right), and back: the dial's hand points where the
 * object's own right-hand side points on the slide. The map is its own inverse.
 */
function rotationToDial(degrees: number): number {
  return normalizeDegrees(-degrees);
}

export function numberField(
  label: string,
  value: number | null,
  onChange: (v: number) => void,
  opts: {
    step?: number;
    unit?: string;
    /** Clearing the field calls this instead of reporting 0; shown as the placeholder. */
    onClear?: () => void;
    placeholder?: string;
  } = {},
): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'field field-number';
  const span = document.createElement('span');
  span.textContent = label;
  const input = document.createElement('input');
  input.type = 'number';
  input.step = String(opts.step ?? 1);
  input.value = value === null ? '' : String(round(value));
  input.placeholder = value === null ? opts.placeholder ?? '—' : '';
  // `change`, not `input`: committing on every keystroke would flood undo and
  // fight you mid-typing.
  input.addEventListener('change', () => {
    if (opts.onClear && input.value.trim() === '') {
      opts.onClear();
      return;
    }
    const v = Number(input.value);
    if (Number.isFinite(v)) onChange(v);
  });
  wrap.appendChild(span);
  if (opts.unit) {
    // The unit reads as the input's suffix ("12 px") rather than a caption.
    const box = document.createElement('span');
    box.className = 'field-unit-wrap';
    const unit = document.createElement('span');
    unit.className = 'field-unit';
    unit.textContent = opts.unit;
    unit.setAttribute('aria-hidden', 'true');
    input.title = `Value in ${opts.unit}`;
    box.append(input, unit);
    wrap.appendChild(box);
  } else {
    wrap.appendChild(input);
  }
  return wrap;
}

/** Element opacity as a familiar percentage slider with a live canvas preview. */
function opacityField(
  value: number | null,
  onBegin: () => void,
  onInput: (value: number) => void,
  onEnd: () => void,
  name = 'Opacity',
): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'field field-opacity';

  const label = document.createElement('span');
  label.textContent = name;

  const controls = document.createElement('div');
  controls.className = 'field-opacity-controls';
  const input = document.createElement('input');
  input.type = 'range';
  input.min = '0';
  input.max = '100';
  input.step = '1';
  input.value = String(value === null ? 50 : Math.round(clamp(value, 0, 1) * 100));
  input.setAttribute('aria-label', name);

  const output = document.createElement('output');
  output.textContent = value === null ? 'Mixed' : `${input.value}%`;
  output.htmlFor = input.id;

  let active = false;
  const begin = () => {
    if (active) return;
    active = true;
    onBegin();
  };
  const update = () => {
    begin();
    output.textContent = `${input.value}%`;
    input.setAttribute('aria-valuetext', output.textContent);
    onInput(Number(input.value) / 100);
  };
  const end = () => {
    if (!active) return;
    active = false;
    onEnd();
  };
  input.addEventListener('pointerdown', begin);
  input.addEventListener('input', update);
  input.addEventListener('change', end);
  input.addEventListener('pointerup', end);
  input.addEventListener('pointercancel', end);
  input.addEventListener('blur', end);

  controls.append(input, output);
  wrap.append(label, controls);
  return wrap;
}

function optionalNumberField(
  label: string,
  value: number | null,
  onChange: (value: number) => void,
  onClear: () => void,
  suffix = '',
  opts: {
    min?: number;
    max?: number;
    step?: number;
    themeValue?: number | null;
    maxFractionDigits?: number;
  } = {},
): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'field field-number';
  const span = document.createElement('span');
  span.textContent = label;
  const input = document.createElement('input');
  input.type = 'number';
  input.min = String(opts.min ?? 1);
  if (opts.max !== undefined) input.max = String(opts.max);
  input.step = String(opts.step ?? 1);
  const inherited = value === null && Number.isFinite(opts.themeValue)
    ? opts.themeValue as number
    : null;
  const display = (number: number): string => opts.maxFractionDigits === undefined
    ? String(round(number))
    : formatNumber(number, opts.maxFractionDigits);
  input.value = value === null ? (inherited === null ? '' : display(inherited)) : display(value);
  input.placeholder = inherited === null ? 'theme' : '';
  input.title = suffix ? `Value in ${suffix}` : label;
  input.setAttribute('aria-label', label);
  let lastAppliedValue = input.value;
  const applyValue = () => {
    if (input.value === lastAppliedValue) return;
    lastAppliedValue = input.value;
    if (!input.value.trim()) onClear();
    else {
      const parsed = Number(input.value);
      if (Number.isFinite(parsed)) onChange(parsed);
    }
  };
  input.addEventListener('change', applyValue);
  // Chromium's native number steppers update the value before pointerup but
  // may defer `change` until blur. Commit on pointerup as well so the inspector
  // can preserve and format the live canvas selection immediately. The value
  // guard above keeps this to one history entry when `change` also fires.
  input.addEventListener('pointerup', applyValue);
  const steppers = document.createElement('span');
  steppers.className = 'number-step-buttons';
  for (const [direction, glyph] of [['up', '▲'], ['down', '▼']] as const) {
    const step = document.createElement('button');
    step.type = 'button';
    step.className = `number-step-${direction}`;
    step.textContent = glyph;
    step.setAttribute('aria-label', `${label} ${direction}`);
    step.addEventListener('pointerdown', (event) => event.preventDefault());
    step.addEventListener('click', (event) => {
      event.preventDefault();
      const increment = Number(input.step) || 1;
      const fallback = Number(input.min) || 0;
      const current = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : fallback;
      const next = current + (direction === 'up' ? increment : -increment);
      const minimum = Number(input.min);
      const maximum = Number(input.max);
      input.valueAsNumber = Math.min(
        Number.isFinite(maximum) ? maximum : Number.POSITIVE_INFINITY,
        Math.max(Number.isFinite(minimum) ? minimum : Number.NEGATIVE_INFINITY, next),
      );
      applyValue();
    });
    steppers.appendChild(step);
  }
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'icon-button';
  clear.textContent = '×';
  clear.title = 'Use theme value';
  clear.addEventListener('click', (event) => {
    event.preventDefault();
    onClear();
  });
  const controls = document.createElement('div');
  controls.className = 'optional-number-controls';
  controls.appendChild(input);
  if (inherited !== null) {
    const indicator = document.createElement('span');
    indicator.className = 'theme-value-indicator';
    indicator.textContent = '(Theme)';
    controls.appendChild(indicator);
    controls.classList.add('has-theme-value');
  }
  controls.appendChild(steppers);
  controls.appendChild(clear);
  wrap.append(span, controls);
  return wrap;
}

/**
 * The line spacing a text box declares for itself, as a ratio of its font
 * size; null when it follows its theme (or declares a length the deck could
 * not convert, which the computed readout then shows).
 */
function boxLineSpacing(element: Extract<SlideElement, { type: 'text' }>): number | null {
  const value = Number(element.style['line-height'] || Number.NaN);
  return Number.isFinite(value) ? value : null;
}

/**
 * Line spacing as a multiple of the font size: 1 is set solid, 1.2 is what
 * most fonts call single. A ratio, never a length, so the lines follow any
 * change of size (see shared/lineHeight.ts).
 */
function lineSpacingField(
  value: number | null,
  onChange: (value: number) => void,
  onClear: () => void,
  themeValue: number | null,
): HTMLElement {
  const field = optionalNumberField(
    'Line spacing',
    value,
    (typed) => onChange(lineSpacingValue(typed)),
    onClear,
    '',
    {
      min: LINE_SPACING_MIN,
      max: LINE_SPACING_MAX,
      step: 0.05,
      maxFractionDigits: 2,
      themeValue,
    },
  );
  field.classList.add('text-line-spacing');
  field.querySelector('input')!.title = 'Multiple of the font size';
  return field;
}

function textAreaField(
  label: string,
  value: string,
  onChange: (v: string) => void,
): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'field';
  const span = document.createElement('span');
  span.textContent = label;
  const input = document.createElement('textarea');
  input.rows = 4;
  input.value = value;
  input.addEventListener('change', () => onChange(input.value));
  wrap.append(span, input);
  return wrap;
}

function checkboxField(
  label: string,
  value: boolean,
  onChange: (v: boolean) => void,
): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'field field-check';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = value;
  input.addEventListener('change', () => onChange(input.checked));
  const span = document.createElement('span');
  span.textContent = label;
  wrap.append(input, span);
  return wrap;
}

/**
 * A named cluster of related inspector controls. The heading is one or two
 * words; anything that needs explaining goes in `caption`, a short muted note
 * on the heading line, so a sentence never sits in a label slot.
 */
/** Page counts of PDFs shown in the inspector, by URL, so re-rendering the
 *  panel does not open the file again. A failed read is forgotten. */
const pdfPageCounts = new Map<string, number | Promise<number | null>>();

function pdfPageCount(url: string): Promise<number | null> {
  const known = pdfPageCounts.get(url);
  if (known !== undefined) return Promise.resolve(known);
  const counting = openLocalPdf(url).then((pdf) => {
    if (!pdf) {
      pdfPageCounts.delete(url);
      return null;
    }
    pdf.close();
    pdfPageCounts.set(url, pdf.pageCount);
    return pdf.pageCount;
  });
  pdfPageCounts.set(url, counting);
  return counting;
}

function optionSection(
  title: string,
  contentClass: string,
  caption?: string,
): { section: HTMLElement; content: HTMLElement; caption: HTMLElement } {
  const section = document.createElement('section');
  section.className = 'insp-option-section';
  const row = document.createElement('div');
  row.className = 'insp-subtitle-row';
  const heading = document.createElement('h4');
  heading.className = 'insp-subtitle';
  heading.textContent = title;
  const note = document.createElement('span');
  note.className = 'insp-subtitle-caption';
  if (caption) note.textContent = caption;
  else note.hidden = true;
  row.append(heading, note);
  const content = document.createElement('div');
  content.className = contentClass;
  section.append(row, content);
  return { section, content, caption: note };
}

function mixedCheckboxField(
  label: string,
  value: boolean | null,
  onChange: (v: boolean) => void,
): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'field field-check';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = value ?? false;
  input.indeterminate = value === null;
  input.addEventListener('change', () => {
    input.indeterminate = false;
    onChange(input.checked);
  });
  const span = document.createElement('span');
  span.textContent = label;
  wrap.append(input, span);
  return wrap;
}

function selectField(
  label: string,
  options: string[],
  value: string,
  onChange: (v: string) => void,
): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'field';
  const span = document.createElement('span');
  span.textContent = label;
  const select = document.createElement('select');
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o;
    opt.textContent = o;
    select.appendChild(opt);
  }
  select.value = value;
  select.addEventListener('change', () => onChange(select.value));
  wrap.append(span, select);
  return wrap;
}

/** The four horizontal alignments, drawn as the usual ragged-line glyphs. */
const TEXT_ALIGN_CHOICES: { value: TextAlign; title: string; lines: number[][] }[] = [
  { value: 'left', title: 'Align left', lines: [[0, 10], [0, 7], [0, 10], [0, 5]] },
  { value: 'center', title: 'Align centre', lines: [[0, 10], [1.5, 7], [0, 10], [2.5, 5]] },
  { value: 'right', title: 'Align right', lines: [[0, 10], [3, 7], [0, 10], [5, 5]] },
  { value: 'justify', title: 'Justify', lines: [[0, 10], [0, 10], [0, 10], [0, 10]] },
];

type TextAlign = 'left' | 'center' | 'right' | 'justify';

function alignGlyph(lines: number[][]): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 10 10');
  svg.setAttribute('aria-hidden', 'true');
  lines.forEach(([offset, length], index) => {
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    line.setAttribute('x', String(offset));
    line.setAttribute('y', String(1.4 + index * 2.4));
    line.setAttribute('width', String(length));
    line.setAttribute('height', '1');
    line.setAttribute('rx', '0.5');
    svg.appendChild(line);
  });
  return svg;
}

/**
 * Icons for the multi-selection align panel: a guide line the boxes snap to
 * plus two boxes of different size, all in currentcolor so they follow hover.
 */
const ALIGN_MODE_GLYPHS: Record<AlignMode, string> = {
  left: '<path d="M1.5 1v12"/><rect class="fill" x="3" y="3" width="9" height="3" rx=".5"/><rect class="fill" x="3" y="8" width="5.5" height="3" rx=".5"/>',
  hcenter: '<path d="M7 1v12"/><rect class="fill" x="2.5" y="3" width="9" height="3" rx=".5"/><rect class="fill" x="4.25" y="8" width="5.5" height="3" rx=".5"/>',
  right: '<path d="M12.5 1v12"/><rect class="fill" x="2" y="3" width="9" height="3" rx=".5"/><rect class="fill" x="5.5" y="8" width="5.5" height="3" rx=".5"/>',
  top: '<path d="M1 1.5h12"/><rect class="fill" x="3" y="3" width="3" height="9" rx=".5"/><rect class="fill" x="8" y="3" width="3" height="5.5" rx=".5"/>',
  vcenter: '<path d="M1 7h12"/><rect class="fill" x="3" y="2.5" width="3" height="9" rx=".5"/><rect class="fill" x="8" y="4.25" width="3" height="5.5" rx=".5"/>',
  bottom: '<path d="M1 12.5h12"/><rect class="fill" x="3" y="2" width="3" height="9" rx=".5"/><rect class="fill" x="8" y="5.5" width="3" height="5.5" rx=".5"/>',
  distributeH: '<path d="M1.5 1v12M12.5 1v12"/><rect class="fill" x="4" y="3.5" width="2.5" height="7" rx=".5"/><rect class="fill" x="7.5" y="3.5" width="2.5" height="7" rx=".5"/>',
  distributeV: '<path d="M1 1.5h12M1 12.5h12"/><rect class="fill" x="3.5" y="4" width="7" height="2.5" rx=".5"/><rect class="fill" x="3.5" y="7.5" width="7" height="2.5" rx=".5"/>',
  matchW: '<rect x="1.5" y="2" width="11" height="4" rx=".5"/><path d="M1.5 10.5h11M3.5 8.5l-2 2 2 2M10.5 8.5l2 2-2 2"/>',
  matchH: '<rect x="2" y="1.5" width="4" height="11" rx=".5"/><path d="M10.5 1.5v11M8.5 3.5l2-2 2 2M8.5 10.5l2 2 2-2"/>',
};

function alignModeGlyph(mode: AlignMode): SVGElement {
  return inlineGlyph(ALIGN_MODE_GLYPHS[mode]);
}

/** A 14×14 stroke-and-fill icon in currentcolor; see `.align-strip-button svg`. */
function inlineGlyph(markup: string): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 14 14');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = markup;
  return svg;
}

/** The object (filled) and where a flip puts it (outlined), either side of the dashed axis. */
const FLIP_GLYPHS: Record<FlipAxis, string> = {
  horizontal: '<path d="M7 1v12" stroke-dasharray="1.5 1.5"/><path class="fill" d="M1 7l4.5-4.5v9z"/><path d="M13 7L8.5 2.5v9z"/>',
  vertical: '<path d="M1 7h12" stroke-dasharray="1.5 1.5"/><path class="fill" d="M7 1L2.5 5.5h9z"/><path d="M7 13l-4.5-4.5h9z"/>',
};

/** Stacking order: the filled square is the selection, the outline the rest. */
const ARRANGE_GLYPHS = {
  front: '<rect x="1.5" y="5.5" width="7" height="7" rx=".5"/><rect class="fill" x="5.5" y="1.5" width="7" height="7" rx=".5"/>',
  forward: '<rect x="1.5" y="5.5" width="7" height="7" rx=".5"/><rect class="fill" x="5.5" y="1.5" width="7" height="7" rx=".5"/><path d="M3.5 4.5V1.5M2 3l1.5-1.5L5 3"/>',
  backward: '<rect class="fill" x="1.5" y="5.5" width="7" height="7" rx=".5"/><rect x="5.5" y="1.5" width="7" height="7" rx=".5"/><path d="M10.5 9.5v3M9 11l1.5 1.5L12 11"/>',
  back: '<rect class="fill" x="1.5" y="5.5" width="7" height="7" rx=".5"/><rect x="5.5" y="1.5" width="7" height="7" rx=".5"/>',
} as const;

const VALIGN_GLYPHS = {
  top: '<path d="M1.5 1.5h11"/><rect class="fill" x="4" y="3.5" width="6" height="2" rx=".5"/><rect class="fill" x="4" y="7" width="6" height="2" rx=".5"/>',
  middle: '<path d="M1.5 7h11" stroke-dasharray="1.5 1.5"/><rect class="fill" x="4" y="3" width="6" height="2" rx=".5"/><rect class="fill" x="4" y="9" width="6" height="2" rx=".5"/>',
  bottom: '<path d="M1.5 12.5h11"/><rect class="fill" x="4" y="5" width="6" height="2" rx=".5"/><rect class="fill" x="4" y="8.5" width="6" height="2" rx=".5"/>',
} as const;

const LIST_GLYPHS = {
  None: '<path d="M2 3.5h10M2 7h10M2 10.5h10"/>',
  Bulleted: '<circle class="fill" cx="3" cy="3.5" r="1.2"/><circle class="fill" cx="3" cy="7" r="1.2"/><circle class="fill" cx="3" cy="10.5" r="1.2"/><path d="M6 3.5h6M6 7h6M6 10.5h6"/>',
  Numbered: '<path class="fill" d="M2.2 2.2h1.2v2.8h-.9V3h-.6zM2 6.3c0-.6.5-1 1.2-1s1.2.4 1.2 1c0 .4-.3.7-.8 1.1l-.5.4h1.3v.7H2v-.6l1.3-1.1c.3-.2.4-.4.4-.5 0-.2-.1-.3-.4-.3-.2 0-.4.1-.4.4zm.1 4.1h.8c0 .2.2.3.4.3s.4-.1.4-.3-.2-.3-.5-.3H3v-.6h.2c.3 0 .4-.1.4-.3s-.1-.3-.3-.3-.4.1-.4.3h-.8c0-.6.5-.9 1.2-.9s1.1.3 1.1.8c0 .3-.2.5-.5.6.3.1.6.3.6.7 0 .5-.5.9-1.2.9s-1.2-.4-1.2-.9z"/><path d="M6 3.5h6M6 7h6M6 10.5h6"/>',
} as const;

/** Outdent and Indent: the List glyph's three lines and an arrow beside them. */
const INDENT_GLYPHS = {
  out: '<path d="M6 3.5h6M6 7h6M6 10.5h6M4 5L2 7l2 2"/>',
  in: '<path d="M6 3.5h6M6 7h6M6 10.5h6M2 5l2 2-2 2"/>',
} as const;

const LINE_END_LABELS: Record<LineEndStyle, string> = {
  none: 'None', triangle: 'Arrow', curved: 'Curved arrow', stealth: 'Stealth arrow', open: 'Open arrow',
  dot: 'Dot', bar: 'Bar',
};

/** Each cap on a short line, drawn at the end it is for. */
function lineEndGlyph(style: LineEndStyle, end: LineEnd): string {
  const drawn = {
    none: '<path d="M2 7h10"/>',
    // The four heads share one length, so that only their shapes differ: the
    // curved head's sides bow in, the stealth's are straight.
    triangle: '<path d="M2 7h6"/><path class="fill" d="M13.2 7 6.4 3.2v7.6z"/>',
    curved: '<path d="M2 7h8"/><path class="fill" d="M13.2 7C10.8 6.1 7.8 4.6 6 3L7.5 7 6 11C7.8 9.4 10.8 7.9 13.2 7z"/>',
    stealth: '<path d="M2 7h8"/><path class="fill" d="M13.2 7 6 3.2 8.8 7 6 10.8z"/>',
    open: '<path d="M2 7h10.4"/><path d="M7.4 3.4 12.4 7 7.4 10.6"/>',
    dot: '<path d="M2 7h8"/><circle class="fill" cx="10.5" cy="7" r="2.2"/>',
    bar: '<path d="M2 7h9.5M11.5 3.5v7"/>',
  }[style];
  return end === 'end' ? drawn : `<g transform="matrix(-1 0 0 1 14 0)">${drawn}</g>`;
}

const SHAPE_KIND_GLYPHS = {
  rect: '<rect x="2" y="3" width="10" height="8" rx=".5"/>',
  ellipse: '<ellipse cx="7" cy="7" rx="5" ry="4"/>',
  line: '<path d="M2 12L12 2"/>',
  arrow: '<path d="M2 12L12 2M7 2h5v5"/>',
  brace: '<path d="M1 4.5a2 2 0 0 0 2 2h2a2 2 0 0 1 2 2 2 2 0 0 1 2-2h2a2 2 0 0 0 2-2"/>',
  path: '<path d="M2 11C4 3 6 3 8 8s3 4 4-6"/>',
} as const;

/**
 * A short menu drawn as a segmented strip. A real `<select>` carries the
 * value for keyboard users, assistive technology and the test harnesses,
 * and is visually hidden; the buttons are its face. Each button sets the
 * select and dispatches `change`, so there is one code path for both.
 */
function segmentedSelectField(
  label: string,
  choices: Array<{ value: string; title: string; icon?: string; text?: string }>,
  value: string,
  onChange: (v: string) => void,
): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'field field-segmented';
  const span = document.createElement('span');
  span.textContent = label;
  const select = document.createElement('select');
  select.className = 'segmented-select';
  select.setAttribute('aria-label', label);
  for (const choice of choices) {
    const opt = document.createElement('option');
    opt.value = choice.value;
    opt.textContent = choice.title;
    select.appendChild(opt);
  }
  select.value = value;
  const strip = document.createElement('div');
  strip.className = 'segmented-buttons';
  const buttons: HTMLButtonElement[] = [];
  const reflect = () => {
    for (const b of buttons) {
      const on = b.dataset.value === select.value;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    }
  };
  for (const choice of choices) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'segment-button';
    b.dataset.value = choice.value;
    b.title = choice.title;
    b.setAttribute('aria-label', choice.title);
    if (choice.icon) b.appendChild(inlineGlyph(choice.icon));
    if (choice.text) b.append(choice.text);
    // Keep the pointer-down on the canvas: a focus change would end a live
    // text edit before the click lands.
    b.addEventListener('pointerdown', (event) => event.preventDefault());
    b.addEventListener('click', () => {
      if (select.disabled || select.value === choice.value) return;
      select.value = choice.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    buttons.push(b);
    strip.appendChild(b);
  }
  select.addEventListener('change', () => {
    reflect();
    onChange(select.value);
  });
  reflect();
  wrap.append(span, select, strip);
  return wrap;
}

/**
 * Dress a checkbox field as one stop of a toggle strip: the box is hidden,
 * the label text stays for assistive technology and a short word is shown.
 */
function toggleSegment(field: HTMLElement, short: string): HTMLElement {
  field.classList.add('toggle-segment');
  const shortSpan = document.createElement('span');
  shortSpan.className = 'toggle-segment-short';
  shortSpan.textContent = short;
  shortSpan.setAttribute('aria-hidden', 'true');
  field.appendChild(shortSpan);
  field.title = field.querySelector('span')?.textContent ?? short;
  return field;
}

/**
 * Horizontal alignment as the four familiar buttons. `null` means the selection
 * disagrees, so no button is shown as active until one is pressed.
 */
function alignButtonsField(
  label: string,
  value: TextAlign | null,
  onChange: (v: TextAlign) => void,
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  const span = document.createElement('span');
  span.textContent = label;
  const group = document.createElement('div');
  group.className = 'align-buttons';
  group.setAttribute('role', 'group');
  for (const choice of TEXT_ALIGN_CHOICES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'align-button';
    button.title = choice.title;
    button.setAttribute('aria-label', choice.title);
    button.setAttribute('aria-pressed', String(value === choice.value));
    if (value === choice.value) button.classList.add('is-active');
    button.appendChild(alignGlyph(choice.lines));
    button.addEventListener('click', () => onChange(choice.value));
    group.appendChild(button);
  }
  wrap.append(span, group);
  return wrap;
}

function mixedSelectField(
  label: string,
  options: string[],
  value: string | null,
  onChange: (v: string) => void,
): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'field';
  const span = document.createElement('span');
  span.textContent = label;
  const select = document.createElement('select');
  if (value === null) {
    const mixed = document.createElement('option');
    mixed.value = '__mixed__';
    mixed.textContent = 'Mixed';
    mixed.disabled = true;
    select.appendChild(mixed);
  }
  for (const optionValue of options) {
    const option = document.createElement('option');
    option.value = optionValue;
    option.textContent = optionValue;
    select.appendChild(option);
  }
  select.value = value ?? '__mixed__';
  select.addEventListener('change', () => {
    if (select.value !== '__mixed__') onChange(select.value);
  });
  wrap.append(span, select);
  return wrap;
}

/**
 * One range control over a clip's duration, with separate in and out thumbs.
 *
 * The two native inputs are overlaid on one visual track. This keeps both
 * thumbs keyboard-accessible while presenting one range slider, and the
 * inputs only receive pointer events on their thumbs so neither masks the
 * other. The values stay at least one frame-ish step apart.
 */
function trimRangeSlider(
  start: number,
  end: number,
  max: number,
  onInput: (edge: 'start' | 'end', value: number, start: number, end: number) => void,
  onCommit: (start: number, end: number) => void,
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'field trim-range-field';
  const span = document.createElement('span');
  span.textContent = 'Range';

  const slider = document.createElement('div');
  slider.className = 'trim-range-slider';
  const track = document.createElement('div');
  track.className = 'trim-range-track';
  const fill = document.createElement('div');
  fill.className = 'trim-range-fill';
  track.appendChild(fill);

  const makeInput = (edge: 'start' | 'end', value: number) => {
    const input = document.createElement('input');
    input.type = 'range';
    input.className = `trim-range-input trim-range-${edge}`;
    input.min = '0';
    input.max = String(max);
    input.step = '0.01';
    input.value = String(value);
    input.setAttribute('aria-label', edge === 'start' ? 'Trim start' : 'Trim end');
    return input;
  };
  const startInput = makeInput('start', start);
  const endInput = makeInput('end', end);
  const minimumGap = Math.min(0.05, max);

  const paint = () => {
    slider.style.setProperty('--trim-start', `${max > 0 ? (start / max) * 100 : 0}%`);
    slider.style.setProperty('--trim-end', `${max > 0 ? (end / max) * 100 : 100}%`);
  };
  const update = (edge: 'start' | 'end') => {
    if (edge === 'start') {
      start = Math.max(0, Math.min(Number(startInput.value), end - minimumGap));
      startInput.value = String(start);
      onInput(edge, start, start, end);
    } else {
      end = Math.min(max, Math.max(Number(endInput.value), start + minimumGap));
      endInput.value = String(end);
      onInput(edge, end, start, end);
    }
    paint();
  };

  // `input` fires continuously while dragging and must stay side-effect-free
  // on the store; `change` fires once on release and is when the deck commits.
  startInput.addEventListener('input', () => update('start'));
  endInput.addEventListener('input', () => update('end'));
  startInput.addEventListener('change', () => {
    update('start');
    onCommit(start, end);
  });
  endInput.addEventListener('change', () => {
    update('end');
    onCommit(start, end);
  });

  paint();
  slider.append(track, startInput, endInput);
  wrap.append(span, slider);
  return wrap;
}

/** In the layout editor the size field only reports what the theme gives. */
function lockSizeToTheme(sizeField: HTMLElement): void {
  const reason = 'Sizes are the deck\u2019s, not the layout\u2019s: change them under Theme \u203a Edit theme.';
  for (const control of sizeField.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) {
    control.disabled = true;
    control.title = reason;
  }
  sizeField.classList.add('theme-owned');
  sizeField.title = reason;
}

type ThemeTypeRole = ThemeTextRole;
/**
 * The roles an author picks. Heading and base still exist in the data --
 * imports and role detection tag them, and every theme carries their type --
 * but they are not offered here: heading rides along with title in the theme
 * panel, and base is the untagged default. A box that already carries one of
 * them shows it, so the dropdown never misreports a legacy deck.
 */
const ROLE_ORDER: ThemeTypeRole[] = ['title', 'body', 'caption'];
const ROLE_LABELS: Record<ThemeTypeRole, string> = {
  title: 'Title', heading: 'Heading', body: 'Body', caption: 'Caption', base: 'Base',
};
const ROLE_CLASS = /^role-(title|heading|body|caption|base)$/;

function button(label: string, onClick: () => void, variant = ''): HTMLButtonElement {
  const b = document.createElement('button');
  b.textContent = label;
  if (variant) b.className = variant;
  b.addEventListener('click', onClick);
  return b;
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function formatNumber(value: number, maxFractionDigits: number): string {
  const scale = 10 ** maxFractionDigits;
  return String(Math.round(value * scale) / scale);
}

function fontSizeValue(value: number): number {
  return Math.round(Math.max(6, Math.min(400, value)) * 10) / 10;
}

function commonValue<T>(values: T[]): T | null {
  if (values.length === 0) return null;
  return values.every((value) => Object.is(value, values[0])) ? values[0] : null;
}

function sharedValue<T>(values: T[]): { mixed: boolean; value: T | null } {
  if (values.length === 0) return { mixed: false, value: null };
  const mixed = !values.every((value) => Object.is(value, values[0]));
  return { mixed, value: mixed ? null : values[0] };
}
