# UI audit round 2: building `necro_slasher` in the Studio by hand (2026-12-05)

I used the Studio on port 5181 against an isolated copy of `projects/deadspace` with `layers/necro_slasher.json` deleted, after rebuilding the UI (`npm run studio:build`). I drove headless Chromium through Playwright and read screenshots. I did not read the Studio source, STUDIO-SPEC.md or the combined round-1 audit. I did not call /api/ endpoints to make changes. I did look at the original `necro_slasher.json` before starting (the brief is a description of it) and diffed my saved file against it at the end. Screenshots are in `audits/2026-12-05-ui-build-necro-slasher-shots/`, which this file calls `shots/`.

The whole build took about 15 minutes of clock time. Round 1 took much longer for a simpler layer.

## 1. What I built and how close it is

The layer was saved, and it survived a page reload (`shots/52-saved-reloaded.png`).

| Field | Asked for | Result | Notes |
|---|---|---|---|
| Name | `necro_slasher` | `necro_slasher` | Set in the New layer dialog. |
| Notes | "Slashers: growls, then snarls, then roars and frenzied attacks." | same | |
| Folder | nec | nec (201 files) | Picked in the New layer dialog. |
| Tag | necro | necro | "Plays with" shows "at most 1 at a time · shared with necro_brute, necro_divider, …". |
| Volume | 1 | 0 dB, not written to the file | Same as round 1: the default isn't saved. It means the same thing. |
| Jitter | 3 s | 3 s | |
| Position | per sound | Per sound | |
| pickWeight | 0.2 | 0.2 | The field is called **Turns** (F2). |
| Set growl | `cfs_sup_slasher_growl_0N.exa.ogg` | `cfs_sup_slasher_growl_0\d\.exa\.ogg`, 6 files | |
| Set snarl | `cfs_slasher_snarl_0N.exa.ogg` | `cfs_slasher_snarl_0\d\.exa\.ogg`, 3 files | |
| Set roar | `cfs_slasher_roar_0N` + `cfs_sup_slasher_roar_0N` | two patterns, 8 files | The original uses one regex, `cfs_(sup_)?slasher_roar_…`. Both match the same 8 files. |
| Set attack | `slasher_maniacal_attack_merged_0N.ogg` | `slasher_maniacal_attack_merged_0\d\.ogg`, 3 files | |
| Attack bursts 1–3, gaps 0.5–1.2 s | per set | **missing** | The UI has no per-set burst. A layer burst would also burst the growls, snarls and roars (F1). |
| Key 0 | vol 0.2, growl on, growl 14 s | exact | |
| Key 0.8 | vol 0.3, growl+snarl, growl 11 / snarl 15 | exact | |
| Key 1.4 | vol 0.4, snarl+roar, snarl 9 / roar 14 | exact | The key was added at 1.65 by double-click, then moved by typing 1.4. |
| Key 2 | vol 0.45, snarl+roar+attack, 7 / 10 / 9 | exact | |
| Leftovers | — | none | No stray layer spacing and no stray keys. This was a big problem in round 1. |

When I diffed the saved file against the original `projects/deadspace/layers/necro_slasher.json`, it showed only these differences:

```
.volume                 1 => (absent)                      same meaning (default)
.sets.roar.files        one regex => two patterns           same 8 files
.sets.attack.burst      {"count":[1,3],"gap":[0.5,1.2]} => (absent)   cannot be made in the UI
```

**Verdict:** the saved layer matches the brief except for the attack set's burst.

## 2. Findings

### F1. A burst can't be put on one set — blocker
- **What I did:** I looked for burst settings on the attack set: the set panel, its Actions… menu, a right-click on the set chip, and the panel again with expert settings on. Then I tried Inspector → "+ Add behaviour" → Burst.
- **What happened:** Burst exists only as a layer behaviour (Sounds 3–6, Gap 0.1–0.25 s by default), with no choice of which sets it applies to. The set panel holds only patterns and the file list (`shots/19-attack.png`, `shots/48-burst-block.png`).
- **Expected:** a burst option on the set, or a "which sets" choice inside the Burst behaviour.
- **Result:** I removed the layer burst, because it would have made the growls, snarls and roars burst too. The saved layer has no burst.

### F2. pickWeight is labelled "Turns", and its help text doesn't mention weight — confusing
- **What I did:** I looked for pickWeight in the inspector.
- **What happened:** No field mentions weight. The forecast line says "by weight alone 5.6%", but the only number field nearby is **Turns**, whose help says "whole numbers are turns, a fraction is a chance at one more" (`shots/07-inspector-lower.png`). I had to open `necro_brute` to confirm it. There the field shows 0.2, with "pickWeight 0.2: one place in 20 % of rounds" under it. That line only appears after a value has been entered (`shots/48-burst-block.png`).
- **Expected:** the label or the help text mentions pickWeight / weight before you type a value.

### F3. You can't hear a single set — slow
- **What I did:** I looked for a way to play only the snarl set.
- **What happened:** The "Hearing" menu offers only "necro_slasher alone" and "the mix", whichever set is selected (`shots/37-hearing-options.png`). The More menu has variant comparison but no solo. Hovering or right-clicking a set chip gives nothing. The only ways to hear one set are to preview its files one at a time, or to switch the other sets off in the key editor and then undo.
- **Expected:** a "snarl alone" choice in Hearing when a set is selected, or a solo button on the set chip.

### F4. After a reload the Studio opens a different layer — confusing
- **What I did:** I reloaded with unsaved changes. The browser showed its "leave site?" prompt, and I accepted it.
- **What happened:** The draft survived: "Changes · 1 file" was still there, and so were the dot on necro_slasher and the undo history. But the page opened on `alarm`, not on the layer I had been editing (`shots/43-after-reload.png`). The Undo button was enabled while I was looking at alarm, with nothing to say it would change necro_slasher.
- **Expected:** reopen the layer that was open before, or label Undo with the layer and step it applies to.

### F5. Ctrl+Z / Ctrl+Y do nothing; the Undo button doesn't say what it will undo — slow
- **What I did:** I clicked an empty area, then pressed Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y.
- **What happened:** Nothing changed. The Undo and Redo buttons work, and undo even works across a reload. Neither button has a tooltip naming the step. Edit history does name every step (`shots/47-edit-history.png`).
- **Expected:** the usual keyboard shortcuts, plus a tooltip such as "Undo: key attack spacing".

### F6. Two fields in the key editor share the "not keyed" placeholder — confusing (minor)
- **What I did:** At key 0 I meant to type the growl spacing. I aimed at the first empty "not keyed" field after Volume.
- **What happened:** That field was "Spacing (layer)", not growl's spacing. When nothing is keyed, the layer spacing, every set's spacing and the volume field all show the same "not keyed" text. I set a layer spacing of 14 by mistake and had to clear it with its ×. The labels above the fields are right, so this mostly catches someone who goes by position (`shots/23-key-edit.png`, `shots/27-key0-growl14.png`).
- **Expected:** set the layer-spacing field apart more clearly from the per-set rows, for example by grouping it under the per-set table as "whole layer".

### F7. The spacing chart draws lines for sets that are off — confusing
- **What happened:** The spacing chart draws attack's 9 s line across the whole range from intensity 0, and growl's line past 1.4, although attack is on only at 2 and growl is off above 1.4 (`shots/33-overview.png`). The volume chart, by contrast, drops sets that are off to a floor line. That floor is a green line along the bottom, which I first took for a set (`shots/25-key0-done.png`). The hover readout explains it ("attack at 0.36: off").
- **Expected:** fade or hide the spacing line where a set is off, as the Sets-on bars do.

### F8. Moving a key leaves a no-op entry in the history — cosmetic
- Typing 1.4 into "At intensity" and pressing Enter recorded both "move key 1.65 → 1.4" and "move key 1.4 → 1.4" (`shots/47-edit-history.png`). Undo has to step through the empty entry.

### F9. Narrow columns in the set file list; the bottom bar truncates during preview — cosmetic
- In the set file list, file names wrap onto two lines and lengths break as "10.4 / s" (`shots/18-roar.png`).
- While a preview plays, the bottom bar truncates "necro_slasher alon", "steps with hold" and "Draf" (`shots/34-preview.png`).

### F10. "CHECK" badges only explain themselves on hover — cosmetic
- After the first key, all four set chips showed an orange **CHECK** badge (`shots/25-key0-done.png`). The reason appears only as a hover title, after a delay: "set growl has no spacing where it is on, so it never plays". The badges disappear once spacing is keyed. This is useful, but you have to hover to find out what it means.

### F11. A few console errors while adding the attack set — cosmetic / unknown
- While I typed the attack pattern, the console logged four `410 (Gone)` resource errors. Nothing visible went wrong.

## 3. Round-1 problems that now work well

- **Typing exact key values.** Clicking a key row opens a "Key at intensity N" editor. It has fields for intensity, volume in dB and "as gain", layer spacing, and Sets-on checkboxes, with per-set spacing and gain below (`shots/23-key-edit.png`). Typing 0.2 for gain gave exactly 0.2 in the file. Round 1 needed sub-pixel dragging to get close.
- **Moving a key to an exact intensity.** I double-clicked near 1.65 and typed 1.4 into "At intensity". The key moved exactly (`shots/30-moved-key.png`). Double-clicking near 0.8 and 2 landed on exactly 0.8 and 2.
- **No stray keys or leftover spacing.** The new key table lists every key (`shots/32-key2.png`). Each field has an × to remove it, so the 0.01 key and the shadowed layer spacing from round 1 didn't happen.
- **"Key it here" for Sets on** makes it clear that a key holds until the next one. The ▾ markers on the chart show where on/off keys are.
- **Changes now shows the JSON** of a new layer (`shots/45-changes.png`). The **Edit history** tab names each step (`shots/47-edit-history.png`).
- **Hover readout** under the chart: "growl at 0.36: -12.2 dB, every 12.5 s · snarl at 0.36: off …" (`shots/33-overview.png`).
- **Preview and stop.** The ▶ on a file turns into a stop button with a "Stop (Esc)" tooltip, the bottom bar shows what is previewing, and Esc stops it (`shots/34-preview.png`).
- **Playing the layer alone** works straight away. A playhead and intensity marker move on the chart (`shots/36-play-alone.png`).
- **Why / when** loaded in under a second: "On 3.2% of the time… Next turn at 11:38 AM… 1031 not reached / 40 sat out by chance" (`shots/42-why-done.png`).
- **Reloading with unsaved changes** shows the browser's leave-site prompt, and the draft and undo history survive (but see F4).
- **Patterns.** The file count updates as you type, and a red "0 FILES" badge plus a warning line under the editor show when a pattern matches nothing (`shots/16-add-set.png`). Regex backslashes typed from the keyboard are kept.
- **New layer dialog** takes the name and folder up front (`shots/04-created.png`).

## 4. Not possible / not tried

- **Comparing with the original in the Changes view.** The copy had no saved `necro_slasher`, so Changes showed it as "new", and Earlier saves held only other layers' history. Nothing in the UI could show the original. I compared the files outside the UI (section 1).
- I did not try shaping keys by dragging. Every value was typed.
