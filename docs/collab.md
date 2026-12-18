# Collaborative editing

The remaining desktop-only capabilities are tracked in
[Desktop → web feature parity](desktop-web-parity.md).

A standalone server hosts a **directory of deck folders**; any number of
people edit them from their browsers — over tailscale or any trusted network.
Everyone sees everyone's cursors, selections, and which slide each person is
on. The server never reads or writes anything outside the directory it was
launched on: every immediate subdirectory containing a `deck.json` is an
openable deck, new decks and Keynote imports are created inside it, and over
HTTP only each deck's `assets/` subtree is servable.

## Hosting from the desktop app

The **Collaborate** toolbar button shares the deck currently open in the
desktop app. The main process starts the same collab server pinned to that
one deck (port 5800, or a free port if taken) and hands the editor window off
to the browser client over localhost. The old shell stays visible until the
new one is ready, and its bounds, maximized state, active slide, and selection
carry across. The host becomes an ordinary peer, so
there is never a second writer on `deck.json`. The status bar shows the
invite URL (the LAN/tailscale address); anyone opening it lands directly in
the shared presentation. In a hosted session the New / Open / Import
Keynote… controls are absent for everyone: the server refuses deck listing
beyond the shared deck, deck creation, and Keynote import. The host's window
has an **End collaboration** button (also: just closing the window) that
ends the session for everyone — joiners see "session ended by the host" and
stop reconnecting — then reloads the deck from disk and brings the ordinary
editor back through the same continuous handoff. The button only appears (and
`/api/end` only works) for the
loopback client in a hosted session, i.e. the host machine.

The loopback host also keeps the desktop's **Agent…** control during
collaboration. It explains how to point an existing filesystem agent at the
deck; it does not run an agent or own an account. Agent edits enter the shared
transaction stream, so human peers see them live, in History, and as Agent
presence.

Only one deck can be hosted at a time, across every window the app has open:
see **Known limits**.

Requires the built browser client (`npm run build:collab`); packaged builds
ship it in `dist/collab`.

## Agent sessions

The **Agent…** toolbar button is onboarding for an agent the user already runs.
On desktop it shows the open deck folder and the `slide-agent` starting
commands. In a browser collaboration session it copies a prompt
(`src/renderer/collab/agentPrompt.ts`) that tells the agent to fetch and
start the bridge below itself, which creates a local mirror of the live deck. DeckWerk has no embedded
chat, model picker, login, or server-owned agent account.

After that small difference in setup, both surfaces use the same loop:

1. `slide-agent context` reads the outline and current selection.
2. `slide-agent inspect --html …` or `slide-agent new` creates an authoring file
   under `edit/`.
3. Editing and saving that file synchronizes it into the presentation.

Every accepted save is still compiled into native objects and applied as one
named, revision-checked transaction. It remains visible to collaborators,
appears in History, and can be undone normally. In a browser collaboration
session, the panel's scratchpad shows the remote bridge's current activity and
source/imported previews; it is a view of the filesystem workflow, not a
second authoring interface. The local desktop path needs neither that bridge
nor a collaboration server: its existing editor watcher observes the real
deck folder directly.

## Comments

Slides and elements carry `comments: [{id, author, text, ts, resolved}]`
arrays in `deck.json`, so comments sync, merge, and export like any other
edit. In the UI: hover a slide row in the rail for the comment bubble
(bottom-right; it stays visible with the open count once comments exist);
on the canvas, elements with comments show a bubble at their top-right
corner, and right-click → "Add comment…" starts a thread on any object.
Comments from a collab session carry the author's display name.

## The edit log

The server appends one line per accepted change to `history.jsonl` in the
deck folder: when, who (display name, tailnet login with `--access`, client
id, whether an agent sent it), the label, counts per operation, and the full
JSON of every slide or object the change deleted, so nothing that vanishes
is unrecoverable. Replacements are logged by id only. It rotates to
`history.1.jsonl` at 20 MB, travels with the folder on rename and trash, and
is never mirrored, served or downloaded. `slide-agent history <deck folder>
--deleted` reads it; the format is described in `AGENTS.md`.

## Server decks on the desktop

The desktop app edits decks that live on a standalone server, and keeps
editing them when the connection drops.

- **Connect.** Open → **+ Server…** (or the welcome screen's *Open from a
  server*, or Open ▾ → *Connect to Server…*) takes an address:
  `100.68.22.127` (port 5800 assumed), `host:port`, or an `https://` tailnet
  URL. Servers are remembered per user (`remote-servers.json` in the app's
  user data). Once one is known, **Open** shows one dialog with *Recents*,
  *This computer* and a tab per server, browsing the server's folders like its
  web picker; with none, Open goes straight to the folder picker as before.
- **Recents.** The first tab lists the decks opened last (`recent-decks.json`
  in the user data, `src/main/recentDecks.ts`; the tutorial is left out), from
  this computer and from servers together. Each row says which it is: *This
  computer* with the folder it is in, or the server's name, in the accent
  colour, with the folder it is filed in there. Whether a folder mirrors a
  server deck is read from the folder when the list is shown, so a deck
  uploaded since it was last opened is listed as the server deck it now is. A
  recent deck opens by its folder, without asking any server: a server deck's
  copy opens at once, online or not, and connects once it is open.
- **A mirror, not a window onto the server.** Opening a server deck makes (or
  refreshes) an ordinary deck folder at
  `~/.deckwerk/remote/<host>/<deck id>` (`DECKWERK_REMOTE_ROOT` overrides it)
  and opens that in the ordinary editor, so offline editing, ffmpeg trims and a
  local agent in `edit/` all work on it. `.deckwerk-remote/` beside the deck
  records which server deck it mirrors and the **baseline**: the last server
  state this machine saw (`base.json`, plus seq and theme in `sync.json`). The
  editor writes the baseline right after the deck.json it belongs with, from
  the same instant, so a crash never leaves a baseline newer than the deck.
  Reopening the folder any way (Open, the command line) re-binds it. **Save
  As** leaves `.deckwerk-remote/` behind: the copy is a deck of its own, not a
  second mirror writing into the deck it was copied from. Files
  come down six at a time — over a long route one stream is held to a
  fraction of the line by the round trip — and a dropped connection is retried
  per file, so one reset does not fail a 1.5 GB first open; an open that did
  fail resumes, fetching only what is missing.
- **Upload.** A deck that lives on this computer goes the other way with
  **Save As… → Upload to Server…** (File → Upload to Server… in the compact
  toolbar; absent for a deck that is already a server deck). The dialog asks
  for the server, one of its folders and a name (the folder's name, cleaned as
  the server will clean it, and refused while a deck or folder there has it),
  and, on an `--access` server, who can open it: *Restricted* (the server's
  default for anything new) or *Everyone on this server*, to view or to edit.
  `uploadDeck` (`src/main/remoteDecks.ts`) sends deck.json, the stylesheet
  and whatever else the two point at outside `assets/` as a deck archive to
  `/api/import-deck`, then binds the folder — the one the deck is in, not a
  copy under `~/.deckwerk/remote` — by writing `.deckwerk-remote/` into it,
  and only then streams the files under `assets/` up, three at a time, those
  the slides show first. A connection that drops among them leaves a mirror
  with uploads outstanding, which the next sync sends; nothing else in the
  folder (raw footage, exports) is uploaded. The window then joins the deck
  as if it had been opened from the server. `linked-folders.json` in the
  mirror root remembers folders that mirror a deck from outside it, most
  recently used first — any such folder is added when it is opened — so the
  Open dialog lists that copy as available offline and opens it rather than
  downloading a second one.
- **Live.** The editor's own `CollabBridge` joins the room as an ordinary
  peer, with live text sync on, presence and cursors. The editor's content
  security policy only allows sockets to 127.0.0.1, so it connects through a
  relay in the main process (`RemoteRelay` in `src/main/remoteDecks.ts`) that
  only forwards to saved servers, behind a random token. The relay pings the
  server every 10 s and drops the editor's socket when a beat goes unanswered,
  so a route that died silently reads as offline in seconds. Files: the mirror
  pulls what the server has (`/api/agent-mirror/files`, by sha256) and pushes
  what lands in its own `assets/` (an import, a trim, a paint) — on open, on
  every reconnect, and when `assets/` changes; a collaborator's new picture is
  fetched when the deck that refers to it arrives, then redrawn.
- **Offline.** The toolbar chip says *Offline · edits kept on this computer*;
  editing continues and is saved to the mirror as usual. Clicking the chip
  retries at once. A server that cannot be reached still has its tab in the
  Open dialog: *You are offline. The following presentations are available
  offline and will be synced whenever you are online again:* and the decks
  already copied to this computer (`listMirrors`, from each mirror's
  `sync.json`), which open at once without asking the server and connect when
  it is back. With no network at all that list is shown immediately; otherwise
  it appears after 1.2 s without an answer (*Still looking for …*), since an
  unreachable server can take the whole 15 s request timeout to be told from
  a slow one, and is replaced by the server's listing if that arrives. The
  tab asks again when the system reports the network back. Online, the
  listing marks those decks *available offline*.
- **Reconnect = three-way merge** (`src/shared/deckMerge.ts`) of the baseline,
  the deck on screen and the server's deck. Per slide: changed on one side
  only → that side; changed on both → merged object by object when the two
  touched different objects (and different slide fields — notes, name,
  builds…), otherwise a **conflict**; deleted on one side and changed on the
  other → conflict; added on either side → kept, after its predecessor in its
  own copy. Slide order is one item, a conflict only when both sides
  rearranged differently. Deck settings and theme.css are one item each.
  Comments always merge by id. With no conflict the merge is silent; with one,
  the **Sync changes** dialog shows each conflicting slide as two miniatures,
  *Your version* and *Server version*, to pick from (or *Keep all mine* /
  *Take all from server*), and lists everything that merged automatically,
  each still overridable to one side. The result goes up as one transaction
  (`Synchronize offline edits`) on top of whatever the server holds by then.
  If the link drops again while the dialog is open, the choice is kept and
  sent on the next connection without asking again.
- The **Collaborate** button is hidden for a server deck: it is already shared.

Tests: `test/deckMerge.test.ts` (the merge, with a seeded property walk),
`test/remoteDeckSync.test.ts` (an offline replica against a real server
through a link it cuts, plus a seeded fuzz walk: `REMOTE_FUZZ_SEEDS`,
`REMOTE_FUZZ_STEPS`), `test/remoteDecks.test.ts` (mirrors, files, uploading a
local deck, the relay and its heartbeat), `test/recentDecks.test.ts`,
`test/openDialog.test.ts` and `test/uploadDialog.test.ts` (the two dialogs
against a scripted desktop) and `test/remoteDeckDesktopBrowser.test.ts` (the
real desktop app end to end; `REMOTE_SHOTS=<dir>` keeps screenshots).

## Running a standalone server

Build the browser client once (rebuild after pulling client changes):

```bash
npm run build:collab
```

Start the server on a directory of decks:

```bash
npm run collab -- path/to/decks            # binds 0.0.0.0:5800
npm run collab -- path/to/decks --port 6000 --host 127.0.0.1
```

It prints every reachable URL (localhost plus each network interface — the
tailscale address is among them). Collaborators open the URL in a browser and
pick a presentation; `?name=Alice` sets the display name, otherwise the client
asks once and the server falls back to `Guest n`.

### Running under systemd

A standing server is best run as a hardened systemd service: its own user,
`ProtectHome`, `ProtectSystem=strict`, `NoNewPrivileges`, a syscall filter.
One thing in that hardening has to give. The server lays out every page an
agent saves, renders every PNG `./deck render` asks for and runs every
`./deck web check` in headless Chromium, and Chromium refuses to run without
its own sandbox — which on Linux lives in user, pid and net namespaces and
needs chroot(2) and capset(2) to enter them. `RestrictNamespaces=yes` and a
filter that denies `@privileged` and `@mount` forbid all of that. Pages and
sockets still work, so such a server looks healthy until an agent's first
save.

[`packaging/linux/deckwerk-collab-chromium-sandbox.conf`](../packaging/linux/deckwerk-collab-chromium-sandbox.conf)
is the drop-in that allows exactly those and nothing more:

```bash
sudo install -D -m 0644 packaging/linux/deckwerk-collab-chromium-sandbox.conf \
  /etc/systemd/system/deckwerk-collab.service.d/chromium-sandbox.conf
sudo systemctl daemon-reload && sudo systemctl restart deckwerk-collab
```

(A root-owned setuid `chrome-sandbox` is no way round it: `NoNewPrivileges`
ignores setuid bits. Turning Chromium's sandbox off instead would leave
collaborators' pages rendering with nothing between them and the server's
decks.)

A server whose browser cannot start refuses to start, and says why in its
log. So does one that cannot import decks: before it listens, the server runs
each importer's `--self-check`, imports a small Keynote and PowerPoint deck
through its own upload code, and runs ffmpeg and ffprobe. The importers' Python
packages live in the checkout's own `.venv-import`, which `npm ci` creates from
`importers/requirements.txt` and `npm run collab` brings up to date before
every start (`npm run setup:importers` does it by hand). A deploy that cannot
import therefore fails its first health check, and a deploy script that waits
for the server to answer can roll back, instead of failing somebody's upload with "keynote-parser is not installed". `test/agentCollaborationSandbox.test.ts`
runs the agent workflow under this policy, and — on a machine where
`deckwerk-collab.service` is installed — under the unit systemd actually
resolved.

### Folders

Decks can live in folders under the root, nested up to 8 levels deep. A folder
is an ordinary directory that holds decks (and other folders) instead of a
`deck.json` — make one in the picker or in Finder, either works — and a deck's
id is simply its path, so `clients/acme/pitch` is the deck `pitch` inside
`clients/acme`. Every deck-scoped route, the asset URLs and the WebSocket take
that path as the id.

- `GET /api/folders` lists the folders this person can see, each with its
  parent, its name and how many decks of theirs it holds.
- `POST /api/folders?path=clients/acme` creates one (parents included).
  `DELETE /api/folders?path=…` removes one, and only when it is empty:
  deleting presentations is never a side effect of a folder operation.
- `POST /api/decks?name=…&folder=…` and the two import routes create inside a
  folder; the picker and the toolbar pass the folder you are working in.
- `POST /api/decks/move?deck=<id>&folder=<path>` files an existing deck
  somewhere else. The id is the room key and the session directory, so a move
  is refused while anyone has the deck open.
- `POST /api/decks/rename?deck=<id>&name=<name>` renames a deck: the last
  segment of its id and the title the picker shows are the same name, so both
  change together. Like a move it waits for the room to be empty.
- `POST /api/folders/rename?path=<path>&name=<name>` renames a folder in
  place. Every deck inside is filed under that path, so all of their ids
  change at once and none of them may be open.

The picker browses the tree with a breadcrumb; New, Import and New folder all
act in the folder you are looking at. Each row a person manages carries
Rename…, and a deck row also Move… and Share….

### Access control (`--access`)

By default the server has no notion of users: every deck under the root is
open to anyone who can reach the port. For a standing multi-user deployment
(e.g. a lab server on a tailnet), opt in with:

```bash
npm run collab -- path/to/decks --host 127.0.0.1 --access you@example.com
```

and publish it on the tailnet in one of two ways.

**Recommended: DeckWerk terminates TLS itself on the tailnet address.**

```bash
sudo tailscale cert --cert-file /srv/deckwerk/tls/cert.pem \
  --key-file /srv/deckwerk/tls/key.pem <machine>.<tailnet>.ts.net
npm run collab -- path/to/decks --host 127.0.0.1 --access you@example.com \
  --tls-host <machine's 100.x.y.z> --tls-port 9443 \
  --tls-cert /srv/deckwerk/tls/cert.pem --tls-key /srv/deckwerk/tls/key.pem
```

Each HTTPS connection's identity is tailscaled's `whois` for the peer
address, asked over its LocalAPI socket (`--tailscale-socket`, default
`/run/tailscale/tailscaled.sock`), which needs no privileges. It comes from
the WireGuard key the connection arrived under, so identity headers a peer
sends on this listener are ignored. Renew the certificate with the same
`tailscale cert` command on a timer; the server re-reads the files within the
hour. The loopback listener keeps working for the machine itself.

Why not `tailscale serve`: it accepts connections in tailscaled's userspace
TCP stack, which over a real round trip moves a fraction of what the tunnel
carries. Measured on one lab server, the same laptop pulled 0.5–2 MB/s
through serve and 14–17 MB/s over the kernel's TCP on the tailnet address;
a deck's images and clips crossed the wire ten times slower than they had to.

**Or** front it with `tailscale serve` (e.g. `tailscale serve --bg --https=443
http://127.0.0.1:5800`). Identity comes from the `Tailscale-User-Login` /
`Tailscale-User-Name` headers serve injects, trusted **only** on loopback
sockets — so bind `127.0.0.1`; any other interface refuses all requests. A
bare loopback request without any proxy headers (a shell on the machine
itself) counts as the admin; a proxied request that carries `X-Forwarded-For`
but no login — a tagged node, or the public internet via `tailscale funnel` —
is refused rather than promoted. Do not expose an `--access` server through
Funnel: nobody arriving that way has an identity. There are no passwords
anywhere: tailnet membership is the authentication.

With the flag on:

- Each deck folder gets an `access.json` sidecar:
  `{ "owner": <login>, "visibility": "public" | "private", "publicRole":
  "edit" | "view", "sharedWith": [{ "login": …, "role": "edit" | "view" }] }`.
  It is not part of `deck.json`, so it can never be edited through a deck
  transaction. A deck without the sidecar is public and admin-owned, so
  enabling the flag on an existing decks directory changes nothing until
  someone restricts a deck. Sidecars written before roles existed hold bare
  logins in `sharedWith`; those read as `edit`, which is what sharing meant
  then, and `publicRole` defaults to `edit` for the same reason.
- New and imported decks start **private** to their creator.
- The deck list is filtered per user and grouped in the picker (yours /
  shared with you / public); every deck-scoped route — application requests, assets,
  WebSocket join — enforces the same check, and revoking access closes that
  person's live sockets immediately.
- **Edit or view-only.** Every grant carries a role, and grants add up: a
  person's role is the most permissive of their own share and what the deck's
  public setting gives everyone, so a public read-only deck can still have
  named editors, and listing someone as a viewer never removes access they
  already had. A view-only participant gets the presentation page instead of
  the editor (the server redirects `/?deck=…`), reads every route, and is
  refused every write: non-GET deck-scoped requests answer 403, and
  transactions or theme changes arriving on its socket are answered with a
  resync instead of being applied. Losing edit rights mid-session closes that
  socket the same way losing access does.
- **Folders are invisible until something inside them is yours.** A folder is
  listed only if it holds at least one deck you can open, at any depth — so
  somebody who has been shared nothing inside a folder never learns it is
  there. The exceptions are the admin, and whoever created the folder (who
  still has to put the first deck in it). Creating a folder writes a
  `folder.json` sidecar naming the creator; a folder without one belongs to
  the admin.
- `GET/PUT /api/access?deck=<id>` reads and (owner or admin only) changes a
  deck's permissions; the client's Share… dialog — in the toolbar and on
  picker rows you manage — is the UI for it, with a role next to every person
  and a separate role for "everyone else" when the deck is public. Ownership
  transfer is admin-only.
- The server remembers everyone it has identified in `users.json` at the
  decks root and serves the list at `GET /api/users`; the Share… dialog uses
  it to autocomplete people by tailnet login or display name. Being listed
  grants nothing by itself.
- The `--access` argument names the admin's tailnet login: the admin sees and
  manages every deck.
- Display names come from the tailnet identity; `?name=` and the name prompt
  are ignored.
- A remote agent bridge is admitted with the same tailnet identity as the
  browser participant that requested its connection command. It receives only
  that person's effective access to the deck.

Without the flag, behavior is byte-for-byte the pre-access server — the
desktop app's Collaborate/Agent flows never pass it.

### Filesystem agents (`slide-agent connect`)

The standalone server uses the same *bring your own filesystem agent* model as
desktop. The toolbar's **Agent…** button copies a prompt that has the agent download the
server's bridge (`/deckwerk-connect.mjs`, built by `vite.bridge.config.ts` into
`dist/collab`, source `src/cli/agentConnect.ts` + `connectMain.ts`) and runs it
with Node 22+ against `'<origin>/?deck=<id>&agent=<participant>'`. Nothing is
installed. That bridge:

- mirrors the deck folder into `~/.deckwerk/mirrors/<host>/<deck>` (or
  `--dir`): everything the server lists under `GET /api/agent-mirror/files`
  (assets, fonts, …) plus `deck.json`, the theme and `notes.md` from the live
  session, an `AGENTS.md` brief rewritten for the mirror, a `CLAUDE.md` that
  imports it, and a generated `./deck` command (`src/cli/deckHelper.mjs`) that
  takes `slide-agent`'s verbs and answers them over the bridge's private HTTP transport
  (`/api/agent-mirror/export.html`, `new.html`, `validate`, plus the existing
  comments, context, render and upload routes);
- joins the room as a WebSocket peer whose hello carries
  `agentFor: <participant>`; the browser's own hello carries `participant`, so
  the bridge reads that person's selection from presence and publishes it both
  in the `slide-agent` context sidecar and in `.deckwerk-selection.json` for
  `./deck` (`inspect --selected` works either way);
- stands in for the desktop editor behind the file-based CLI bridge: inbox
  transactions are validated strictly, sent as this peer's `txn`, and answered
  once the server echoes them; `edit/*.html` saves go to
  `POST /api/agent-mirror/sync-html`, where the server compiles them and
  applies `htmlSyncOperations` (replace, add, delete, reorder — the desktop
  watcher's semantics, no 422 gate) as a transaction attributed to the bridge
  peer, registers the draft for the scratchpad, and returns `changes` and the
  ids the bridge stamps back into the file; `./deck apply` routes through the
  same watcher via a request file so a save and an explicit apply never
  compile twice; `theme.css`, `notes.md` and new files in `assets/` travel up
  (`PUT /api/agent-mirror/file`);
- reports what it does with `agentEvent` frames, which the server's
  `LocalAgentRegistry` (`src/server/localAgents.ts`) turns into the panel's
  activity log and scratchpad;
- stays running as the filesystem bridge while the person points their existing
  agent at the mirror. `--agent <cmd>` is an explicit convenience opt-in; the
  bridge never discovers or launches an agent by default.

`slide-agent connect` from a checkout runs the same bridge. The generated
mirror contains the deck's `AGENTS.md` and a local command shim, so the agent
uses the same documented verbs as it does beside a desktop deck. The HTTP and
WebSocket routes beneath the bridge are transport internals, not a second
public authoring API.

`--no-local-agents` disables agent connections. With `--access` the bridge
must be admitted under the same tailnet login as the browser that announced
the participant id.

## In the client

- **Open / New** — the toolbar lists every deck on the server, creates new
  ones (server-side `createDeck`, so theme.css and the agent brief stub come
  along).
- **Import…** — one menu in the deck picker, with an entry per format.
  Keynote (`.key`) and PowerPoint (`.pptx`) upload the file and run the same
  importer sidecar as the desktop app.

  A DeckWerk deck can come either way round, because a deck on disk is a
  *folder* and a file chooser cannot pick one — Open just descends into it.
  **DeckWerk deck folder…** therefore opens a directory chooser; the browser
  hands back the folder's files, which the client zips (`src/shared/zip.ts`,
  the same format the server streams out) into exactly the archive the route
  takes. It checks for `deck.json` before uploading anything, so picking the
  folder *above* the deck says so instead of sending a megabyte to be
  rejected. **DeckWerk deck archive (.zip)…** takes what **Save As… → Deck
  archive** produced — the deck folder's contents, or a single folder wrapping
  them, as Finder's "Compress" and Explorer's "Send to → Compressed folder"
  produce. Either way the deck is named after the folder and opens when the
  import finishes.

  An uploaded archive's `access.json` is discarded rather than honoured; the
  importer becomes the owner.
- **Share…** — on an `--access` server, who may open one presentation. Two
  sections, the shape Google Docs settled on: **People with access** lists the
  owner and every named grant with a role each, and **General access** is the
  one rule for everyone else — *Restricted* or *Everyone on this server* — with
  the role that hands them beside it. A sentence underneath says what the two
  add up to ("Anyone on this server can open it. Only the people listed above
  can change it."), because the sentence is what people actually read. **Copy
  link** is there too. Grants add up rather than override, so a deck can be
  readable by everyone and editable by a few.

  Uploading a talk you have already given is therefore: import it, then set
  General access to *Everyone on this server · Can view*. Imports deliberately
  have no publishing shortcut of their own — one deck, one place that answers
  who can open it.

- **Preparing video** — the server keeps a streaming rendition of any clip too
  big to send as-is (`docs/media-loading.md`, "Renditions"), built when a deck
  is opened and cached outside the deck folder. `npm run prepare:media --
  <deck-or-decks-root>` does a whole deck up front instead of letting the
  first presentation pay for it.
- **Save As… → Deck archive (.zip)…** — everyone, at any point, can save
  the whole deck folder (`deck.json`, `theme.css`, `assets/`). The server
  flushes the live session first, so the archive is exactly what everyone
  currently sees; unzip it and open the folder in the desktop app.
- **Save As… → Lossy export → Web…** — the self-contained web bundle, built
  by the server with the same exporter the desktop app runs and downloaded as
  a zip that unpacks into a deck-named folder: `index.html`, `player.js`,
  `player.css`, `theme.css` and only the assets the deck references. Open the
  folder's `index.html` in any browser, with or without DeckWerk installed.
  The live session is flushed first, so the bundle is what everyone currently
  sees. The server's own build (`npm run build:collab`, run by `npm run
  collab` before it starts) builds the export player too, stamped with the
  sources it came from; a server running from a checkout whose player is
  missing or stamped with other sources builds a current one first
  (src/main/exportPlayer.ts), and a built server without one says so
  instead of downloading a broken archive.
- **Save As… → Lossy export → PDF…** — opens a print tab (`print.html?deck=…&mode=…`) that
  builds the same `.pdf-page` document the desktop exporter renders — one page
  per slide, or per build stage when "Include each stage of builds" is ticked —
  at the deck's native pixel canvas, then opens the browser's print dialog:
  choose "Save as PDF". The headless server is plain Node with no Chromium, so
  there is no server-side equivalent of the desktop app's `printToPDF`; the
  page layout is shared with it (`src/renderer/print/pages.ts`) so both
  produce the same document. The deck comes from `/api/deck`, so the export is
  the live session. Because the readiness wait needs painted frames and
  browsers suspend those in a background tab, the tab asks to be brought
  forward, and offers the pages anyway after 20s rather than hanging.
- **Present** — mounts the real Player fullscreen over the editor tab, fed by
  the same WebSocket session: edits made while presenting land on the
  presentation live, exactly like the desktop projector window. Arrow
  keys/space/click advance, except that a click on a clip plays or pauses it
  (with the clips synced to it); double-click exits. Selecting two or more
  slides in the rail first presents just that range, ending the show after the
  last one — the same `rangeForSlideSelection` rule as the desktop app.
- **Present → Present in Speaker View** — opens the audience in a second
  browser window and turns this tab into Speaker View: current and next slide,
  build position, presentation and slide timers, wall clock, and
  previous/blank/next/end. Clips on the current slide play live and muted in
  step with the audience, with their elapsed time; clicking one pauses or
  plays it on the audience screen. **Slides** (or `O`) opens a scrollable
  thumbnail rail beside the current slide; **All slides** (or `G`) opens a full
  grid.
  Hidden slides appear dimmed and marked Hidden in both views, and clicking one
  can show it directly. Move the audience window to the projector and press
  `F` there for fullscreen. The two surfaces are the same page in different
  roles, and they talk over a `BroadcastChannel` scoped to the deck rather than
  through the server — presenter commands stay private to the presenter and
  keep working across a network hiccup. **Switch views** trades the roles of
  the two windows in place, for when the wrong one ended up on the projector; a
  browser cannot move a window between displays, so swapping roles is the
  equivalent of the desktop's "Switch displays". Closing or ending either
  surface ends the show on both. Speaker View needs pop-ups allowed for the
  site; if the second window is refused, Present falls back to presenting in
  this tab and says why.
- **Present with a second screen** (Chrome and Edge, through the Window
  Management API) — when `screen.isExtended` says another screen is attached,
  Present (plain or Speaker View) sends this tab's presentation fullscreen to
  that screen as the audience and opens Speaker View in a pop-up filling the
  screen the editor is on, from the one click, like the desktop app. Press `F`
  in Speaker View to make it fullscreen too. The first time, the browser asks
  to allow window management; if that takes longer than the click lasts,
  nothing starts and the status line says to press Present again. Refused, no
  API (Safari, Firefox) or one screen: Present behaves as described above. The
  choice of screen is `src/renderer/collab/presentScreens.ts`. A window
  manager that will not let the browser choose a screen (Hyprland, as on
  Omarchy, fullscreens the window where it already is and drops that
  fullscreen a moment later) is caught when the fullscreen does not land on
  the projector: Present leaves it and falls back to one-screen Speaker View —
  this tab Speaker View, the audience in its own window to move to the
  projector and press `F` — and the status line says so.
- **Sidebar tabs** — Props, Theme (the full preset gallery + adoption
  controls, shared code with the desktop app), Build, History. Restoring a
  history snapshot broadcasts as an ordinary transaction.

## Local development

Run the vite dev client instead of the built bundle — it proxies `/ws`,
`/assets`, and `/api` to `localhost:5800`:

```bash
npm run collab -- path/to/decks        # terminal 1
npx vite --config vite.collab.config.ts --port 5651   # terminal 2 (or the
                                                      # "collab-client" launch entry)
```

Then open `http://localhost:5651/?name=A` and `…?name=B` in two tabs.
`window.store`, `window.canvas`, `window.rail`, and `window.bridge` are
exposed for console driving.

## How it syncs

- The server holds the authoritative deck, applies each incoming transaction
  in arrival order, stamps it with a monotonically increasing `seq`, and
  broadcasts it to every client (including the sender, which is how a client
  confirms its own pending edits).
- Clients are optimistic: local edits apply immediately, are diffed into
  element-level operations (`src/shared/deckDiff.ts`), and sent. Each client
  keeps a `shadow` deck (the server's decided state) plus its pending
  transactions; the visible deck is always `shadow + pending`, replayed
  through the deterministic lenient apply (`src/shared/collabApply.ts`). Same
  op stream, same order, same result — that is the convergence guarantee.
- Merging is element-level last-write-wins: concurrent edits to different
  elements or slides both survive; two edits to the same element resolve in
  server-arrival order; a delete beats a concurrent edit; inserts are
  idempotent. Slide-level properties (name, background, layout, timeline)
  travel separately from elements, so renaming a slide never stomps a
  concurrent element edit on it.
- An agent's saved page replaces the slides it holds, but not blindly: the
  export fingerprints every slide and object (`data-base`), so a save over a
  slide somebody changed since the export merges object by object — what the
  page left alone keeps their edit, what it changed takes the page's, their
  additions stay and their deletions win (`carrySlideState` in
  `src/shared/htmlSlides.ts`). The same holds for the desktop editor's
  watcher and an offline `slide-agent apply`.
- Undo is op-based and selective: Cmd+Z inverts *your* last edit against the
  *current* deck and broadcasts it as an ordinary transaction. It never
  reverts other people's work; if a peer deleted what you were about to
  restore, that part is skipped.
- Persistence mirrors the desktop autosave: debounced whole-file writes of
  `deck.json` by the server, which also watches the folder. A `deck.json`
  written by anything else (a git checkout, a script, a hand edit) is merged
  into the live deck three ways — the file, the live deck with edits not yet
  saved, and whichever recent save the file was most likely written from
  (`src/server/diskMerge.ts`) — and goes to every client as an ordinary
  transaction, so nothing a client has not had confirmed, and nobody's undo
  history, is lost. Where both changed the same object the live edit wins
  and the file stays restorable from the deck's versions. A save never
  writes over a change on disk it has not merged yet.
- `slide-agent` does not write there at all. The server announces itself in
  `.deckwerk-server.json` at the root of the folder it serves (loopback URL,
  pid, a token), and the CLI sends changes to `/api/agent-host/context` and
  `/api/agent-host/request`, the agent protocol the desktop editor answers
  through files, answered against the live session (`src/cli/hostedDeck.ts`,
  `src/main/agentHost.ts`). Desktop-hosted single-deck sessions do not
  announce themselves: the desktop editor is live for its agents already.

## Media

Drag-and-drop works exactly like the desktop app: dropped files upload to the
server, land in `assets/` via the content-hash importer (H.264 transcode for
non-web-safe codecs included), and the new element is sized from a server-side
ffprobe. Videos stream with HTTP Range support, so playback and seeking work
in every tab. The inspector's non-destructive in/out trim sliders work
unchanged — they write `start`/`end` on the element and sync like any edit.

The desktop-only media feature is the destructive "Rasterize & paint…"
editor, whose button is hidden in the browser because nothing sets the
inspector hook that reveals it. (The ffmpeg trim-and-crop window is retired on
every platform: nothing opens it.)

## Not in the browser client (v1)

The destructive "Rasterize & paint…" media editor. Like the desktop app, there is no
raw-CSS sidebar tab; theme.css is edited on disk (the server watcher
broadcasts it) or through theme adoption. The full list, with what each one
would take, is in [Desktop → web feature parity](desktop-web-parity.md).

## Known limits

- **One hosted session per desktop app, across all its windows.** The desktop
  app can have several presentations open at once, each in its own window, but
  collaboration hosting is not per window: it starts one authoritative server
  pinned to a single deck. A second window asking to share while another
  window's session is running is told to end that one first. What this implies:
  - You cannot host two presentations for co-editing at the same time from one
    app.
  - Ending the session, or closing the window that started it, hands the
    ability back; the deck's disk watcher resumes for that window only.
  - Nothing here constrains the standalone server (**Running a standalone
    server**, above), which is already multi-deck and multi-user: it keeps a
    room per deck and is reached through the browser client, not through any
    desktop session.
  - Making it per window would mean a server and port per open deck. That is a
    deliberate deferral, not an oversight.
- Do not open the same deck folder in the Electron app while the collab
  server is hosting it: both are debounced whole-file writers and will
  overwrite each other. Use the browser client, or `slide-agent` on the
  folder (it goes through the server). The desktop app enforces the
  same rule among its own windows: opening a deck a window already has open
  brings that window forward rather than opening it twice.
- Timeline (build) edits are slide-granular: two people editing builds on the
  same slide at the same moment resolve last-write-wins.
- Two people typing in the same text box at once: both keep their text.
  Each live-sync push of a box carries the html it was edited from
  (`replaceElement.baseHtml`), and the server and every client merge it
  three ways with whatever landed in between (`src/shared/textMerge.ts`);
  an editor with unsent keystrokes merges incoming changes into its DOM the
  same way and carries the caret through them. Edits to the very same words
  resolve to the later one, and two people typing at exactly the same point
  keep every letter and every word whole, but whose space sits between the
  two runs is not decided. The presence badge shows who is editing what.
- Presence and edits are unauthenticated by design — trusted networks only.

## The phone client

A phone that opens a hosted deck gets `mobile.html` (`src/renderer/collab/mobile.ts`)
instead of the editor: `main.ts` redirects when `mobileShell.ts` decides it is
a phone (a coarse pointer and a screen under 600 px on its short side), and
`?desktop=1` / `?mobile=1` or the shells' own menu entries choose for good.
It edits nothing on a slide. It reads the deck through the same store and
bridge as the editor, so the only things it writes are speaker notes (the
notes drawer, docked) and comments (the comment threads, docked, plus an
overview of every thread in the deck). Its rail is the editor's `SlideRail`
with `readOnly`. On its side the rail is down the left and the notes or
comments sit beside the slide; held upright the rail is a strip under the
slide. It presents through the same overlay as the editor, and its **Agent**
button copies the same prompt. Its hello carries `device: 'phone'`.

## The remote

Whoever presents can hand a slide clicker to anybody else who has the deck
open, usually their own phone (`src/renderer/collab/remoteControl.ts`).
A presentation surface says `presenting: true` in its hello. **Remote…** in
Speaker View, or the button that shows in the audience view while the mouse
moves (also the R key), lists the people in the room. Choosing one sends
`remote-offer`. Their page asks them, and a yes (`remote-answer`) turns it
into the remote view: the shared Speaker View with thumb-sized buttons,
swipes and the screen kept awake. Its clicks (`remote-command`: next, prev,
blank, go to) go to the offering surface, which runs them as its own keys
would. Every move goes back as `remote-state`. The server keeps the pairs
(`Room.remotes`) and relays a command only along one the presenter offered
and the remote accepted. `remote-end` from either side, or either socket
closing, ends it. Nothing about it is persisted.

The phone can also ask. While anyone presents the deck, the phone client's
bar shows **Remote**, which sends `remote-request`. The server passes it to
one surface of the show (the asker's own login first, then the most recent),
with `sameUser` set when access control is on and both pages are the same
login. A presentation offers its own person's phone the remote at once, and
that phone takes an offer that answers its request without asking again.
Anybody else is marked "Asks for it" in the presenter's list (R) for the
presenter to give it.

The remote view, like every preview on the phone, draws video slides from
the server's stills (`/api/video-still`) and never loads a clip itself
(`setPreviewInPageCapture(false)` in `mobile.ts`). A phone that loaded the
next slide's video to paint its preview held up the clicks on every slide
with a large clip.
