import type { AssetImportProgress, ImportedAsset } from '@shared/ipc.js';
import { AUDIO_EXTS, IMAGE_EXTS, VIDEO_EXTS } from '@shared/media.js';
import { makeId } from '@shared/geometry.js';
import {
  applyRelinkPlan, planRelink, relinkDisplayName, relinkKindOfPath, relinkPlanChanges, relinkRefusal,
  relinkUseCount, type RelinkKind, type RelinkPlan, type RelinkTarget,
} from '@shared/mediaRelink.js';
import { showChoiceDialog, showConfirmDialog } from './confirmDialog.js';
import type { OperationHandle } from './operationProgress.js';
import type { EditorStore } from './store.js';

/**
 * Replace a media file, the people's way: right-click "Replace…" on one
 * object, the Media panel's "Replace…" for every use, and its "Find…" for a
 * file that has gone missing. Every path takes the same steps, in order:
 *
 *   1. pick a file (or take the one dropped on a Media panel row);
 *   2. refuse a file of the wrong kind by its name, before uploading anything;
 *   3. confirm, for "Replace everywhere", with the full count; and for a
 *      right-click on an object whose file is used elsewhere too, ask
 *      whether to change only it or every use;
 *   4. copy the file into the deck, with status-bar progress;
 *   5. check its kind again from what the import made of it (an iPhone photo
 *      arrives as HEIC and is stored as PNG);
 *   6. apply the change to the deck as it is *now*, as one undo step, so a
 *      collaborator's edit made during the upload is neither lost nor undone.
 *
 * The rules for what a swap changes live in `@shared/mediaRelink.ts`, shared
 * with the collaboration server and `slide-agent asset relink`.
 */

export type ReplaceMode = 'one' | 'everywhere' | 'find';
export type ReplaceOutcome = 'replaced' | 'cancelled' | 'refused' | 'failed' | 'unchanged';

/** The slice of `window.api` the flow uses; both shells provide it. */
interface ReplaceApi {
  importAssetFiles?: (files: File[], progressToken?: string) => Promise<ImportedAsset[]>;
  onAssetImportProgress?: (fn: (progress: AssetImportProgress) => void) => () => void;
}

export interface ReplaceRequest {
  store: EditorStore;
  mode: ReplaceMode;
  /** The deck-relative path being replaced. */
  oldSrc: string;
  /** What kind of file the old one is, so a wrong pick is refused before it uploads. */
  oldKind: RelinkKind;
  /** For `mode: 'one'`: the object to change. */
  elementId?: string;
  /** A file already chosen (dropped on a Media panel row); otherwise the file chooser opens. */
  file?: File;
  /** Uses the swap leaves alone, named in the confirmation: the theme, web pages. */
  untouchedUses?: string[];
  setStatusMessage: (text: string) => void;
  beginOperation?: (message: string) => OperationHandle;
  returnFocus?: HTMLElement | null;
}

const KIND_WORD: Record<RelinkKind, string> = { image: 'picture', video: 'video', audio: 'sound' };

function api(): ReplaceApi {
  return window.api as unknown as ReplaceApi;
}

/** What the file chooser offers for a kind of file. */
export function acceptFor(kind: RelinkKind): string {
  const exts = kind === 'image' ? IMAGE_EXTS : kind === 'video' ? VIDEO_EXTS : AUDIO_EXTS;
  return [`${kind}/*`, ...exts].join(',');
}

/**
 * Ask for one file with the platform's file chooser. Null when the person
 * cancels. The input stays in the document while it is open, marked
 * `data-media-replace-input`, so automated tests can hand it a file the way
 * the chooser would.
 */
export function chooseMediaFile(kind: RelinkKind): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = acceptFor(kind);
    input.hidden = true;
    input.dataset.mediaReplaceInput = kind;
    let settled = false;
    const finish = (file: File | null): void => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(file);
    };
    input.addEventListener('change', () => finish(input.files?.[0] ?? null), { once: true });
    input.addEventListener('cancel', () => finish(null), { once: true });
    document.body.appendChild(input);
    input.click();
  });
}

/** "3 slides", "1 slide and a slide design", "2 slide designs". */
export function placesLabel(plan: RelinkPlan): string {
  const parts: string[] = [];
  if (plan.slides.length > 0) parts.push(`${plan.slides.length} ${plan.slides.length === 1 ? 'slide' : 'slides'}`);
  if (plan.masters.length > 0) {
    parts.push(plan.masters.length === 1 ? 'a slide design' : `${plan.masters.length} slide designs`);
  }
  return parts.join(' and ') || 'nothing';
}

/** The extra notes a finished swap reports. */
export function warningText(plan: RelinkPlan): string[] {
  const notes: string[] = [];
  if (plan.warnings.includes('wipe')) notes.push('the two sides of the wipe may no longer line up');
  if (plan.warnings.includes('sync')) notes.push('videos playing in sync may now run a different length');
  return notes;
}

function targetOf(asset: ImportedAsset): RelinkTarget {
  return {
    src: asset.src,
    kind: asset.kind,
    width: asset.width,
    height: asset.height,
    duration: asset.duration,
    waveform: asset.waveform ?? undefined,
  };
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

/** Copy the file in, reporting upload and processing progress on the status bar. */
async function importOne(file: File, operation: OperationHandle | undefined): Promise<ImportedAsset> {
  const bridge = api();
  if (!bridge.importAssetFiles) throw new Error('This window cannot add files.');
  const token = makeId('replace');
  const stop = bridge.onAssetImportProgress?.((progress) => {
    if (progress.token !== token) return;
    const verb = progress.phase === 'upload' ? 'Uploading' : 'Preparing';
    operation?.update(`${verb} ${file.name}…`, progress.ratio);
  });
  try {
    const [asset] = await bridge.importAssetFiles([file], token);
    if (!asset) throw new Error(`${file.name} could not be added.`);
    return asset;
  } finally {
    stop?.();
  }
}

export async function replaceMedia(request: ReplaceRequest): Promise<ReplaceOutcome> {
  const { store, oldSrc, oldKind, setStatusMessage } = request;
  let mode = request.mode;
  const oldName = relinkDisplayName(oldSrc);
  if (store.editLocked) {
    setStatusMessage(store.editLocked);
    return 'refused';
  }

  // 1. The file.
  const file = request.file ?? await chooseMediaFile(oldKind);
  if (!file) return 'cancelled';

  // 2. Its kind, by name, before anything uploads.
  const refusal = relinkRefusal(oldKind, relinkKindOfPath(file.name));
  if (refusal) {
    setStatusMessage(`Couldn't replace ${oldName}: ${refusal}`);
    return 'refused';
  }

  // 3. Confirm a deck-wide replace, naming everything it changes; on one
  //    object, ask whether its file's other uses should change too.
  let promised: number | null = null;
  if (mode === 'one') {
    const everywhere = planRelink(store.get().deck, oldSrc, { src: `${oldSrc}\u0000new`, kind: oldKind });
    const uses = relinkUseCount(everywhere);
    if (uses > 1) {
      const others = uses - 1;
      const choice = await showChoiceDialog({
        title: `Replace ${oldName}?`,
        description: `This ${KIND_WORD[oldKind]} is also used ${others === 1 ? 'once more' : `${others} more times`} `
          + `(${uses} uses on ${placesLabel(everywhere)}). Show ${file.name} only here, or everywhere ${oldName} is used?`,
        confirmLabel: 'Only this one',
        alternateLabel: 'Everywhere',
        returnFocus: request.returnFocus,
      });
      if (choice === 'cancel') return 'cancelled';
      if (choice === 'alternate') {
        mode = 'everywhere';
        promised = uses;
      }
    }
  } else if (mode === 'everywhere') {
    const preview = planRelink(store.get().deck, oldSrc, { src: `${oldSrc}\u0000new`, kind: oldKind });
    promised = relinkUseCount(preview);
    const items = [`${promised} ${promised === 1 ? 'use' : 'uses'} on ${placesLabel(preview)}`];
    for (const use of request.untouchedUses ?? []) items.push(`Not changed: ${use}`);
    const confirmed = await showConfirmDialog({
      title: `Replace ${oldName}?`,
      description: `Every place this ${KIND_WORD[oldKind]} is used will show ${file.name} instead. Boxes keep their size and position. You can undo it in one step.`,
      confirmLabel: 'Replace',
      items,
      returnFocus: request.returnFocus,
    });
    if (!confirmed) return 'cancelled';
  }

  // 4. Copy it in.
  const operation = request.beginOperation?.(`Adding ${file.name}…`);
  let asset: ImportedAsset;
  try {
    asset = await importOne(file, operation);
  } catch (error) {
    setStatusMessage(`Couldn't replace ${oldName}: ${errorText(error)}`);
    return 'failed';
  } finally {
    operation?.finish();
  }

  // 5. Its kind again, from what the import made of it.
  const lateRefusal = relinkRefusal(oldKind, asset.kind);
  if (lateRefusal) {
    setStatusMessage(`Couldn't replace ${oldName}: ${lateRefusal}`);
    return 'refused';
  }

  // 6. Apply to the deck as it is now.
  const target = targetOf(asset);
  if (asset.src === oldSrc) {
    if (mode === 'find') {
      const uses = planRelink(store.get().deck, oldSrc, { ...target, src: `${oldSrc}\u0000new` });
      setStatusMessage(`Found it: ${oldName} is back on ${placesLabel(uses)}`);
      return 'replaced';
    }
    setStatusMessage(`That's the same file as ${oldName}; nothing changed`);
    return 'unchanged';
  }
  const plan = planRelink(store.get().deck, oldSrc, target, mode === 'one' ? { elementId: request.elementId } : {});
  if (plan.elementGone) {
    setStatusMessage(`The ${KIND_WORD[oldKind]} was deleted while ${file.name} was being added; nothing was replaced`);
    return 'unchanged';
  }
  if (!relinkPlanChanges(plan)) {
    setStatusMessage(`Nothing uses ${oldName} any more; nothing was replaced`);
    return 'unchanged';
  }
  const newName = relinkDisplayName(asset.src);
  const label = mode === 'one' ? `Replace ${KIND_WORD[oldKind]}` : mode === 'find' ? `Find ${oldName}` : `Replace ${oldName}`;
  store.commit((deck) => applyRelinkPlan(deck, plan), { label });

  const count = relinkUseCount(plan);
  const parts = [mode === 'one'
    ? `Replaced ${oldName} with ${newName}`
    : mode === 'find'
      ? `Found ${oldName}: ${newName} now shows on ${placesLabel(plan)}`
      : `Replaced ${oldName} with ${newName} on ${placesLabel(plan)}`];
  if (promised !== null && promised !== count) parts.push(`${count} ${count === 1 ? 'use' : 'uses'} by the time it was added`);
  parts.push(...warningText(plan));
  setStatusMessage(parts.join('; '));
  return 'replaced';
}
