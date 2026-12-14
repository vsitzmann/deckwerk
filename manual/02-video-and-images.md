# Video, sound and images

Media is placed directly on the slide and stays as a real file in the presentation folder.

### Add media

Drag an image, a video or a sound file from your file manager and drop it onto the slide, or copy it and paste it. It lands where you drop it, at its natural aspect ratio.

Videos start muted, looped, and set to autoplay. Change those options under **Props** after selecting the video.

> Screenshot placeholder: Dropping a video onto a slide.

### Closed captions

Select a video and choose **Props → Closed captions → Attach .vtt…**. Use timestamps from the original video, including any time before the trim starts. DeckWerk saves the cue text and timing in the deck and includes them in web exports. Use **Replace .vtt…** to pick up edits to the file.

Captions start on. Press **C** while presenting to hide or show captions across the presentation.

### Preview video

Double-click a video on the slide to play or pause it. You can also use **Play preview** under **Props**.

> Screenshot placeholder: A video playing on the editing canvas.

### Trim

Select a video, then drag the **Start** and **End** controls under **Props → Trim**. Trimming is non-destructive: the original file is unchanged, and playback simply stays inside the selected range.

Use **Reset trim** to restore the full clip.

### Sound

A sound file (mp3, wav, m4a, flac, AIFF, Ogg…) lands as a waveform with a play button, and gets a build that plays it on the next click (see **Build**). Change that build, or turn on **Play when the slide appears**, like any other build. Leaving the slide stops the sound, and stepping back onto a slide never plays one.

**Props → Audio → Show** chooses how it looks:

- **Waveform** draws the clip's waveform with a play button beside it; the part already played fills in with the clip's colour (**Props → Audio → Color**).
- **Icon** shows a speaker icon, as Keynote and PowerPoint do. While presenting it gets a small control bar underneath.

**Show controls while presenting** (on by default) lets you play, pause and seek it by hand while presenting: the play button, a click or drag on the waveform, or the icon's bar. Those clicks never advance the slide. Turned off, the waveform has no button, and an icon is not shown at all while presenting; only its builds play it.

Double-click a sound on the slide, or use **Play preview**, to listen to it while editing. Trim and speed work as for video.

### Speed

**Props → Playback → Speed** sets how fast a video or a sound plays: 2 plays it twice as fast, 0.5 at half speed. Clear the field to go back to normal speed. Like the trim, speed leaves the file alone, and the trim still counts the file's own seconds. Videos that play in sync share one speed, so changing it on one changes it on all of them. While presenting, the speed keys still speed up or slow down the slide on top of this.

> Screenshot placeholder: The video trim controls and frame preview.

### Crop

Select an image or video and click **Edit mask**. Drag the handles on the slide to change the visible area, or drag the picture itself to slide it around behind the window. Click **Done editing mask** when the framing is right.

Cropping is non-destructive. Use **Reset crop** to reveal the full frame again. Turn on **Circular mask** for a round crop: the window becomes a true circle whatever the picture's shape, and the picture keeps its own proportions behind it -- drag it in **Edit mask** to choose what the circle shows.

> Screenshot placeholder: Cropping an image with mask handles.

### Effects

Under **Props → Effects**, choose **Blur**, **Posterize**, or **Greyscale**. Adjust the value, reorder stacked effects with the arrows, or remove one with **×**.

Effects work on both images and videos.

> Screenshot placeholder: Media with two effects applied.

### Compare two clips

Select two videos (or two pictures) and click **Wipe** in the chip that appears under them, or right-click and choose **Arrange as wipe**. They are stacked in one box, split by a divider: the left-hand one shows left of it, the other right of it. Videos are set to play in sync. While presenting, drag the divider to move it.

When the two clips differ in length, choose how long they run with **Length**, in the same chip or under **Props → Wipe**:

- **Shortest** cuts both to the shorter clip, so they loop together. This is the default.
- **Hold last** runs to the longer clip; the shorter one freezes on its last frame until the longer one finishes.
- **Black** runs to the longer clip; the shorter one goes black.

Each clip's length is its trimmed range. Videos side by side can play in sync too: select them and turn on **Play in sync** under **Props**, where the same **Length** choice appears.

> Screenshot placeholder: Two clips arranged as a wipe, with the Length chip.

### Download the original

Right-click an image, a video or a sound and choose **Download original…** to save the file you dropped, exactly as it was: an iPhone photo comes back as its HEIC and a screen recording as its own movie, not the PNG or H.264 copy DeckWerk shows on the slide. Crops, masks and effects are not applied. In the web editor the item is **Download original** and the file goes to the browser's downloads.

### Editing preview

In a video's Props, use **Editing preview** to choose the frame shown while
editing. Drag the slider or enter a time in seconds from the source video.
The frame can be outside the playback trim range. **Use trim start** restores
the default. This setting is saved with the deck and does not change playback,
looping, or the trim range in presentation mode.
