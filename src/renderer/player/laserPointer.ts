import type { LaserPoint } from '@shared/ipc.js';

/**
 * The presenter's laser pointer: a red dot over a slide, placed by fractions
 * of the slide's own box, so the same point lands on the same spot of the
 * slide in Speaker View's small preview and on the projector.
 *
 * The dot is a fixed-position element of the page rather than a child of the
 * slide: the slide's stage is scaled and rebuilt as the show moves, and a dot
 * inside it would shrink with the preview or vanish on the next build. So it
 * is placed again whenever the window resizes, which moves the slide.
 */
export interface LaserPointer {
  /**
   * Show the dot at a point of the slide, or hide it. Anything that is not a
   * point on the slide (`null`, a malformed message) hides it.
   */
  show(at: unknown): void;
  destroy(): void;
}

/** Diameter as a share of the slide's width, so it reads the same at any size. */
const SIZE = 0.014;
const MIN_SIZE_PX = 8;

export function createLaserPointer(stage: () => HTMLElement | null): LaserPointer {
  const dot = document.createElement('div');
  dot.className = 'laser-pointer';
  dot.setAttribute('aria-hidden', 'true');
  dot.hidden = true;
  document.body.append(dot);
  let shown: LaserPoint | null = null;

  const place = (): void => {
    const box = shown ? stage()?.getBoundingClientRect() : null;
    if (!shown || !box || box.width === 0) {
      dot.hidden = true;
      return;
    }
    const size = Math.max(MIN_SIZE_PX, box.width * SIZE);
    dot.style.width = `${size}px`;
    dot.style.height = `${size}px`;
    dot.style.left = `${box.left + shown.x * box.width - size / 2}px`;
    dot.style.top = `${box.top + shown.y * box.height - size / 2}px`;
    dot.hidden = false;
  };
  window.addEventListener('resize', place);

  return {
    show(at) {
      shown = validLaserPoint(at);
      place();
    },
    destroy() {
      window.removeEventListener('resize', place);
      dot.remove();
    },
  };
}

/** Where a pointer is on a slide's box, or `null` when it is off the slide. */
export function laserPointAt(box: DOMRect, clientX: number, clientY: number): LaserPoint | null {
  if (box.width === 0 || box.height === 0) return null;
  return validLaserPoint({ x: (clientX - box.left) / box.width, y: (clientY - box.top) / box.height });
}

const onSlide = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 1;

/** A point on the slide, or `null`: commands cross windows, so they are checked rather than trusted. */
export function validLaserPoint(at: unknown): LaserPoint | null {
  const { x, y } = (at ?? {}) as Partial<Record<keyof LaserPoint, unknown>>;
  return onSlide(x) && onSlide(y) ? { x, y } : null;
}
