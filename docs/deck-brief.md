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

### Morph & build animations

- **Morph (between slides):** give paired objects on consecutive `<section>`s the same `data-morph="<id>"` (unique per slide, same object type) and put `data-morph-from-previous="true"` (optional `data-morph-duration="800"` in ms) on the second `<section>`. Visually identical objects stay put automatically; unpaired objects fade out/in. Paired math elements with different TeX morph glyph by glyph.
- **Builds (within a slide):** add `data-build="click"` (or `"afterPrev"`, `"withPrev"`, `"afterPrev+300"`) to reveal an object on click or chained to the previous step. Optional `data-build-effect="dissolve"|"blur"|"pop"|"draw"` (Line Draw on shapes), `data-build-duration="600"`, and `data-build-order="2"` (1-based) to override document order.
- **Emphasis:** `data-pulse="click"` (`data-pulse-scale`, `data-pulse-lift="true"`), `data-jiggle="click"`, `data-pop="click"`.
- **Equations & code:** mark TeX terms with `\step{1}{…}`, `\step{2}{…}` and add `data-term-build="click"` (or `data-term-effect="color"` / `data-pulse-term="2"`). On `<pre>` code blocks, use `data-build-lines="each; highlight:3-5; dim:7"`.
- **Complex timelines** (disappear, by-paragraph reveal, media play/pause/seek, multiple builds on one object): put `<script type="application/deckwerk-timeline">[…]</script>` in the `<section>`, targeting objects by `data-element-id`. Run `slide-agent capabilities morph builds equation-builds` for full examples.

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
