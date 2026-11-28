const SLIDE_FRAGMENT = '#deckwerk-slide=';

export function slideLinkHref(slideId: string): string {
  return SLIDE_FRAGMENT + encodeURIComponent(slideId);
}

export function slideIdFromHref(href: string): string | null {
  if (!href.startsWith(SLIDE_FRAGMENT)) return null;
  try {
    return decodeURIComponent(href.slice(SLIDE_FRAGMENT.length)) || null;
  } catch {
    return null;
  }
}
