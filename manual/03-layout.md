# Layout

Layout is intentionally simple. Drag objects to move them, drag their handles to resize them, and use the alignment controls under **Props** when several objects are selected.

For placing things by number, the ruler button at the left end of the zoom bar (or **Cmd/Ctrl+R** in the desktop app) shows rulers along the top and left of the canvas. They count in slide units, 0 to 1920 across and 0 to 1080 down, and follow the slide as you zoom and scroll. The selection shows as a band on each ruler and the pointer as a moving tick. The rulers stay on or off until you change them.

The layers button in the canvas's top-left corner opens the **object list**, a drawer over the canvas: every object on the slide, front-most at the top, each with a small picture of itself, including ones hidden until a build or parked off the slide. Click a row to select its object (Shift or Cmd adds and removes, as on the canvas), and drag rows up or down to change what sits in front. Each drag is one undo step, like **Bring forward** and **Send backward**. The same button closes it again, and it stays open or closed the way you left it.

With nothing selected, **Props → Layout** offers three starting points: **Freeform**, **Title + body**, and **Title slide**. These only place text boxes; the theme controls how they look.

> Screenshot placeholder: The three layout choices in Props.

## Presentation variants

Open **Variants → New variant…** to start with the current slide order. Use the
same menu to switch between versions or rename them, including **Base**. Each
variant can have a different slide order. Removing a slide from one variant
leaves it available in any variant that still uses it.

The **Shared** label marks the active slide when other variants use it. Linked
slides use common layout, objects, notes and builds. Individual text boxes
can have local wording. Select several slides and use **Share with
variant…** to link them or **Copy to
variant…** to give the destination independent copies. Both actions reuse the
original media files. To copy individual objects, use the regular clipboard
shortcuts and switch variants before pasting.

**Present** starts the active variant. In **Speaker View**, use the variant
picker to switch while presenting. It keeps you on the matching slide when
available. Under **Save As**, choose the variants you want to export. In a
standalone web export, press **V** or open **⋯** in the upper-right corner to
choose another variant. The control recedes when you return to the talk.
The export shares media files. The desktop PDF exporter writes a separate PDF for
each selected variant. The browser print view puts the chosen variants one
after another in the same PDF.

**Compare variants…** opens two slide previews with linked navigation. The
slide-pair menu shows changes, different positions, and slides that appear on
only one side. Detached copies stay paired with their source slides. Choose
an object below a preview to copy it to the slide on the other side, or open
either slide in the editor.

Choose **Compare in sidebar** to keep the paired thumbnails in the slide rail
while editing. Click either thumbnail to edit that slide on the main canvas.
The variant selectors at the top of the rail choose which two versions to
compare.

On a linked slide the bar under the toolbar names the variants that share its
layout and objects. Text edits in an alternate variant stay in that variant
by default. Choose **Shared text** to edit the common wording on the current
slide. Any local text stays in place. Select a translated box and use
**Restore shared text** to follow the common wording again. For changes to
layout or objects that should apply to just one version, use **Make slide
independent**.

**Hide in [variant]** keeps the slide in that variant's order and skips it when
presenting or exporting. **Show in [variant]** restores it in the same place.
The comparison marks slides hidden on just one side. Export reports the name
of any selected variant with no visible slides.
