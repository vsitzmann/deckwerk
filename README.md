# DeckWerk

**DeckWerk: open-source, collaborative and agentic slides, with perfect video.** A what-you-see-is-what-you-get slide editor for Linux, macOS and Windows, by Vincent Sitzmann.

*Deck* as in slide deck, and *Werk* as in the German word that means "a work (of art, literature, etc)", a factory, or a structure.

Website: **[deckwerk.org](https://deckwerk.org)**

I designed DeckWerk to bring the ability to create and present polished talks to Linux. It is optimized for presentations centered on video and image content, with animation, tables, plotting, templating, and similar features reduced to the minimum.

DeckWerk is intended for research talks, lectures, demos, and other presentations in which the visual material is the substance.

[![DeckWerk demo video](https://img.youtube.com/vi/qBjTRFZvtbA/maxresdefault.jpg)](https://www.youtube.com/watch?v=qBjTRFZvtbA)

*Watch the [demo on YouTube](https://www.youtube.com/watch?v=qBjTRFZvtbA).*

## Installing

Download the installer for your system from [deckwerk.org](https://deckwerk.org/#install)
or the [latest release](https://github.com/vsitzmann/deckwerk/releases/latest):

- **macOS** — the `.dmg` for Apple Silicon (`mac-arm64`) or Intel (`mac-x64`).
  Open it and drag DeckWerk into Applications. Homebrew users can
  `brew install --cask vsitzmann/tap/deckwerk` instead.
- **Windows** — the `setup.exe`. It is not signed yet, so Windows may stop it
  at first: choose *More info*, then *Run anyway*.
- **Linux (x64)** — the `.AppImage` (allow it to run as a program, then
  double-click it), the `.deb` for Debian and Ubuntu, or the `.tar.gz`.

**Updating** — DeckWerk looks for a newer release on GitHub shortly after it
starts and then once a day. It only reads the release's version; nothing is
downloaded until you say so. When there is one, a small notice in the corner
offers **Update**: the macOS, Windows and AppImage builds download it, then
restart into it when you choose. The `.deb`, the `.tar.gz` and a Flatpak do not
replace themselves, so for those the notice's **Download** opens the release
page. **DeckWerk menu → Check for Updates…** checks right away, and
**Check Automatically** in the same menu turns the automatic check off.

**From source** — you will need [Node.js](https://nodejs.org/) 22 or newer,
Python 3.10 or newer, and Git:

```bash
git clone https://github.com/vsitzmann/deckwerk.git
cd deckwerk
npm ci
npm run dist
```

The platform-specific installer lands in `release/`. See
[docs/BUILDING.md](docs/BUILDING.md) for platform-specific details and for
running DeckWerk directly without packaging it first.

## Why DeckWerk?

Most presentation software doesn't run on Linux. Web solutions such as Google Slides have minimal video support.

DeckWerk starts from a different set of assumptions:

- Linux should be a first-class platform for authoring and presenting.
- Videos and images should be easy to work with, supporting cropping, trimming, effects, and more.
- An AI agent should be able to edit the same presentation as a person.
- Starting a collaborative session should not require creating accounts or uploading a talk to a third-party service.

DeckWerk is not trying to reproduce every feature of PowerPoint or Keynote. It is trying to make a particular kind of visual, media-rich presentation easy to create and collaborate on in trusted networks and tailnets such as labs or companies.

## Slide sections

Select slides in the left navigator and press **Tab** to indent them, or
**Shift-Tab** to remove their indentation. The same commands are available
in the slide's right-click menu. Sections have one level of indentation.
Indent and outdent change only the selected slides, leaving every other slide's
indentation unchanged. Sections are implied by the resulting sequence. These
changes can be undone like other edits.

Click the arrow beside a parent slide to collapse or expand its section. With
the navigator focused, **Left/Right** collapse/expand and **Up/Down** move between
visible slides. Dragging a parent moves its descendants with it. Folding affects
only the navigator: every unskipped slide still appears when presenting.

Section structure is saved in the deck and shared with collaborators. Each
person's collapsed sections are remembered locally for that deck.

Slide numbers and progress totals count only unskipped slides. Hidden slides show
“—” in the navigator and remain accessible by id through `slide-agent`; numeric
CLI references follow the visible-slide numbering. Collapsing a section does not
change its slides' numbers. The navigator's scrollbar stays visible while idle.

Press **Option+Command+P** on macOS to start the selected presentation mode,
just like clicking **Present**.

The **DeckWerk** menu includes **Show video badges**, a personal preference saved
on this browser/device across decks. It defaults to on and can be toggled without
changing the shared presentation.

Select one text box, image, or video and press **Command+Option+C** to copy its
style. Select matching objects and press **Command+Option+V** to apply it in one
undoable change (Ctrl+Alt+C / Ctrl+Alt+V on Windows/Linux). Images and
videos share styles. Text styles apply to text boxes. The same commands are in
the object's context menu. Content, geometry, media crops, and playback settings
stay with the target; style copying uses a separate clipboard.

## Design principles

### Cross-platform

It has to work on Linux :)

### Video is a first-class object

Drag and drop video onto a slide. Crop it, trim it, adjust its appearance, and present it without leaving DeckWerk.

DeckWerk auto-transcodes videos and images into compatible formats.

### Native agent integration

DeckWerk is designed so that AI agents can create and edit presentations directly. It does not run or own an agent account: for a local presentation, the **Agent…** button gives you its real deck folder and no server is involved. In a browser collaboration session, the same button copies a prompt that tells your agent how to mirror the remote live deck folder onto your machine and keep it in sync; the agent sets the mirror up itself. Only Node is needed for that remote bridge.

In both cases the authoring loop is the same: run `slide-agent context`, export or create an HTML file under `edit/`, then edit and save it. DeckWerk compiles that HTML into ordinary editable slide objects, applies the save as one named undoable change, and shows it in History. JavaScript-driven content is explicitly staged as a web element; titles, captions, and other non-interactive content remain normal editable objects.

### Effortless collaboration on trusted networks

A collaborative session can run from a laptop or a headless server. Anyone on the same trusted local network—or the same tailnet—can join and begin editing.

Participants see one another’s selections, cursors, and edits in real time.

This mode is intentionally designed for trusted networks. It is not a public document-sharing service and should not be exposed directly to the open internet.

## Headless collaboration server

Run on a lab machine or team server, DeckWerk works much like Google Slides: a
feature-complete, collaborative deck editor in the browser, with no accounts
and nothing to install for collaborators. Point it at a folder of
presentations; everyone who opens the address gets a file picker, then the
full editor, with live cursors, selections and edits from everyone else.

> [!CAUTION]
> **Run the headless server behind a tailnet. Never expose it to the internet.**
> It has no passwords or user accounts: anyone who can reach its port can open,
> edit and download every presentation it serves. Don't forward the port, open
> it in a cloud firewall, put it behind a public reverse proxy, or publish it
> with `tailscale funnel`. See [Setting up a
> tailnet](manual/06-headless-server.md#setting-up-a-tailnet) for a step-by-step
> setup.

![The presentation picker](docs/images/collab-picker.png)

![Editing a deck in the browser](docs/images/collab-editor.png)

From a source checkout (see [Installing](#installing)):

```bash
npm ci
npm run collab -- /path/to/shared-decks
```

The server listens on port `5800` and prints every address it can be reached
at. Choose who can reach it with `--host`:

| Reachable from | Command |
| --- | --- |
| The local network (and the tailnet, if the machine is on one) | `npm run collab -- /path/to/shared-decks` |
| The tailnet only | `npm run collab -- /path/to/shared-decks --host "$(tailscale ip -4)"` |
| The tailnet only, over HTTPS with per-person access control | `npm run collab -- /path/to/shared-decks --host 127.0.0.1 --access you@example.com`<br>plus `tailscale serve --bg --https=443 http://127.0.0.1:5800` |
| This machine only | `npm run collab -- /path/to/shared-decks --host 127.0.0.1` |

Each subfolder of `/path/to/shared-decks` that holds a DeckWerk presentation
shows up in the picker; ordinary folders nest them. The server cannot read or
write outside that folder. From the browser, people can open, create, rename,
move and import presentations, present them, and download a copy. Use
`--port 5900` to pick another port.

The server holds the authoritative copy of each open presentation and saves
every change straight back into its folder, so images and videos stay ordinary
files on disk. Don't open the same presentation in the desktop app while the
server is running. Press **Ctrl+C** to stop it; open presentations are saved
before it exits.

**Tailnet only.** Binding to the machine's Tailscale address hides the server
from the local network. Collaborators open `http://<machine-name>:5800`.
Binding to loopback and publishing through `tailscale serve` adds HTTPS, and
with `--access` each person's tailnet login becomes their identity, so a
presentation can be private, shared with named people, or view-only. There are
no passwords: tailnet membership is the authentication. Never expose this setup
through `tailscale funnel`.

**Agents.** Every collaborator can bring their own agent, such as Claude Code or
Codex. **Agent…** in the browser toolbar copies a prompt to paste into the
agent. The agent then starts a small bridge (it needs only Node 22) that
mirrors the live presentation into a folder on their machine. The agent's edits reach everyone within a second
or two and show up under its name in History. Nothing runs on the server on
anyone's behalf. `--no-local-agents` turns this off.

## What DeckWerk is good at

DeckWerk is particularly suited to:

- Research talks and technical presentations
- Video-heavy project demos
- Lectures built around visual examples
- Talks containing many images, clips, diagrams, and animations
- Presentations collaboratively edited by people and AI agents

## File format

DeckWerk presentations are stored locally as folders containing the presentation and its media. Videos remain ordinary video files and images remain ordinary image files.

A talk does not need to be uploaded to a service before it can be edited, presented, shared, or archived.

DeckWerk can also export a presentation for playback in a web browser, providing a portable fallback when presenting from another machine.

For two-screen presentations, enable **Offline Speaker View** in the desktop
web export dialog or pass `--speaker-view` to `npm run export`. Copy the whole
export folder to the presenting device and open `index.html` in a browser.
Move the pointer near the slide’s bottom-right corner to reveal **⋯**, then
choose **Open Speaker View**. On a touchscreen, tap the button’s corner.
The controls hide when idle. You can also press **S** to open Speaker View.
Videos on the current slide play live in Speaker View with their elapsed time.
Click a video, in either window, to pause or resume it; a click elsewhere on
the slide still advances.
Put the audience window on the extended display
and keep the notes, previews, and controls on the built-in screen. Both windows
run locally without DeckWerk or a server. Allow pop-ups if the browser asks.
The exported deck data includes speaker notes, so only share it with people
who may read them.

## Project status

DeckWerk is in *alpha, under active development*. I already use it to author and deliver real presentations, but its interfaces and file format may continue to evolve.

## Development

DeckWerk is an open-source Electron application under the MIT license.

- [docs/BUILDING.md](docs/BUILDING.md) — building from source on any platform
- [docs/RELEASING.md](docs/RELEASING.md) — how signed releases are cut
- [AGENTS.md](AGENTS.md) — architecture, authoring model, and testing notes

## Name

*DeckWerk* combines “deck,” as in a slide deck, with the German word *Werk*: a work, creation, or craft.
