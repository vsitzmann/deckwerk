import { z } from 'zod';
import { renameRetiredFields } from './fieldAliases.js';
import { normalizeHtmlLineHeights, normalizeStyleLineHeight } from './lineHeight.js';
import { mediaFragmentTrim, withoutFragment } from './mediaFragment.js';

/**
 * The deck format. This schema is the single source of truth: `deck.json` is
 * validated against it on load, and every other module derives its types from
 * here rather than declaring its own.
 *
 * Geometry is absolute pixels on a fixed canvas (default 1920x1080). The player
 * scales the whole stage with one CSS transform, so nothing downstream ever has
 * to reason about viewport size.
 */

const Id = z.string().min(1);

const ThemeFontRoleSchema = z.object({
  family: z.string(),
  size: z.number().positive(),
  weight: z.number(),
  lineHeight: z.number().positive(),
  letterSpacing: z.string(),
  color: z.string().optional(),
});

export const ThemeStyleSchema = z.object({
  fonts: z.object({
    title: ThemeFontRoleSchema,
    heading: ThemeFontRoleSchema,
    body: ThemeFontRoleSchema,
    caption: ThemeFontRoleSchema,
    base: ThemeFontRoleSchema,
  }),
  palette: z.array(z.string()),
  colors: z.object({
    background: z.string(),
    text: z.string(),
    muted: z.string(),
    accent: z.string(),
  }),
});

/**
 * The theme the author last applied, and which of its properties they took.
 *
 * `themeStyle` records the deck's *defaults*; this records the *choice*. They
 * come apart whenever a theme is applied to slides rather than deck-wide: that
 * writes the theme onto those slides inline and leaves the deck defaults alone,
 * so without this a slide created afterwards would have no way of knowing which
 * theme its siblings are wearing.
 */
const ThemeSelectionSchema = z.object({
  /** Preset id from shared/themes.ts. */
  preset: z.string(),
  roles: z.array(z.enum(['title', 'heading', 'body', 'caption', 'base']))
    .default(['title', 'body', 'caption']),
  fontFamily: z.boolean().default(false),
  fontWeight: z.boolean().default(false),
  typeScale: z.boolean().default(false),
  textColor: z.boolean().default(false),
  objectColors: z.boolean().default(false),
});

/**
 * One message in a comment thread on a slide or an element. Comments live in
 * deck.json so they survive download and export, but they are review state,
 * not content: they change only through the `updateComments` operation, which
 * merges by comment id, and undo never touches them (shared/comments.ts).
 *
 * A thread is a root comment (no `parentId`) and the replies that name it.
 * The root's `resolved` is the thread's. `ts` and `edited` are ISO-8601.
 */
export const CommentSchema = z.object({
  id: Id,
  author: z.string().default(''),
  /** Who wrote it, on an access-controlled server; decides who may edit it. */
  login: z.string().optional(),
  text: z.string(),
  ts: z.string(),
  edited: z.string().optional(),
  resolved: z.boolean().default(false),
  resolvedBy: z.string().optional(),
  /** The root comment this replies to. */
  parentId: Id.optional(),
});

/** Shared geometry for every element. */
const BaseElement = z.object({
  id: Id,
  x: z.number(),
  y: z.number(),
  w: z.number().positive(),
  h: z.number().positive(),
  /** Clockwise degrees about the element's centre. */
  rot: z.number().default(0),
  /**
   * Mirrored left to right (`flipX`) or top to bottom (`flipY`) in the
   * element's own frame, before `rot` turns it, so the box itself never moves.
   * Absent means not flipped. Lines, arrows and braces ignore both: their
   * flip is folded into their endpoints instead (see flip.ts).
   */
  flipX: z.boolean().optional(),
  flipY: z.boolean().optional(),
  /** Paint order within the slide; ties break on array order. */
  z: z.number().int().default(0),
  opacity: z.number().min(0).max(1).default(1),
  /** CSS classes hooking this element up to theme.css. */
  class: z.array(z.string()).default([]),
  /**
   * Inline style escape hatch, applied after classes. A `line-height` is
   * stored as a ratio of the font size (see lineHeight.ts), so it is
   * converted here, on every parse, from a length stated beside a px size.
   */
  style: z.record(z.string()).default({}).transform(normalizeStyleLineHeight),
  /** Explicit identity shared by elements manually paired for Morph. */
  morphId: z.string().nullable().optional(),
  /** Stable ancestry retained when an object is duplicated, for opt-in Auto-pair. */
  lineageId: z.string().nullable().optional(),
  /** Source object in a fixed layout master; synchronized copies are read-only on slides. */
  layoutMasterId: z.string().optional(),
  /** Discussion attached to this element; absent when there is none. */
  comments: z.array(CommentSchema).optional(),
});

export const MediaEffectSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('blur'), radius: z.number().min(0).max(200) }),
  z.object({ type: z.literal('posterize'), levels: z.number().int().min(2).max(32) }),
  z.object({ type: z.literal('grayscale'), amount: z.number().min(0).max(1) }),
  z.object({
    type: z.literal('gaussianNoise'),
    /** Linear blend: zero is the source paint and one is noise only. */
    amount: z.number().min(0).max(1),
    /** Normalised spatial-frequency cutoff; larger values produce finer grain. */
    frequencyCutoff: z.number().min(0.001).max(1),
  }),
]);

const TextElement = BaseElement.extend({
  type: z.literal('text'),
  /** Inline HTML. Fonts and sizes are expected to come from theme.css. */
  html: z.string().default('').transform(normalizeHtmlLineHeights),
  /**
   * CSS applied directly to the inner text-content node rather than the
   * positioned element wrapper. This is the escape hatch for glyph paint
   * such as gradient text, clipping and text strokes that cannot work through
   * inherited wrapper CSS alone.
   */
  contentStyle: z.record(z.string()).optional()
    .transform((style) => style && normalizeStyleLineHeight(style)),
  /** Shrink text as needed to keep it inside its box; never enlarge past its authored size. */
  autoFit: z.boolean().optional(),
  /**
   * The box hugs its text: lines break only where the author wrote a break,
   * and the editor keeps `w`/`h` at the laid-out size of the text, anchored
   * at the edge its alignment names (left, centre or right) and at its top.
   * A label rather than a column of prose. Resizing the box by hand turns it
   * back into an ordinary wrapping box. Implies no auto-fit.
   */
  autoSize: z.boolean().optional(),
  /**
   * A text object whose sole authored child is a table. Keeping the cell HTML
   * in the existing rich-text field preserves editing and formatting, while
   * this structured layout record makes the object behave like a native slide
   * table instead of an arbitrary text box.
   *
   * Column widths are positive relative weights. The renderer normalises them
   * to percentages, so changing the outer width scales every column and moving
   * an internal divider only changes its two neighbours.
   *
   * Formatting deliberately stays in HTML/CSS: the element's classes style
   * its wrapper and classes or inline styles on table rows/cells stay in html.
   * This keeps fills, borders, padding and typography fully agent-editable.
   */
  table: z.object({
    columnWidths: z.array(z.number().positive()).min(1),
    /** Grow and shrink the element height to its laid-out rows. */
    autoHeight: z.boolean().default(true),
  }).optional(),
  /**
   * Disable automatic line wrapping: lines break only where the author wrote
   * a break. Overlong lines are compressed by the auto-fit shrink (which this
   * flag implies) rather than wrapped.
   */
  noWrap: z.boolean().optional(),
  /**
   * How a no-wrap box compresses an overlong line. 'shrink' (the default)
   * reduces the font size uniformly, preserving the glyphs' aspect ratio;
   * 'condense' keeps the font size and squeezes the type horizontally.
   * Only meaningful with noWrap.
   */
  noWrapMode: z.enum(['shrink', 'condense']).optional(),
  /**
   * Vertical gap in px between paragraphs and between bullet list items.
   * Unset keeps the theme's default spacing.
   */
  paragraphSpacing: z.number().min(0).optional(),
  align: z.enum(['left', 'center', 'right', 'justify']).default('left'),
  valign: z.enum(['top', 'middle', 'bottom']).default('top'),
  /** Ordered, non-destructive visual effects. Order is significant. */
  effects: z.array(MediaEffectSchema).optional(),
  /** Required semantic slot when this text is a fixed layout placeholder. */
  layoutPlaceholder: z.enum(['title', 'body']).optional(),
  /**
   * CSS properties the author set on the whole box deliberately (bold, a
   * chosen face, a colour). The rest of `style` may be copies the app wrote
   * to pin the box while the theme changed under it. The theme may replace
   * those copies; it never touches an override. A box with any override is
   * shown as "Body+", InDesign-style, and "Follow theme" clears them.
   */
  overrides: z.array(z.string()).optional(),
});

/**
 * The fit media gets when it is put on a slide: 'contain', i.e. "Keep aspect
 * ratio" on, so a resize keeps the picture's proportions and Shift frees
 * them. Cropping is free whatever this says (Shift locks it), since a crop
 * reshapes the window, never the picture.
 */
export const NEW_MEDIA_FIT = 'contain' as const;

const ImageElement = BaseElement.extend({
  type: z.literal('image'),
  /** Deck-relative path, e.g. "assets/fig.png". */
  src: z.string(),
  fit: z.enum(['contain', 'cover', 'fill']).default('contain'),
  alt: z.string().default(''),
  /**
   * Shape of the element box's mask. 'circle' clips the visible window to the
   * box's inscribed ellipse, so the editor squares the box when it turns the
   * mask on and hands the picture to `sourceBox` at its own aspect ratio --
   * that is what makes the crop a true circle instead of an oval, and what
   * gives Keynote-style "shift the photo behind a circular mask" editing.
   * Absent means rectangular.
   */
  maskShape: z.enum(['rect', 'circle']).optional(),
  /** Ordered, non-destructive visual effects. Order is significant. */
  effects: z.array(MediaEffectSchema).optional(),
  borderColor: z.string().nullable().optional(),
  borderWidth: z.number().min(0).optional(),
  borderRadius: z.number().min(0).optional(),
  /**
   * The upper layer of a before/after wipe, exactly as on a video: a still
   * over a still, or a still over a clip. See `compare` on VideoElement.
   */
  compare: z.enum(['wipe']).optional(),
  wipe: z.number().min(0).max(1).optional(),
  /**
   * A crop, expressed as where the *whole* image sits relative to this
   * element's box. The element box is the visible window; anything outside it
   * is clipped.
   *
   * This is how Keynote's masks survive import: Keynote keeps the full image
   * (often far larger than the slide) and a separate mask rectangle, so a
   * cropped figure cannot be represented by the element box alone.
   */
  sourceBox: z
    .object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() })
    .nullable()
    .default(null),
});

export const VideoCaptionsSchema = z.object({
  name: z.string(),
  cues: z.array(z.object({
    start: z.number().finite().nonnegative(),
    end: z.number().finite().positive(),
    text: z.string(),
  }).refine(cue => cue.end > cue.start)).min(1),
});

const VideoElement = BaseElement.extend({
  type: z.literal('video'),
  src: z.string(),
  fit: z.enum(['contain', 'cover', 'fill']).default('contain'),
  /** Shape of the element box's mask; same semantics as on images. */
  maskShape: z.enum(['rect', 'circle']).optional(),
  autoplay: z.boolean().default(true),
  loop: z.boolean().default(true),
  muted: z.boolean().default(true),
  controls: z.boolean().default(false),
  /** Ordered, non-destructive visual effects. Order is significant. */
  effects: z.array(MediaEffectSchema).optional(),
  borderColor: z.string().nullable().optional(),
  borderWidth: z.number().min(0).optional(),
  borderRadius: z.number().min(0).optional(),
  /** Non-destructive in/out points in seconds; `end: null` means end of file. */
  start: z.number().min(0).default(0),
  end: z.number().min(0).nullable().default(null),
  /**
   * How fast the clip plays, as a multiple of normal speed (2 = twice as fast,
   * 0.5 = half). Absent means 1. Non-destructive like the trim: the file is
   * untouched, `start`/`end` stay in the file's own seconds, and the
   * presenter's live speed keys multiply it. Read it through `videoSpeed`.
   */
  playbackRate: z.number().positive().optional(),
  /** WebVTT cues use source seconds, including when a clip is trimmed. */
  captions: VideoCaptionsSchema.optional(),
  /** Paused frame in editing mode, in source seconds. Absent follows the trim start. */
  editingPreviewTime: z.number().finite().min(0).optional(),
  poster: z.string().nullable().default(null),
  /**
   * Videos on a slide that share a sync group play from one clock while
   * presenting: one of them keeps time and the rest follow it, measured from
   * each one's own in-point, so a real clip and its simulation stay
   * frame-matched however long the talk dwells on them.
   */
  syncGroup: z.string().min(1).optional(),
  /**
   * How long a sync group runs when its clips differ in length (each clip's
   * length being its trim window): `shortest` (the default) ends, or loops,
   * with the shortest clip, cutting the rest; `hold` runs to the longest,
   * shorter clips freezing on their last frame; `black` runs to the longest,
   * shorter clips going black. Like `syncGroup` it is written on every member;
   * the first member in z that carries it decides (src/shared/compare.ts).
   */
  syncLength: z.enum(['shortest', 'hold', 'black']).optional(),
  /**
   * A before/after wipe. On the upper of two pictures stacked in one box,
   * `compare: 'wipe'` shows this one only left of a vertical divider and
   * whatever lies beneath it (usually its sync partner, or a still) right of
   * it. `wipe` is where the divider sits, as a fraction of the box's width
   * (default 0.5); the presenter can drag it while presenting, which moves the
   * divider on screen without editing the deck. Set on the top layer only, so
   * there is one position and nothing to disagree about; the helpers that
   * read, write and arrange it live in src/shared/compare.ts.
   */
  compare: z.enum(['wipe']).optional(),
  wipe: z.number().min(0).max(1).optional(),
  /**
   * Crop, expressed exactly as on an image: where the *whole* video sits
   * relative to this element's box, which acts as the visible window.
   *
   * Cropping is done in CSS rather than by re-encoding, so it is instant,
   * reversible and editable later. The cost is that an export still ships the
   * full source file, which is an accepted trade.
   */
  sourceBox: z
    .object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() })
    .nullable()
    .default(null),
});

/**
 * How an audio clip shows on the slide.
 *
 * `waveform` draws the clip's waveform with a play button beside it, as audio
 * results are shown on a project page; the part already played is drawn in
 * the accent colour. `icon` is what Keynote and PowerPoint do: a speaker icon,
 * with a small control bar under it while presenting when `controls` is on,
 * and nothing at all while presenting when it is off.
 */
export const AUDIO_DISPLAYS = ['waveform', 'icon'] as const;
export type AudioDisplay = (typeof AUDIO_DISPLAYS)[number];

const WaveLevel = z.number().int().min(0).max(63);

/**
 * A sound: music, a voice, a sonified signal. It plays from a build (a new
 * clip gets a click build that plays it) or from its own play button.
 */
const AudioElement = BaseElement.extend({
  type: z.literal('audio'),
  src: z.string(),
  display: z.enum(AUDIO_DISPLAYS).default('waveform'),
  /**
   * Whoever is presenting can play, pause and seek the clip themselves: the
   * waveform's play button and scrubbing, or the icon's control bar.
   */
  controls: z.boolean().default(true),
  /** Play as soon as the clip is on screen, without a build. */
  autoplay: z.boolean().default(false),
  loop: z.boolean().default(false),
  /** Non-destructive in/out points in seconds; `end: null` means end of file. */
  start: z.number().min(0).default(0),
  end: z.number().min(0).nullable().default(null),
  /** As on a video: a multiple of normal speed, absent meaning 1. Read it through `videoSpeed`. */
  playbackRate: z.number().positive().optional(),
  /**
   * The waveform as drawn, measured when the clip was added (shared/audio.ts
   * `Waveform`): for each of a run of equal slices of the file, how far the
   * signal reaches above and below the centre line and its RMS loudness, in
   * whole steps 0..63, the loudest sample being 63. Absent, the renderers
   * measure it from the file themselves.
   */
  waveform: z.object({
    max: z.array(WaveLevel),
    min: z.array(WaveLevel),
    rms: z.array(WaveLevel),
  }).refine((wave) => wave.min.length === wave.max.length && wave.rms.length === wave.max.length, {
    message: 'waveform max, min and rms must be the same length',
  }).optional(),
  /** Colour of the waveform's played part and of its button; absent, the deck's accent. */
  color: z.string().nullable().optional(),
});

/** The speeds a video may play at; Chromium plays 1/16× to 16×, WebKit no wider. */
export const MIN_VIDEO_SPEED = 0.0625;
export const MAX_VIDEO_SPEED = 16;

/** The speed a video or audio element plays at, 1 when it stores none. */
export function videoSpeed(el: { playbackRate?: number }): number {
  const rate = el.playbackRate;
  if (rate === undefined || !Number.isFinite(rate) || rate <= 0) return 1;
  return Math.min(MAX_VIDEO_SPEED, Math.max(MIN_VIDEO_SPEED, rate));
}

/** The ways a path's stroke can be drawn; the first is the default. */
export const STROKE_STYLES = ['pen', 'brush', 'pencil', 'marker'] as const;
export type StrokeStyle = (typeof STROKE_STYLES)[number];

/** The broken strokes; a stroke with none is solid. */
export const STROKE_DASHES = ['dashed', 'dotted'] as const;
export type StrokeDash = (typeof STROKE_DASHES)[number];

/**
 * The shapes an arrowhead comes in: `triangle`, the solid head every arrow
 * always had; `curved`, its sides bowed in so the tip is needle-sharp and the
 * barbs sweep back, over a notched base; `stealth`, straight sides and a
 * deeper notch; and `open`, a chevron of two strokes as wide as the line.
 */
export const ARROW_HEADS = ['triangle', 'curved', 'stealth', 'open'] as const;
export type ArrowHead = (typeof ARROW_HEADS)[number];

const ShapeElement = BaseElement.extend({
  type: z.literal('shape'),
  shape: z.enum(['rect', 'ellipse', 'line', 'arrow', 'path', 'brace']),
  fill: z.string().nullable().default(null),
  /**
   * A two-colour gradient: from `fill` to `to`, running in `angle` degrees
   * counter-clockwise from the right (270 is top to bottom), like the shadow
   * direction. Absent or null is a flat fill.
   */
  fillGradient: z.object({
    to: z.string(),
    angle: z.number().default(270),
    kind: z.enum(['linear', 'radial']).default('linear'),
  }).nullable().optional(),
  stroke: z.string().nullable().default(null),
  strokeWidth: z.number().min(0).default(2),
  radius: z.number().min(0).default(0),
  /**
   * SVG path data, for `shape: "path"`. This is how imported vector art and
   * Keynote connector lines keep their real geometry instead of degrading to a
   * bounding box.
   */
  path: z.string().nullable().default(null),
  /** Coordinate space `path` is drawn in; scaled to the element box on render. */
  pathSize: z
    .object({ w: z.number().positive(), h: z.number().positive() })
    .nullable()
    .default(null),
  /**
   * How a path's stroke is drawn: `pen` (absent too) a clean even line,
   * `brush` swelling in the middle and tapering at its ends, `pencil` thin,
   * grainy and a little translucent, `marker` a flat, see-through
   * highlighter. Lines, arrows and paths take it; see `strokeStyles.ts`.
   */
  strokeStyle: z.enum(STROKE_STYLES).optional(),
  /** A dashed or a dotted stroke; absent is solid. */
  strokeDash: z.enum(STROKE_DASHES).optional(),
  arrowStart: z.boolean().default(false),
  arrowEnd: z.boolean().default(false),
  /**
   * Arrowhead length in the shape's own units (canvas pixels for a line).
   * Absent means six times the stroke width. A head is never drawn shorter
   * than the line is wide: at that size the line simply ends in a point.
   */
  arrowSize: z.number().positive().optional(),
  /**
   * The shape of the arrowhead on each end (see `ARROW_HEADS`), drawn only
   * where `arrowStart`/`arrowEnd` puts one. Absent is the solid triangle;
   * read and write them through `headOf`/`setHead` in lineFamily.ts.
   */
  startHead: z.enum(ARROW_HEADS).optional(),
  endHead: z.enum(ARROW_HEADS).optional(),
  /**
   * How an open line ends, when not in an arrowhead (`arrowStart` and
   * `arrowEnd` say where those are, and an arrowhead wins): `dot`, a round
   * dot on the end, or `bar`, a short stroke across it. Absent is a plain
   * end. Every open line takes them — a line, an arrow, a curve, a path
   * drawn with the pen or the pencil; read and write them through
   * `capOf`/`setCap` in lineFamily.ts.
   */
  startCap: z.enum(['dot', 'bar']).optional(),
  endCap: z.enum(['dot', 'bar']).optional(),
  /** Absolute canvas-space control point for an editable quadratic curve. */
  control: z.object({ x: z.number(), y: z.number() }).nullable().optional(),
  /**
   * For `shape: "brace"`: how far the brace's point stands off the chord
   * between its two endpoints, in canvas pixels along the element's own +y
   * (down when unrotated). The sign is which way it points; half the
   * magnitude is the radius of all four curls. Absent means the default.
   */
  braceDepth: z.number().optional(),
});

/** Escape hatch: arbitrary markup that still drags and resizes like anything else. */
const HtmlElement = BaseElement.extend({
  type: z.literal('html'),
  html: z.string().default(''),
  /** Isolate new fidelity fallbacks in a ShadowRoot. Old HTML stays unisolated. */
  sandboxed: z.boolean().optional(),
  /** Styles captured from the authored document and scoped by the ShadowRoot. */
  css: z.string().optional(),
  /** Human-readable reason this region could not become native objects. */
  fallbackReason: z.string().optional(),
});

/**
 * A sandboxed web page — an interactive chart, a demo, a Claude artifact —
 * shown live inside its box. The document is a deck-relative HTML file under
 * `assets/`; it runs in an `<iframe sandbox="allow-scripts">`, so it can use
 * JavaScript but never reaches the deck, the app, or another slide. Previews
 * and print show `poster` when there is one.
 */
const WebElement = BaseElement.extend({
  type: z.literal('web'),
  /** Deck-relative path to a complete HTML document, normally `assets/web/…html`. */
  src: z.string(),
  /** Deck-relative still used wherever the page cannot run (PDF, thumbnails). */
  poster: z.string().nullable().default(null),
  /** Whether the page receives pointer input while presenting. Off, clicks advance the deck. */
  interactive: z.boolean().default(true),
  /** Accessible name and inspector label for the embedded page. */
  title: z.string().default(''),
});

/**
 * Source code, shown as a syntax-highlighted block.
 *
 * The code is stored exactly as written — indentation, tabs and blank lines
 * are content — and highlighted with Shiki wherever the element renders
 * (shared/codeHighlight.ts), from grammars and colour schemes bundled with
 * the app, so a talk highlights the same with or without a network. Nothing
 * about the colours is stored: changing `scheme` or `language` re-colours
 * the same text, and the `deck` scheme follows the deck's theme colours.
 */
const CodeElement = BaseElement.extend({
  type: z.literal('code'),
  /** The source text, verbatim. Lines are split on `\n`. */
  code: z.string().default(''),
  /**
   * Grammar id, e.g. `python`, `cuda`, `bash` (CODE_LANGUAGES in
   * shared/codeBlocks.ts). A string rather than an enum so a deck naming a
   * language this build does not know still opens; it renders as plain text.
   */
  language: z.string().default('plaintext'),
  /**
   * Colour scheme id, e.g. `github-dark` or `deck` (CODE_SCHEMES in
   * shared/codeBlocks.ts). Unknown ids render in the default scheme.
   */
  scheme: z.string().default('github-dark'),
  /** Type size in canvas pixels; line height and padding scale with it. */
  fontSize: z.number().positive().default(28),
  /** A gutter of line numbers down the left edge. */
  lineNumbers: z.boolean().default(false),
});

/**
 * Produced by the Keynote importer when it meets an object it cannot map.
 * Carries the original geometry so the slide stays laid out correctly, and
 * renders as a labelled dashed box so the gap is visible rather than silent.
 */
const UnsupportedElement = BaseElement.extend({
  type: z.literal('unsupported'),
  /** Originating archive type, e.g. "TSD.ChartArchive". */
  originalType: z.string().default('unknown'),
  note: z.string().default(''),
});

export const ElementSchema = z.discriminatedUnion('type', [
  TextElement,
  ImageElement,
  VideoElement,
  AudioElement,
  ShapeElement,
  HtmlElement,
  WebElement,
  CodeElement,
  UnsupportedElement,
]);

const SlideBackgroundSchema = z.object({
  color: z.string().nullable().default(null),
  image: z.string().nullable().default(null),
});

const LayoutMasterSchema = z.object({
  background: SlideBackgroundSchema.default({ color: null, image: null }),
  elements: z.array(ElementSchema).default([]),
});

/**
 * Timeline entries are `trigger + action` pairs evaluated in array order.
 *
 * v1 implements the `click`/`afterPrev` triggers and the `appear`/`play`
 * actions; the rest are accepted by the schema so that richer animations can
 * land later without a format migration.
 */
export const TriggerSchema = z.object({
  on: z.enum(['click', 'afterPrev', 'withPrev', 'mediaEnd']),
  /** Element whose event we wait on. Required for `mediaEnd`. */
  ref: Id.nullable().default(null),
  /** Milliseconds to wait after the trigger fires. */
  delay: z.number().min(0).default(0),
});

export const ActionSchema = z.object({
  type: z.enum([
    'appear',
    'disappear',
    'play',
    'pause',
    'seek',
    'addClass',
    'removeClass',
    // An equation's marked terms, revealed or coloured one per step (see
    // shared/equationTerms.ts), and the emphases a term or an object can
    // take: a pulse, a jiggle and a pop.
    'terms',
    'pulse',
    'jiggle',
    'pop',
    'lines',
  ]),
  target: Id,
  /**
   * Seconds for `seek`; class name for `addClass`/`removeClass`. On `appear`,
   * `"byParagraph"` reveals text a paragraph at a time and `"draw"` draws a
   * line or arrow in from its start to its end. On `appear` or `disappear`,
   * `"dissolve"` fades the element in or out and `"blur"` brings it into (or
   * takes it out of) focus as it fades. On `appear`, `"pop"` grows the
   * element in from smaller, overshoots a little and settles.
   *
   * On `pulse` of a whole object, `"lift"` also casts a drop shadow at the
   * peak and paints the object over its neighbours while it is up.
   *
   * On `lines` (a code element only; shared/codeBlocks.ts), what happens to
   * the lines it names: `"appear"` (default) reveals them, `"highlight"`
   * tints them and `"dim"` fades every other line. A highlight or a dim holds
   * until the block's next one replaces it, or a reveal ends it.
   */
  value: z.union([z.number(), z.string()]).nullable().default(null),
  /** On a byParagraph appearance, give each nested list item its own step. */
  revealSubBullets: z.boolean().optional(),
  /** Milliseconds an animated build takes (`"draw"`, `"dissolve"`, `"blur"`, `"pop"`). */
  duration: z.number().min(0).optional(),
  /** On a `"pop"`: the size it grows from, as a fraction of its own (default 0.6). */
  popFrom: z.number().min(0).max(1).optional(),
  /** On a `"pop"`: the size it overshoots to before settling at 1 (default 1.06). */
  popPeak: z.number().min(1).max(2).optional(),
  /**
   * The equation term a `terms` action or an emphasis (`pulse`, `jiggle`,
   * `pop`) acts on: the label of a `\step{label}{…}`
   * (`\htmlClass{step-label}{…}`) marker in the target's TeX. Absent, a
   * `terms` action steps through every term in order — one step each, like a
   * by-paragraph reveal — and an emphasis moves the whole object. On
   * `terms`, `value` is `"appear"` (default) or `"color"`.
   */
  term: z.string().regex(/^[A-Za-z0-9_-]+$/).optional(),
  /**
   * The code lines a `lines` action acts on, 1-based: `"3"`, `"3-5"` or
   * `"3-5,8"`. Absent, it steps through every line of the block in order —
   * one step per line, like a by-paragraph reveal.
   */
  lines: z.string().regex(/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/).optional(),
  /**
   * The colour a `terms` action with value `"color"` paints its terms, or a
   * `lines` highlight tints its lines.
   */
  color: z.string().optional(),
  /** How far a `pulse` (default 1.6) or a `pop` (default 1.3) enlarges its target at the peak. */
  scale: z.number().min(1).max(4).optional(),
  /**
   * How softly an emphasis moves, 0 to 1. On `pulse` and `pop`, 0 is a sharp
   * snap out of rest and back into it, and 1 a fully smooth ease at both
   * ends (defaults 0.8 and 1); on `jiggle`, how fast the swings die out, 0
   * hardly at all and 1 quickly (default 0.5).
   */
  damping: z.number().min(0).max(1).optional(),
});

export const TimelineEntrySchema = z.object({
  id: Id,
  trigger: TriggerSchema,
  action: ActionSchema,
});

export const SlideSchema = z.object({
  id: Id,
  name: z.string().default(''),
  background: SlideBackgroundSchema.default({ color: null, image: null }),
  notes: z.string().default(''),
  /** Geometry preset; themes may decorate it but never own its positions. */
  layout: z.enum(['freeform', 'standard', 'title']).optional(),
  /** True while the concrete slide background mirrors its selected layout master. */
  layoutBackgroundInherited: z.boolean().optional(),
  /** Animate the transition from the preceding slide, including unpaired fades. */
  morphFromPrevious: z.boolean().optional(),
  /** Duration of the Morph transition from the preceding slide, in milliseconds. */
  morphDuration: z.number().min(100).max(5000).optional(),
  /** Navigator nesting; has no effect on presentation order or visibility. */
  indentLevel: z.number().int().min(0).max(1).optional(),
  /** Kept in the deck and editable, but stepped over when presenting. */
  skipped: z.boolean().optional(),
  elements: z.array(ElementSchema).default([]),
  timeline: z.array(TimelineEntrySchema).default([]),
  /** Discussion attached to the slide as a whole; absent when there is none. */
  comments: z.array(CommentSchema).optional(),
});

/**
 * A theme the deck carries itself, indistinguishable from a built-in preset
 * once resolved.
 *
 * Presets in `shared/themes.ts` ship with the app; these ship with the deck,
 * so a theme an agent wrote for this talk travels in the deck folder and
 * survives being handed to someone else. Same shape as a built-in — id, name,
 * description, the five font roles, the swatch row and the four grounds — so
 * every surface that resolves a preset id finds one either way.
 */
export const CustomThemeSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'theme ids are lowercase, digits and dashes'),
  name: z.string().min(1),
  description: z.string().default(''),
  fonts: ThemeStyleSchema.shape.fonts,
  palette: z.array(z.string()),
  colors: ThemeStyleSchema.shape.colors,
});

export const DeckSchema = z.object({
  version: z.literal(1),
  title: z.string().default('Untitled'),
  canvas: z
    .object({ w: z.number().positive(), h: z.number().positive() })
    .default({ w: 1920, h: 1080 }),
  /** Deck-relative path to the stylesheet the user hand-edits. */
  theme: z.string().default('theme.css'),
  /** Installed theme preset id (see shared/themes.ts); null when none. */
  themePreset: z.string().nullable().default(null),
  /** Persistent deck defaults, composed property-by-property from theme presets. */
  themeStyle: ThemeStyleSchema.nullable().default(null),
  /** The last applied preset and properties, so new slides can match. */
  themeSelection: ThemeSelectionSchema.nullable().default(null),
  /**
   * Preset ids this deck has actually *worn*, most recently used first.
   *
   * Selecting a card in the gallery is not a use: only applying a theme to
   * slides and creating a slide under one write here. That is what lets the
   * picker point at the theme the author would go back to — the deck's real
   * previous look — rather than at whatever card they clicked through last.
   */
  themeHistory: z.array(z.string()).default([]),
  /** Deck-local theme presets, offered and applied exactly like the built-ins. */
  customThemes: z.array(CustomThemeSchema).default([]),
  /** Three fixed, deck-local layout masters. Null preserves legacy hard-coded layouts. */
  layoutMasters: z.object({
    freeform: LayoutMasterSchema,
    standard: LayoutMasterSchema,
    title: LayoutMasterSchema,
  }).nullable().default(null),
  /** Deck-wide motion curve for Morph transitions. */
  morphEasing: z.enum(['ease-in-out', 'ease-out', 'linear']).default('ease-in-out'),
  slides: z.array(SlideSchema).default([]),
});

export type Trigger = z.infer<typeof TriggerSchema>;
export type Action = z.infer<typeof ActionSchema>;
export type TimelineEntry = z.infer<typeof TimelineEntrySchema>;
export type SlideElement = z.infer<typeof ElementSchema>;
export type ElementType = SlideElement['type'];
export type TextEl = z.infer<typeof TextElement>;
export type MediaEffect = z.infer<typeof MediaEffectSchema>;
export type ImageEl = z.infer<typeof ImageElement>;
export type VideoEl = z.infer<typeof VideoElement>;
export type AudioEl = z.infer<typeof AudioElement>;
export type ShapeEl = z.infer<typeof ShapeElement>;
export type HtmlEl = z.infer<typeof HtmlElement>;
export type CodeEl = z.infer<typeof CodeElement>;
export type UnsupportedEl = z.infer<typeof UnsupportedElement>;
export type Slide = z.infer<typeof SlideSchema>;
export type Comment = z.infer<typeof CommentSchema>;
export type Deck = z.infer<typeof DeckSchema>;
export type ThemeStyle = z.infer<typeof ThemeStyleSchema>;
export type ThemeSelection = z.infer<typeof ThemeSelectionSchema>;
export type CustomTheme = z.infer<typeof CustomThemeSchema>;
export type LayoutMaster = z.infer<typeof LayoutMasterSchema>;

export const DECK_VERSION = 1 as const;

/**
 * Parse and normalise a deck, filling in every default. Throws with a readable,
 * path-annotated message rather than a raw ZodError dump.
 */
export function parseDeck(raw: unknown): Deck {
  const result = DeckSchema.safeParse(prepareDeck(raw));
  if (result.success) return result.data;
  throw invalidDeck(result.error.issues);
}

function prepareDeck(raw: unknown): unknown {
  return migrateVideoFragments(migrateDeckMorphDuration(renameRetiredFields(raw)));
}

function invalidDeck(issues: z.ZodIssue[]): Error {
  const details = issues
    .map((i) => `  ${i.path.join('.') || '<root>'}: ${i.message}`)
    .join('\n');
  return new Error(`deck.json is not valid:\n${details}`);
}

/**
 * A deck to show, never to save: what `parseDeck` reads, except that an
 * object or a build this version cannot read is left out rather than
 * refusing the whole deck. Returns what it left out, one line each.
 *
 * A player is often older than the deck it shows — a web export's own copy,
 * an app not yet updated opening a deck from a server — and one slide's
 * newer build used to leave every slide of the talk black. The editor still
 * parses strictly: dropping what it cannot read and then saving would lose it.
 */
export function parseDeckForPlayback(raw: unknown): { deck: Deck; dropped: string[] } {
  const prepared = prepareDeck(raw);
  const dropped: string[] = [];
  // Each pass drops what the last one failed on; a timeline entry whose
  // target went with its object is fine, the player skips missing targets.
  for (let pass = 0; pass < 100; pass += 1) {
    const result = DeckSchema.safeParse(prepared);
    if (result.success) return { deck: result.data, dropped };
    const slides = (prepared as { slides?: unknown }).slides;
    const doomed = new Map<string, { list: unknown[]; index: number; what: string }>();
    for (const issue of result.error.issues) {
      const [root, slideIndex, field, index] = issue.path;
      const slide = Array.isArray(slides) && typeof slideIndex === 'number'
        ? slides[slideIndex] as Record<string, unknown> | undefined : undefined;
      const list = root === 'slides' && slide && (field === 'elements' || field === 'timeline')
        && typeof index === 'number' && Array.isArray(slide[field]) ? slide[field] as unknown[] : null;
      if (!list || index as number >= list.length) throw invalidDeck(result.error.issues);
      const id = (list[index as number] as { id?: unknown } | null)?.id;
      const what = `slide ${(slideIndex as number) + 1}: ${field === 'elements' ? 'object' : 'build'}`
        + `${typeof id === 'string' ? ` ${id}` : ''} (${issue.path.slice(4).join('.') || 'itself'}: ${issue.message})`;
      doomed.set(`${slideIndex}.${field}.${index}`, { list, index: index as number, what });
    }
    // Highest index first, so splicing one leaves the others where they were.
    for (const { list, index, what } of [...doomed.values()].sort((a, b) => b.index - a.index)) {
      list.splice(index, 1);
      dropped.push(what);
    }
  }
  throw new Error('deck.json is not valid: too many unreadable objects and builds');
}

/**
 * Decks written before per-slide Morph timing stored one global duration.
 * Copy that value onto slides which do not already carry an explicit duration;
 * DeckSchema then strips the retired deck-level field from the parsed result.
 */
function migrateDeckMorphDuration(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const deck = raw as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(deck, 'morphDuration') || !Array.isArray(deck.slides)) return raw;
  const duration = deck.morphDuration;
  return {
    ...deck,
    slides: deck.slides.map((candidate) => {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return candidate;
      const slide = candidate as Record<string, unknown>;
      return Object.prototype.hasOwnProperty.call(slide, 'morphDuration')
        ? candidate
        : { ...slide, morphDuration: duration };
    }),
  };
}

/**
 * A video src carrying a media fragment (`assets/x.mp4#t=15,20`) loads as the
 * bare file with that trim in `start`/`end`, which is where the deck keeps it;
 * a trim the fields already state wins. Runs on the copy `renameRetiredFields`
 * made, so it edits in place.
 */
function migrateVideoFragments(raw: unknown): unknown {
  const slides = raw && typeof raw === 'object' ? (raw as { slides?: unknown }).slides : null;
  if (!Array.isArray(slides)) return raw;
  for (const slide of slides) {
    const elements = slide && typeof slide === 'object' ? (slide as { elements?: unknown }).elements : null;
    if (!Array.isArray(elements)) continue;
    for (const element of elements as Array<Record<string, unknown>>) {
      if (!element || element.type !== 'video' || typeof element.src !== 'string') continue;
      const trim = mediaFragmentTrim(element.src);
      if (!trim) continue;
      element.src = withoutFragment(element.src);
      if (!element.start) element.start = trim.start;
      if (element.end === undefined || element.end === null) element.end = trim.end;
    }
  }
  return raw;
}

/**
 * Inheritable text properties that must be mirrored from a text element's
 * inline `style` onto its `.text-content` node. The element's inline style
 * lives on the outer wrapper and reaches the text only by inheritance, so a
 * theme selector that targets the content node directly (e.g.
 * `.role-title .text-content { color: … }`) silently overrides it — the
 * imported colour disappears and the inspector's colour picker goes dead.
 * Mirroring the value as an inline style on the content node restores the
 * invariant that an element's own style always wins over theme CSS.
 *
 * `font-size` is deliberately absent: auto-fit owns that property on the
 * content node and clears it when disabled.
 */
export const MIRRORED_TEXT_STYLE_PROPERTIES = [
  'color',
  'font-family',
  'font-weight',
  'font-style',
  'letter-spacing',
  'line-height',
  'text-transform',
  'text-decoration',
] as const;

export function emptyDeck(title = 'Untitled'): Deck {
  return parseDeck({
    version: DECK_VERSION,
    title,
    canvas: { w: 1920, h: 1080 },
    theme: 'theme.css',
    slides: [{ id: 'slide-1', name: 'Slide 1' }],
  });
}
