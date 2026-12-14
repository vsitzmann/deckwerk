// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createLaserPointer, laserPointAt, validLaserPoint } from '../src/renderer/player/laserPointer.js';

/**
 * The laser pointer's dot (src/renderer/player/laserPointer.ts): where a
 * pointer is on a slide, which points a page accepts from another window,
 * and where the dot lands — including after the window, and so the slide,
 * has moved.
 */

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

describe('laser pointer', () => {
  afterEach(() => document.body.replaceChildren());

  it('reads a pointer as fractions of the slide, and nothing off it', () => {
    const box = rect(100, 50, 800, 450);
    expect(laserPointAt(box, 500, 275)).toEqual({ x: 0.5, y: 0.5 });
    expect(laserPointAt(box, 100, 50)).toEqual({ x: 0, y: 0 });
    expect(laserPointAt(box, 900, 500)).toEqual({ x: 1, y: 1 });
    expect(laserPointAt(box, 99, 275)).toBeNull();
    expect(laserPointAt(box, 500, 501)).toBeNull();
    expect(laserPointAt(rect(0, 0, 0, 0), 0, 0)).toBeNull();
  });

  it('accepts only points on the slide from another window', () => {
    expect(validLaserPoint({ x: 0.2, y: 0.9 })).toEqual({ x: 0.2, y: 0.9 });
    for (const bad of [null, undefined, 3, 'x', {}, { x: 0.5 }, { x: '0.5', y: 0.5 }, { x: Number.NaN, y: 0.5 },
      { x: 0.5, y: Number.POSITIVE_INFINITY }, { x: -0.01, y: 0.5 }, { x: 0.5, y: 1.01 }]) {
      expect(validLaserPoint(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('centres the dot on its point, follows the slide when the window resizes, and goes away', () => {
    let box = rect(100, 50, 800, 450);
    const laser = createLaserPointer(() => ({ getBoundingClientRect: () => box }) as HTMLElement);
    const dot = document.querySelector<HTMLElement>('.laser-pointer')!;
    const centre = () => {
      const size = Number.parseFloat(dot.style.width);
      return { x: Number.parseFloat(dot.style.left) + size / 2, y: Number.parseFloat(dot.style.top) + size / 2 };
    };
    expect(dot.hidden).toBe(true);

    laser.show({ x: 0.25, y: 0.5 });
    expect(dot.hidden).toBe(false);
    expect(centre()).toEqual({ x: 300, y: 275 });

    // Fullscreen, or the window moving to the projector: the slide is elsewhere and larger.
    box = rect(0, 0, 1920, 1080);
    window.dispatchEvent(new Event('resize'));
    expect(centre()).toEqual({ x: 480, y: 540 });

    // A malformed message hides it, as null does, and a resize does not bring it back.
    laser.show({ x: 2, y: 0.5 });
    expect(dot.hidden).toBe(true);
    window.dispatchEvent(new Event('resize'));
    expect(dot.hidden).toBe(true);

    laser.destroy();
    expect(document.querySelector('.laser-pointer')).toBeNull();
  });
});
