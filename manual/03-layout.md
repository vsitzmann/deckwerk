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

The **Shared** label marks the active slide when other variants use it. Shared
slides carry the same content, notes and builds wherever they appear.
To translate or revise a shared slide in just one version, right-click it and
choose **Make independent in this variant** before editing. You can also select
several slides and use **Share with variant…** to link them or **Copy to
variant…** to give the destination independent copies. Both actions reuse the
original media files. To copy individual objects, use the regular clipboard
shortcuts and switch variants before pasting.

**Present** starts the active variant. Under **Save As**, choose the variants
you want to export. A web export with several variants has a switcher and
shares its media files. The desktop PDF exporter writes a separate PDF for
each selected variant. The browser print view puts the chosen variants one
after another in the same PDF.
