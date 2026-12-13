import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { saveDeck } from '../../src/main/deckStore.js';
import { startCollabServer, type RunningCollabServer } from '../../src/server/collabServer.js';
import { emptyDeck, type Deck } from '../../src/shared/deck.js';
import { collabClientDir } from './collabClient.js';

const SLIDES = ['ALPHA SLIDE', 'BRAVO SLIDE', 'CHARLIE SLIDE'];
export const DECK_ID = 'two-screens';
export const USER = 'Presenter';

function deck(): Deck {
  const base = emptyDeck('Two screens');
  base.slides = SLIDES.map((text, index) => ({
    ...structuredClone(base.slides[0]),
    id: `s${index + 1}`,
    name: text,
    elements: [{
      id: `t${index + 1}`, type: 'text' as const, x: 160, y: 400, w: 1600, h: 200,
      rot: 0, z: 1, opacity: 1, class: [], style: {},
      html: text, align: 'center' as const, valign: 'middle' as const,
    }],
  }));
  return base;
}

export async function presentationServer(workDir: string): Promise<RunningCollabServer> {
  const decksRoot = join(workDir, 'decks');
  const deckDir = join(decksRoot, DECK_ID);
  await mkdir(deckDir, { recursive: true });
  await saveDeck(deckDir, deck());
  await writeFile(join(deckDir, 'theme.css'), '.slide { background: #fff; color: #111; }\n', 'utf8');

  return startCollabServer({
    rootDir: decksRoot, clientDir: await collabClientDir(), host: '127.0.0.1', port: 0,
  });
}
