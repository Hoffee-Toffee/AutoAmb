# UI audit: building `whispers` in the Studio by hand (2026-12-04)

I used the Studio on port 5179 (an isolated project copy), driving Chromium through Playwright and reading screenshots. I did not read the Studio source, STUDIO-SPEC.md or the original whispers.json. I did not call /api/ endpoints to make changes. Screenshots are in `audits/2026-12-04-ui-build-whispers-shots/`, which this file refers to as `shots/`.

## 1. What I built and how close it is

The layer was saved. It survived a page reload (`shots/76-saved-reloaded.png`).

| Field | Asked for | Result | Notes |
|---|---|---|---|
| Name | `whispers` | `whispers` | |
| Notes | "Single whispers from around the listener." | same | |
| Folder | sfx | sfx | |
| Set "soft" | `whisper_ishimura_NN.exa.ogg` | regex `whisper_ishimura_\d\d\.exa\.ogg`, 37 files | |
| Set "close" | `whisper_NN.exa.ogg`, no Ishimura files | regex `whisper_\d\d\.exa\.ogg`, 52 files | The Ishimura files are excluded because the two digits must follow `whisper_` directly. `whisper.*` would have matched 93 files. |
| Tag | `whisper` (exists, limit 1) | `whisper` | "Plays with" then showed "at most 1 at a time · shared with dementia". |
| Position | per sound | Per sound | |
| Jitter | about 4 s | 4 s | |
| Base volume | 1 | 0 dB (default, not written to the file) | The UI shows volume only in dB. |
| Volume at 0 / 1 / 2 | 0.25 / 0.4 / 0.6 | -12.0 / -8.0 / -4.4 dB, saved as 0.251 / 0.399 / 0.603 | Reached by dragging with sub-pixel mouse moves. |
| Sets on at 0 | soft only | soft only (from an "on" key at **0.01**, not 0) | Close is off at 0 in the editor's view. The stray 0.01 key comes from where I clicked. |
| Sets on at 1 and 2 | both | both from 1 onwards (step at 1) | The brief doesn't say where between 0 and 1 close should come in. I put it at 1. |
| Soft spacing 0 / 1 / 2 | 12 / 7 / 4 s | 12 / 6.97 / 4.03 s | |
| Close spacing 0 / 1 / 2 | 20 / 10 / 5 s | 20.1 / 10 / 4.98 s | |
| Leftovers | — | layer-level `spacing: 12` (from the inspector) and a layer-level key `spacing: 12.1` at 0 | Both are shadowed by the per-set keys. They were hard to avoid or remove (see F3, F11). |

The Studio never shows the layer as data. The Changes panel lists "whispers · new" with no preview (`shots/72-changes.png`). The block below is the file the Studio wrote into the copy (`proj/layers/whispers.json`). I read it after saving. It is my own output, not the original:

```json
{
  "folder": "sfx",
  "sets": {
    "soft": { "files": ["whisper_ishimura_\\d\\d\\.exa\\.ogg"] },
    "close": { "files": ["whisper_\\d\\d\\.exa\\.ogg"] }
  },
  "intensity": [
    { "at": 0, "volume": 0.251, "spacing": 12.1,
      "sets": { "close": { "spacing": 20.1 }, "soft": { "spacing": 12 } } },
    { "at": 0.01, "on": ["soft"] },
    { "at": 1, "volume": 0.399, "on": ["soft", "close"],
      "sets": { "soft": { "spacing": 6.97 }, "close": { "spacing": 10 } } },
    { "at": 2, "volume": 0.603,
      "sets": { "soft": { "spacing": 4.03 }, "close": { "spacing": 4.98 } } }
  ],
  "notes": "Single whispers from around the listener.",
  "tags": ["whisper"],
  "spacing": 12,
  "jitter": 4,
  "position": "per-sound"
}
```

**Checks I made.**
- Why / when: on 14% of the next 24 h (5.7% by weight alone). Lost turns: "whisper: dementia (4)", which is the tag limit working as expected.
- Listen at the next turn (09:52 PM, `shots/70-listen-turn.png`): whispers comes on and the pan dots move between sounds. Soft (blue) sounds come every 7–10 s at mid intensity. Close (purple) sounds join later as intensity rises.
- Layer-view preview ("whispers alone along steps with holds"): 20 sounds scheduled. Blue only at first, then purple joins.

This matches the brief as far as the UI lets me judge. The global intensity curve has no values, so I can't tie particular gaps to particular intensities.

## 2. Step log

1. **+ New.** Typed the name, chose Blank and folder sfx, then Create. This gave a one-shot layer with a set `main` matching all 841 files, a response key at 0 (0 dB, 20 s), and Spacing/Jitter showing "not set".
2. **Soft set.** Clicked the `main` chip and probed with the pattern `whisper.*` (93 files) to learn the names. Then set the soft regex (37 files) and renamed the set via **Actions… → Rename**.
3. **Close set.** Pressed **+ Set** (`set2`, warning "matches no files"). Pressed **+ Pattern** and typed, but the text went nowhere (F14). Clicked into the empty field, typed the close regex (52 files), and renamed the set to close.
4. **Layer fields.** Went **← Layer**. Typed the notes and the tag (typed in full, no suggestions). Set Spacing 12 and Jitter 4, and chose Per sound.
5. **Spacing check.** The hover readout still said "every 20.0 s". The inspector Spacing did nothing (F3).
6. **Looking for numeric key editing.** Clicked the table row, clicked a key, double-clicked a key, right-clicked a key, opened ⋯, opened More/expert settings. Found nothing (F1).
7. **Volume keys.** Double-clicked the volume track at 1 and at 2 to add keys. Each copied the neighbouring value. Then dragged each key, about 0.38 dB per pixel, with sub-pixel nudges, to -12.0, -8.0 and -4.4 dB.
8. **First spacing drag.** Dragged the spacing key at 0 straight down 17 px. The key jumped to intensity 1.76 at 1160 s (F5). Undid it. The next drags worked but the dot never moved (F6).
9. **Sets on.** Clicked the close row near 0. This made an "on: soft" key at 0.01, showed the warning "close is never on", and the whole editor jumped down 29 px. Clicked close at 1, which gave "on: soft close" from 1.
10. **Removing the 0.01 key.** Alt+clicked it. That toggled close back on instead of removing the key (F8), so I undid it. Clicking exactly at 0 also toggled. Undid again.
11. **Per-set spacing.** Nothing explained it. Opened the existing layer `screams` to see how per-set spacing looks (coloured dots, "per set" column).
12. **Per-set keys.** Back in whispers, double-clicked the spacing track. This always added a *soft* key, even with the close chip selected. Got close keys by first dragging soft keys out of the way (F2).
13. **Tuning spacing.** About 25 drags and nudges. The axis rescales after every drop, and the key holding the maximum behaves erratically (F6).
14. **Checking.**
    - Why / when hung on "Asking the director…" for more than 25 s. It worked after switching tabs and back (F9).
    - Listen: opened the next turn from Why / when.
    - Layer preview: played it.
15. **Save.** Changes → note → Save 1 file → "Saved". Reloaded and the layer was intact.

## 3. Findings

### Genuine bugs

**F5. A spacing-key drag ran away.** (bug)
- *Trying to:* lower the single spacing key at 0 (20 s) by dragging it straight down 17 px.
- *What happened:* the key was replaced by a key at **intensity 1.76** with **1160 s** spacing. The x position changed even though the drag was purely vertical.
- *Afterwards:* Undo restored it, and later small drags behaved. I couldn't reproduce it on purpose.
- *Likely cause:* the spacing axis autoscales to the keys' own min/max, so the axis may rescale under the pointer during the drag (see F6).
- *Screenshot:* `shots/29-spacing0.png`

**F6. The spacing track doesn't show where a key is.** (bug / confusing)
- *Plotting:* with a single spacing key, the dot is drawn at the top of the track whatever its value. Dragging 20 → 8.21 s left the dot and the dashed line exactly where they were (`shots/32-after-drag.png`, `shots/33-spacing-big.png`).
- *Autoscaling:* with several keys the axis rescales to min–max after every drop. The key you just placed snaps to a different spot, the axis has no tick values, and the pixels per decade change from one edit to the next.
- *Dragging the maximum key:* the value moves the wrong way. Dragging it 0.4 px **down** changed 20.5 → 20.7 s, and steps were about 0.7 s in jumpy increments.
- *Dashed lines:* the legend says "Dashed lines are baselines with no keys", but close's line stayed dashed after it had a key at 2 (`shots/46-close-selected-dbl2.png`).

**F7. Clicking at the start of a set row lands just after 0.** (bug / clumsy)
- *Trying to:* switch close off at intensity 0 by clicking the close row at the left edge.
- *What happened:* the key was made at **0.01**, not 0. There's no snapping to 0 or to existing keys. That stray key is now in the saved file.

**F8. Alt+click on an on/off key toggles instead of removing.** (bug)
- The hint says "Alt+click removes". On the Sets-on row, Alt+click on the 0.01 key switched close on there instead of deleting the key.
- I found no way to delete the stray 0.01 key.

**F9. Why / when hung on first open.** (bug)
- It stayed on "Asking the director about the next 24 h…" for more than 25 s (`shots/60-why-when.png`).
- Switching to Plays with and back gave the answer at once (`shots/62-why-when-2.png`).

**F10. Hover readout showed the wrong intensity.** (bug, low confidence; may be an automation artifact)
- Hovering at intensity 0, 0.5, 1 and 2 reported "at 1.93 / 1.89 / 1.85 / 1.80", drifting down with each move and ignoring x. Later it showed nothing at all.
- Earlier in the session the readout was correct (for example "at 1.00" over the 1 line).

**F15. Server log flood while a set has no files.** (bug, cosmetic/performance)
- `server.log` gained about 33,600 lines of "No valid files or duration data for set main/set2/close in layer whispers. Skipping." in the minutes when a set matched 0 files.
- Each forecast seems to log it thousands of times.

### Discoverability and design: response / keyframe editing

**F1. Keys can't be typed, only dragged.** (clumsy; nearly a blocker for exact specs)
- The response table looks like the place to type values but is read-only.
- Clicking, double-clicking or right-clicking a key does nothing.
- There's no key inspector, and expert settings have nothing for keys.
- *Cost:* exact values like 0.4 gain or 20 s took 3–6 drag-and-read cycles each, some needing sub-pixel mouse moves. A person with a real mouse would settle for ±5%.
- *Also:* double-clicking a track adds a key with the *interpolated* value, not the value where you clicked (`shots/24-dbl-volume-at-1.png`).

**F2. Per-set and layer-wide keys are hard to tell apart and hard to target.** (confusing)
- Nothing says how to make a per-set spacing key rather than a layer-wide one. Double-clicking the spacing track made a per-set key for whichever set's line was under the cursor.
- When the lines overlap, it always picked **soft**. Selecting the close chip first changed nothing (`shots/46-close-selected-dbl2.png`).
- To key close I had to drag soft's key out of the way, add the close key, then put soft back.
- White dots are layer-level and coloured dots are per set. This isn't explained anywhere I found.
- When keys sit on the same point there's no way to choose which one you grab: the soft key won every time.

**F3. Three spacing values compete, and the inspector field is silently dead.** (confusing; arguably a bug)
- A Blank layer gets a response key with 20 s spacing at 0, while the inspector shows Spacing "not set".
- Typing 12 into the inspector changed nothing audible: the readout still said "every 20.0 s" (`shots/19-per-sound-hover-spacing.png`). There was no hint that a key overrides it.
- The inspector help even says "The response editor can vary it with intensity".
- *End result:* base 12, layer key 12.1 and per-set keys all apply to "soft at 0", and nothing shows which one wins.
- I found no way to delete just the layer-level spacing from key 0. The hint says Alt+click removes keys, but with volume on the same key I didn't risk it.

**F4. Volume only in dB.** (clumsy)
- The brief, and probably most designers' notes, give linear gain (0.25 / 0.4 / 0.6). The UI takes only dB, so I converted by hand (−12.04 / −7.96 / −4.44).
- The base "Volume 0 dB" is also not obviously "1".

**F11. The volume track says "dB, per set" but volume keys are layer-wide.** (confusing)
- I found no way to give one set its own volume. When close is off, its line drops to a floor below −30, drawn over the Sets-on label area.

**F12. "Switch it on or off from there" is unclear about what happens before the first key.** (confusing)
- Close showed as off at 0 even though key 0 had no "on" entry. Clicking at 0 then toggled it *on*.
- The editor never says what holds before the first on/off key.

**F13. Warning banners move the whole editor.** (clumsy)
- "Set close is never on" appears above the chips and pushes the graph down 29 px. It vanishes after the next click and the graph jumps back (`shots/37-close-off.png`, then `shots/38-close-on-at-1.png`).
- Anyone clicking keys in quick succession will mis-hit.

### Other discoverability and design issues

**F14. "+ Pattern" doesn't focus the new field.** (clumsy)
- Typing straight after pressing it goes nowhere (`shots/14-empty-pattern.png`).

**F16. Set rename is hidden.** (clumsy)
- It's under **Actions…**. Clicking or double-clicking the set name doesn't edit it.

**F17. The tag field doesn't suggest existing tags.** (confusing)
- Typing "whis" suggested nothing, although `whisper` exists and has a limit (`shots/16-tag-typing.png`). A typo would quietly create a new tag with no limit.

**F18. Undo/Redo seems to be project-wide.** (confusing)
- After undoing in whispers, Redo was enabled on `screams` and `moans` (`shots/43-ref-screams.png`).
- Pressing Undo on one layer's page could change another layer.

**F19. No view of the layer's data anywhere.** (design)
- Changes shows "whispers · new" with nothing inside.
- Compare… offers A/B listening, not a diff.
- I could only confirm the stored values (for example the 0.01 key and the leftover 12.1) by reading the file.

**F20. Listen view is hard to read per set.** (clumsy)
- Both sets share one row with overlapping bars, so per-set gaps are hard to measure.
- The intensity curve has no y-values and showed no hover readout.
- The layer-view mini strip is about 220×30 px (`shots/67-strip.png`).

**F21. New-layer dialog: folder list covers the buttons.** (cosmetic)
- The open folder dropdown runs past the dialog and covers Cancel/Create (`shots/03-folder-dd.png`).

**F22. Jargon in Why / when.** (cosmetic)
- It says "by pickWeight alone".

### Things that worked well

- **Regex patterns:** a live match count and file list, plus clear warnings ("matches no files", "is never on").
- **Edit history:** every drag recorded with a readable label ("move close spacing key").
- **Why / when:** lost turns explained by tag ("whisper: dementia (4)"), with a **Listen** jump to the next turn.
- **Saving:** a clean flow with a note, and the result survived a reload.

## 4. Suggestions

- **Typeable keys.** Make the response table editable, or let a click on a key open a small editor: at, volume (dB *and* gain), spacing per set, on/off. Keep dragging for rough shaping.
- **Spacing axis.** Fix it with tick labels, and don't rescale during a drag (or until the drag ends).
- **Choosing the set.** Make per-set vs layer-wide explicit: the selected set chip should set which set a double-click edits, with a legend for white vs coloured dots and a way to pick between overlapping keys.
- **Removing parts of a key.** Allow it (for example "clear layer spacing at this key"). Show which spacing source wins, and grey out or flag the inspector Spacing when keys override it.
- **On/off keys.** Snap to 0, 1, 2 and to existing keys. Make Alt+click remove them as the hint says.
- **Layout.** Put warnings where they don't move the editor.
- **Small fixes:**
  - Tag autocomplete from project tags.
  - Focus a new pattern field.
  - Rename a set by clicking its name.
- **Data view.** A read-only "view as data" (or a diff in Changes) for a new or changed layer.
- **Listen view.** Split rows by set, and give the intensity curve values or a hover readout.
