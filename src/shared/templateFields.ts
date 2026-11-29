import type { DateFormat, Deck, Slide, TextEl } from './deck.js';
import { getLayoutMaster } from './layoutMasters.js';

export const VARIABLE_NAME = /^[A-Za-z][\w.-]*$/;
const FIELD = /\{\{\s*(slideNumber|section|date(?::(?:iso|dmy|short|medium|long|full|office(?:[1-9]|1[0-3])))?|var:[A-Za-z][\w.-]*)\s*\}\}/g;
const HTML_TAG = /<!--[^]*?-->|<\/?[a-zA-Z](?:[^>"']|"[^"]*"|'[^']*')*>/g;

export function hasTemplateFields(deck: Deck): boolean {
  const layouts = Object.values(deck.layoutMasters ?? {});
  return [...deck.slides, ...layouts].some(({ elements }) => elements.some(
    (element) => element.type === 'text' && element.html.includes('{{')
      && element.html.replace(HTML_TAG, '\0').search(FIELD) !== -1,
  ));
}

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\$/g, '\\$');
}

function sectionTitle(slide: Slide): string | null {
  const written = slide.elements.filter((element): element is TextEl => element.type === 'text'
    && !element.layoutMasterId && !element.class.includes('placeholder'));
  const title = written.find((element) => element.layoutPlaceholder === 'title')
    ?? written.find((element) => element.class.includes('role-title'));
  if (!title) return null;
  // Keep entities in the heading so it can be inserted into HTML as text.
  return title.html.replace(HTML_TAG, (tag) => /^<\/?(?:p|div|br|li)\b/i.test(tag) ? ' ' : '')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\s+/g, ' ').trim() || null;
}

function pad(number: number): string {
  return String(number).padStart(2, '0');
}

/** Numbered date and time fields use the orders and separators defined by Office. */
function officeDate(date: Date, format: number): string {
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const shortYear = pad(year % 100);
  const dateStyle = (options: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat('en-US', options).format(date);
  const numeric = `${pad(month)}/${pad(day)}/${year}`;
  const hours = date.getHours();
  const minutes = pad(date.getMinutes());
  const seconds = pad(date.getSeconds());
  const clock = `${pad(hours)}:${minutes}`;
  const meridiem = hours < 12 ? 'AM' : 'PM';
  const clock12 = `${hours % 12 || 12}:${minutes}`;
  switch (format) {
    case 2: return dateStyle({ weekday: 'long', month: 'long', day: '2-digit', year: 'numeric' });
    case 3: return `${pad(day)} ${dateStyle({ month: 'long' })} ${year}`;
    case 4: return dateStyle({ month: 'long', day: '2-digit', year: 'numeric' });
    case 5: return `${pad(day)}-${dateStyle({ month: 'short' })}-${shortYear}`;
    case 6: return `${dateStyle({ month: 'long' })} ${shortYear}`;
    case 7: return `${dateStyle({ month: 'short' })}-${shortYear}`;
    case 8: return `${numeric} ${clock12} ${meridiem}`;
    case 9: return `${numeric} ${clock12}:${seconds} ${meridiem}`;
    case 10: return clock;
    case 11: return `${clock}:${seconds}`;
    case 12: return `${clock12} ${meridiem}`;
    case 13: return `${clock12}:${seconds} ${meridiem}`;
    default: return numeric;
  }
}

export function formatTemplateDate(date: Date, format: DateFormat): string {
  const day = pad(date.getDate());
  const month = pad(date.getMonth() + 1);
  const year = date.getFullYear();
  if (format === 'iso') return `${year}-${month}-${day}`;
  if (format === 'dmy') return `${day}.${month}.${year}`;
  return new Intl.DateTimeFormat(undefined, { dateStyle: format }).format(date);
}

function fieldValue(deck: Deck, field: string, index: number, date: Date): string {
  if (field === 'slideNumber') return index < 0 ? '' : String(index + deck.firstSlideNumber);
  if (field === 'date') return escapeText(formatTemplateDate(date, deck.dateFormat));
  if (field.startsWith('date:office')) return officeDate(date, Number(field.slice(11)));
  if (field.startsWith('date:')) return escapeText(formatTemplateDate(date, field.slice(5) as DateFormat));
  const name = field.slice(4);
  return Object.hasOwn(deck.templateVariables, name) ? escapeText(deck.templateVariables[name]) : '';
}

function currentSection(deck: Deck, slide: Slide, index: number, date: Date): string {
  for (let at = index; at >= 0; at -= 1) {
    const candidate = at === index ? slide : deck.slides[at];
    if (candidate.sectionStart !== undefined) return escapeText(candidate.sectionStart);
    if (candidate.layout && getLayoutMaster(deck.layoutMasters, candidate.layout)?.startsSection) {
      const title = sectionTitle(candidate)?.replace(FIELD, (_token, field: string) =>
        field === 'section' ? '' : fieldValue(deck, field, at, date));
      if (title) return title;
    }
  }
  return '';
}

/** Resolve display text without modifying the authored HTML or the deck. */
export function slideWithTemplateFields(
  deck: Deck,
  slide: Slide,
  date = new Date(),
  fields: 'all' | 'position' = 'all',
): Slide {
  if (!slide.elements.some((element) => element.type === 'text' && element.html.includes('{{'))) return slide;
  const index = deck.slides.findIndex((candidate) => candidate.id === slide.id);
  let section: string | undefined;
  const fill = (text: string): string => text.replace(FIELD, (token, field: string) => {
    if (field === 'section') return section ??= currentSection(deck, slide, index, date);
    if (fields === 'position' && field !== 'slideNumber') return token;
    return fieldValue(deck, field, index, date);
  });

  let changed = false;
  const elements = slide.elements.map((element) => {
    if (element.type !== 'text' || !element.html.includes('{{')) return element;
    // Substitute only in text. Template values are escaped before insertion.
    let end = 0;
    let html = '';
    for (const tag of element.html.matchAll(HTML_TAG)) {
      html += fill(element.html.slice(end, tag.index)) + tag[0];
      end = tag.index + tag[0].length;
    }
    html += fill(element.html.slice(end));
    if (html === element.html) return element;
    changed = true;
    // A field in an imported layout slot is usable from the start. Keep the
    // authored placeholder flag for layout changes, but show the resolved text.
    return { ...element, html, class: element.class.filter((name) => name !== 'placeholder') };
  });
  return changed ? { ...slide, elements } : slide;
}
