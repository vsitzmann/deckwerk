import { existsSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { z } from 'zod';
import { resolveAsset } from '../main/deckStore.js';
import type { AgentOperation } from '@shared/agent.js';
import type { Deck } from '@shared/deck.js';
import {
  planRelink, relinkDisplayName, relinkKindOfPath, relinkOperations, relinkPlanChanges, relinkRefusal,
  relinkUseCount, relinkWarningText, resolveRelinkSource,
} from '@shared/mediaRelink.js';

/**
 * `./deck asset relink` on a hosted deck: the agent has uploaded the new file
 * (`/api/upload`, as `./deck asset import` does) and names it here with the
 * file to replace. The swap follows the editor's rules (@shared/mediaRelink.ts)
 * and becomes small per-object operations, applied as one transaction
 * everyone sees: nothing here serialises, parses or copies the whole deck.
 *
 * Both paths are checked here, never trusted: the old one must be a file the
 * deck uses, the new one a file inside this deck's assets/ folder.
 */
export const MirrorRelinkRequestSchema = z.object({
  /** The file to replace, as the deck names it or as a person named it. */
  old: z.string().min(1),
  /** The uploaded file's deck-relative path, from `/api/upload`. */
  src: z.string().min(1),
  /** Only this object; omitted, every use. */
  elementId: z.string().min(1).optional(),
  /** What the upload measured, passed through from its reply. */
  width: z.number().positive().nullable().optional(),
  height: z.number().positive().nullable().optional(),
  duration: z.number().positive().nullable().optional(),
  waveform: z.unknown().optional(),
});

export type MirrorRelinkRequest = z.infer<typeof MirrorRelinkRequestSchema>;

export type MirrorRelinkResult =
  | { error: string; status: number }
  | { operations: AgentOperation[]; label: string | null; body: Record<string, unknown> };

export function mirrorRelinkAction(deck: Deck, deckDir: string, request: MirrorRelinkRequest): MirrorRelinkResult {
  const old = resolveRelinkSource(deck, request.old);
  if ('error' in old) return { status: 404, error: old.error };

  const src = request.src.replace(/^\.\//, '');
  let inside = false;
  try {
    // Inside assets/ after every `..` and symlink is resolved, and naming no
    // `..` at all: `assets/../deck.json` is in the deck but not in assets/.
    const abs = resolveAsset(deckDir, src);
    const fromAssets = relative(resolve(deckDir, 'assets'), abs);
    inside = !src.split(/[\\/]/).includes('..') && fromAssets !== '' && !fromAssets.startsWith('..')
      && !isAbsolute(fromAssets) && existsSync(abs);
  } catch {
    inside = false;
  }
  if (!inside) return { status: 400, error: `${request.src} is not a file in this deck's assets/ folder` };

  const oldKind = relinkKindOfPath(old.src);
  const newKind = relinkKindOfPath(src);
  const refusal = relinkRefusal(oldKind, newKind);
  if (refusal || !newKind) return { status: 400, error: `Cannot replace ${old.src}: ${refusal}` };

  const plan = planRelink(deck, old.src, {
    src,
    kind: newKind,
    width: request.width ?? null,
    height: request.height ?? null,
    duration: request.duration ?? null,
    waveform: request.waveform,
  }, request.elementId ? { elementId: request.elementId } : {});
  const body = {
    old: old.src,
    src,
    kind: newKind,
    uses: relinkUseCount(plan),
    elements: plan.elements.map((change) => change.before.id),
    slides: plan.slides,
    slideDesigns: plan.masters,
    warnings: relinkWarningText(plan),
  };
  if (plan.elementGone) return { status: 404, error: `No object ${request.elementId} in this deck` };
  if (src === old.src) {
    return { operations: [], label: null, body: { ...body, message: `${old.src} is back in assets/; every use shows it again.` } };
  }
  if (!relinkPlanChanges(plan)) {
    return {
      status: 404,
      error: request.elementId ? `Object ${request.elementId} does not show ${old.src}` : `Nothing in the deck uses ${old.src}`,
    };
  }
  const name = relinkDisplayName(old.src);
  return {
    operations: relinkOperations(deck, plan),
    label: request.elementId ? `Replace ${name} on one object` : `Replace ${name}`,
    body,
  };
}
