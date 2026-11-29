# Working on this deck

This folder is a DeckWerk presentation. You make a slide by writing an
ordinary HTML page and importing it; DeckWerk turns what the browser draws
into editable slide objects. Don't read or edit `deck.json`.

## CLI
{{LAUNCHER_HINT}}
## 1. Look at the slides around yours

    slide-agent render . --slide 8,9,10 --output /tmp/ctx     # PNGs
    slide-agent inspect . --html-body --slide 8-10            # same slides, as a range
    slide-agent context .                                     # numbered as in the rail; activeSlideId is "this slide"

Match the neighbours' fonts, colours, margins and title position; `theme.css` holds the
deck's styles. `slide-agent comments . --unresolved` shows requests people left on slides.
Hosted decks have a chat too: `slide-agent chat .`, `say . "text"`, `chat . --wait`.

## Themes

A theme sets the fonts, sizes and colours for text roles. Give text the class
`role-title`, `role-heading`, `role-body` or `role-caption` and it takes the
deck's theme; don't hard-code fonts or colours the theme already supplies.
`slide-agent theme list .` prints every theme's title and body typefaces and
its background, text, muted and accent colours (`chosen` is the deck's
current one). To switch: `slide-agent theme apply . --id <id> --scope deck`.
Layouts: `data-layout="standard"` (title + body) or `"title"` on a `<section>`,
with `data-layout-slot="title"`/`"body"` on its boxes; the layout places them
and the theme styles them, so leave their position and type to DeckWerk.

## 2. Write your slide as a normal web page

For a deck with templates, use `slide-agent template show .` (or
`./deck template show` for a hosted mirror). The output lists reusable layout
IDs, editable text slots, template variables, and date formats.
Use `slide-agent new --layout <id> > edit/add.html` (or
`./deck new --layout <id> > edit/add.html`) to start with the layout's editable
text slots. Fill the slots you need. An untouched section does not add a slide.

```html
<section class="slide" data-layout="layout-id" data-section-start="Methods">
  <h1 data-layout-slot="title">Methods</h1>
  <p>{{section}} · {{var:author}} · {{date}} · {{slideNumber}}</p>
</section>
```

Use an ID from the deck for `data-layout` and reserve `data-section-start`
for section boundaries. Use the layout's actual slot IDs for editable boxes.
The layout supplies its own decorations, so don't reproduce its footer in HTML.
Set values with `slide-agent template set . author "Ada Lovelace"` and the
default date style with `slide-agent template date-format . dmy`. On a hosted
mirror use `./deck template set author "Ada Lovelace"` and
`./deck template date-format dmy`. Keep the field expressions in slide text.

Create `drafts/slide.html` — not in `edit/`, which the editor watches:

    <!doctype html>
    <html><head>
    <base href="../">
    <link rel="stylesheet" href="theme.css">
    <style> /* your CSS */ </style>
    </head><body>
    <section class="slide" style="width:1920px;height:1080px;position:relative;overflow:hidden">
      ...
    </section>
    </body></html>

Use any HTML and CSS: flex/grid, `<img>`, `object-fit`, `border-radius`, `clip-path`, gradients, SVG.
Maths is `$…$` / `$$…$$` (KaTeX); write `<` in it as `&lt;` or `\lt`: a bare `y_{<k}` starts a tag and cuts the text off.
Put images in `assets/` (or run `slide-agent asset import . <file>`) and refer to them as `assets/<name>`.
Iterate in a browser, e.g. `chromium --headless --screenshot=/tmp/s.png
--window-size=1920,1080 drafts/slide.html`. Nothing here involves DeckWerk.

For something that needs JavaScript (a live chart, a demo), write it as its own
self-contained page, then `slide-agent web add . chart.html --size 1680x620` and
paste the `<div data-element="web" …>` it prints beside a normal title. No network
while presenting. If a script lays the page out after load, call `deckwerk.ready(promise)` so the deck waits for it.

## 3. Put it in the deck

    slide-agent apply . --html drafts/slide.html --after 8    # insert after slide 8
    slide-agent apply . --html drafts/slide.html --after 0    # insert as the first slide
    slide-agent apply . --html drafts/slide.html              # append

The first apply stamps `data-slide-id` into your file; applying it again
replaces that slide, so start each *new* slide from a fresh file. To **replace an existing slide** with your page, copy
its id (from `inspect --html-body`) onto your `<section>` before applying.
To delete or reorder slides, `slide-agent inspect . --html --slide 8,9 > edit/work.html`, then remove or reorder the `<section>`s there and save (reordering only trades the exported slides' places; a new section lands after the previous section's slide).
A section carries `data-skipped`, `<aside class="notes">` and, when needed, its timeline as JSON in `<script type="application/deckwerk-timeline">` (`data-build-order="2"` makes an appearance the 2nd build), so a copy without `data-slide-id` keeps them.

Check `changes` in apply's output: a `deleted` entry you did not intend
means stop and undo in the editor; on a hosted deck, `slide-agent history . --deleted` lists who deleted what, in full.

## 4. Check and iterate

    slide-agent render . --slide 9 --output /tmp/final

Compare that with your browser screenshot. If something is off, fix your HTML
and apply again. If DeckWerk draws valid HTML/CSS differently from the
browser, that is a DeckWerk bug: say so rather than working around it.

## About this file

DeckWerk regenerates this `AGENTS.md` when the deck opens. Delete the
generated marker on its first line to keep a custom copy. Longer references,
if you ever need them: `slide-agent docs`.
