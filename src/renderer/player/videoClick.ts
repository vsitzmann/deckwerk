/**
 * The video a click on a presented slide is for, as in PowerPoint: a click on
 * a clip plays or pauses it instead of advancing. Used by the audience's
 * player and by Speaker View's live preview, so both answer a click alike.
 *
 * A caption or shape drawn over a clip takes the click first, so failing a
 * direct hit, the topmost visible clip under the pointer gets it. `isClip`
 * says which slide elements count; returns the element id.
 */
export function videoAtPointer(
  root: HTMLElement,
  event: MouseEvent,
  isClip: (node: HTMLElement) => boolean,
): string | null {
  const hit = (event.target as Element | null)?.closest?.<HTMLElement>('[data-element-id]');
  if (hit && root.contains(hit) && isClip(hit)) return hit.dataset.elementId ?? null;
  const nodes = [...root.querySelectorAll<HTMLElement>('[data-element-id]')].filter(isClip).reverse();
  for (const node of nodes) {
    if (getComputedStyle(node).visibility === 'hidden') continue;
    const box = node.getBoundingClientRect();
    if (event.clientX >= box.left && event.clientX <= box.right
      && event.clientY >= box.top && event.clientY <= box.bottom) {
      return node.dataset.elementId ?? null;
    }
  }
  return null;
}
