# Layout

Layout is intentionally simple. Drag objects to move them, drag their handles to resize them, and use the alignment controls under **Props** when several objects are selected.

For placing things by number, the ruler button at the left end of the zoom bar (or **Cmd/Ctrl+R** in the desktop app) shows rulers along the top and left of the canvas. They count in slide units, 0 to 1920 across and 0 to 1080 down, and follow the slide as you zoom and scroll. The selection shows as a band on each ruler and the pointer as a moving tick. The rulers stay on or off until you change them.

The layers button in the canvas's top-left corner opens the **object list**, a drawer over the canvas: every object on the slide, front-most at the top, each with a small picture of itself, including ones hidden until a build or parked off the slide. Click a row to select its object (Shift or Cmd adds and removes, as on the canvas), and drag rows up or down to change what sits in front. Each drag is one undo step, like **Bring forward** and **Send backward**. The same button closes it again, and it stays open or closed the way you left it.

With nothing selected, **Props → Layout** offers three starting points: **Freeform**, **Title + body**, and **Title slide**. Their title and body boxes use the deck theme’s type scale.

> Screenshot placeholder: The three layout choices in Props.

## Reusable layouts and templates

Open **Design → Edit layouts…** to add a blank layout or duplicate the current
one. Name the layout in the left sidebar. Add a **Placeholder** for text each
slide will supply, or add text, shapes, and images that will repeat on each
slide using the layout. Resize and format the objects on the layout canvas.
Choose **Done**, then apply the layout from **Props → Layout** or the slide
rail's context menu. Editing a layout updates its slides and keeps their
authored placeholder text.

Use **Field** in the layout editor to insert a slide number, date, section
title, or custom variable. You can also type fields together with ordinary
text in one box.

| Field | Value |
| --- | --- |
| `{{slideNumber}}` | Position in the deck, including hidden slides, plus the starting offset |
| `{{date}}` | Current date using the date format selected under **Template settings…** |
| `{{date:dmy}}` | Date as `DD.MM.YYYY`. Use `iso`, `short`, `medium`, `long`, or `full` to give one field its own format |
| `{{section}}` | Most recent section name in slide order |
| `{{var:speaker}}` | Value of `speaker` in **Variables…** |

Choose **Start section from slide title** on a divider layout. Its title
becomes the section name for that slide and the slides after it. Put
`{{section}}` on any layout where you want that title to appear, and use the
usual text formatting to control its size and position. You can also supply
an explicit section name in **Props → Layout → Start named section**.

On desktop, **Save As → Deck template…** saves a starter deck with the layouts,
theme, referenced design assets, and variable defaults. Open that folder and
use **Save As → Deck…** to make a working copy for a new presentation.

Importing a PowerPoint presentation or template brings its layouts into
**Design**, including editable text slots and shared master objects.
PowerPoint section names and standard slide number and date fields remain
dynamic. Common text prompts such as `<DATE>`, `<YOUR NAME>`, and
`[Author Name]` also become fields. Prompts matching a custom PowerPoint
document property start with that property's value. Keynote imports also
recognize these common text prompts and keep native slide numbers dynamic.

When an import finds fields, **Template settings** opens on the imported
deck. Open it again from **Design → Layouts → Template settings…** to change
the shared values.

The date format picker shows examples of each format. A PowerPoint field
with an explicit date format keeps that format. Change its expression to
`{{date}}` to use the deck's default.
