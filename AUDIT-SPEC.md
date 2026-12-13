# Audits: checking each layer by ear before it plays (draft 1, 2026-12-11)

**The aim:** every problem that belongs to one layer (its level, its files, its ends and joins, how it behaves as
energy changes, how it comes and goes) is found and fixed in the Studio before the layer is published. The
phone and the real streams are then left to catch what only shows up in combination: layers that relate badly.

**The shape:** an **Audit** place, where each layer has a short list of audits. Each audit is a **reel**: a
sequence of short clips, played one after another, each with a line saying what to listen for. You listen
and mark the audit passed, or flag clips. A passed audit stays passed until something it depends on changes.
Then it resets on its own, only that audit, and says what changed. Publishing (or building a pack, or going
live) warns about layers whose audits aren't passed.

Builds on what exists: `/api/seam` (a file's loop join), `/api/audition` and `/api/render` (solo renders),
`/api/preview-levels`, `/api/waveform` and `/api/quiet` (levels and fades), the layer `status`
(unpublished / published), the save history, and the measurements of the 2026-12-11 audit
(`audits/2026-12-11-levels-and-files.md`).

## 1. The audits

Six kinds. Each layer gets the ones that apply to it: Joins only where a file runs into itself (a held file, a
bed or stems, a crossfade, or no spacing); Coming and going not for always-on layers; Across energy not for
triggers. In the layer's Audits tab each audit is a fold, open until passed (or waived), closed once it is.
Clips that an automatic check flagged play first and are marked, so listening starts where problems are
likely.

| Audit | The reel | Listen for | Past marks it would have caught |
|---|---|---|---|
| **Level** | The same 8 s of a **context mix** (the always-on bed and the tag's **reference layer**, e.g. `necro_brute` for necros, chosen once per tag) without the layer, then with it, at energy 0, 1 and 2; at energy 1 also with the layer 3 dB down and 3 dB up. Measured loudness under each clip. | Too loud or quiet in the mix: does it sit right, or would 3 dB either way be better? | necros not matching (12-08) |
| **Set evenness** | Every file of each set, 3 s each (whole if shorter), at its level *as played* (after evening and set volume), in set order. Flags: too short to measure, gain at the cap, 4+ LU off the set, peaky. | One file sticking out, or wrong for the set. | |
| **Ends** | Each file's last 1.5 s and first 0.5 s, with the layer's `fadeIn` / `fadeOut` applied as the engine does. Cut-off ends first. | Clicks, cut-off tails, hard starts. | breath cut off (12-05) |
| **Joins** | Every file's loop seam (end into start, as the engine overlaps them), and for always-on layers the 5-minute join. Joins that dip first. | Dips, clicks, gaps, doubled sound. | room tones (12-05), music crossfade (12-10) |
| **Across energy** | The layer in the context mix at low, mid and high energy (0, 1, 2), 20 s each, its rhythm on. (A full sweep is the transport's job.) | Density, rhythm, spacing and level as energy rises: chaotic, too busy, too sparse, mechanical. | whispers too chaotic (12-08) |
| **Coming and going** | The layer entering and leaving as the director does it, for each `transition` it can take, plus a cut if it has `onCut`. | Fades too short or long, a build-in that jumps, a stinger that doesn't land. | fade proportional to volume (12-10), stingers (12-03) |

Keys in a reel: space plays or pauses, ← / → move between clips, **F** flags the clip with a note (the note
is kept with the file and set, so the fix can be found later), **P** marks the audit passed. An audit with
open flags can't be passed: you fix the problem, or mark the flag "won't fix" with a reason.

**Left out on purpose:** layers together (pairings, exclusions, two layers fighting, the overall mix). That's
what the phone and streams are for. Later, if wanted: a **pairs** audit for each tag pair rule (the two layers
together for 30 s).

## 2. What resets an audit

Each audit has a **fingerprint**: a hash of exactly the things it depends on. When a layer is saved, every
audit's fingerprint is worked out again. If it differs from the one stored when the audit was passed, that
audit becomes **changed since passed** and lists what changed ("fadeOut 0.15 → 0.3"). Nothing else resets.

The table as built is `FIELDS` in `src/project/audits.js` (layer, set, point, a set's values at a point,
per-file settings, project paths). In short:

| Audit | Depends on (layer fields; per set where a set has them) | Also |
|---|---|---|
| Level | `volume`, `normalize`, `duck`, `distance`, `distanceVaries`, `intensityRange`, the energy points' `at`, `volume`, `on` and set volumes, `tiers`, `stemLevels`, sets' `volume` and `files`, files' own `volume` | every file's fingerprint; the project's master volume and `normalize` |
| Set evenness | sets' `files`, `volume`, `pitch`, `disabled`; files' own `volume` and trims; `normalize`, `pitch` | file fingerprints; project `normalize` |
| Ends | `fadeIn`, `fadeOut` (and per set, and per file), trims, `startAt`, `pitch` | file fingerprints |
| Joins | `crossfade` (and per set), `epochCrossfade`, `hold`, `play`, `playlist`, `spacing`, `spacingFrom`, `wholeFiles`, `startAt`, `always`, `rhythm`, files' own fades and trims | file fingerprints |
| Across energy | `rhythm`, `phases`, `play`, `spacing`, `spacingFrom`, `jitter`, `burst`, `hold`, `position`, `distance`, `distanceVaries`, `pitch`, `fileOrder`, `playlist`, `systole`, `intensityRange`, every energy point, sets' timing and placement fields, files' weights | file fingerprints; project `fileOrder` |
| Coming and going | `transition`, `fadeFollows`, `buildIn`, `enter`, `leave`, `quiet`, `onCut`, `trigger`, `wholeFiles`, `startAt`, `always` | the project's `transitions` ranges |
| (no audit) | `tags`, `pickWeight`, `pickRange`, `stay`, `status`, `notes` | director and relational: phone and streams |

`preset` resets every audit (its defaults reach every part). The reference layer for Level isn't in the
fingerprint (it's kept as `references` in `audits.json`; changing it resets nothing).

- **Every layer field has to be in this table**, or in the "no audit" row. A unit test fails when a field is
  added to the layer schema without being placed, in the same way `DIRECTOR_FIELDS` is kept honest. Otherwise a
  new setting would silently never reset anything.
- **Engine changes:** each audit kind has a version number in the code, bumped by hand when a change to the
  engine alters what that audit hears (for example the crossfade code for Joins). That resets the audit on
  every layer that has it, with "engine changed" as the reason.
- **A file edited on disk** changes its fingerprint, so it resets every audit that plays it.
- **The reference layer** changing doesn't reset Level. (A "reference changed" note on it isn't built.)

## 3. Where it's kept

`<project>/audits.json`, committed alongside `marks.json`:

```json
{ "layers": { "whispers": {
    "ends":  { "state": "passed", "at": "2026-12-11T14:02", "hash": "9f3c…", "inputs": { … } },
    "joins": { "state": "flagged", "flags": [{ "set": "soft", "file": "sfx/whisper_ishimura_07.exa.ogg", "note": "click at the end", "state": "open" }] }
} } }
```

`inputs` keeps the values that were hashed, so "what changed" can be shown. States: not done, flagged,
passed, changed since passed, waived (with a reason).

## 4. Publishing

- **Publishing a layer for the first time** lists its audits not passed. **Saving a published layer** warns only
  when the save undoes a pass ("changed since passed", with what changed); otherwise every save of a
  not-yet-audited layer would ask. **Building a pack** and **going live** list every published layer's
  audits not passed (the server refuses with 409 and the list, until a reason is given). It's a warning,
  not a block: going ahead asks for a reason, kept as a waiver in `audits.json`.
- **The Soundscape place** shows an audit matrix: layers × audits, with a dot per state, sorted with the
  most behind first.
- **Phone marks:** when a mark is put down to a layer (MarksDrawer), it can reopen the audit that should have
  caught it ("Joins on mus_ch03"), so the audit gets a second listen after the fix.

## 5. Order of building

1. **Bookkeeping (built 2026-12-11):** `audits.json`, the fingerprints and field table with its test
   (`src/project/audits.js`, `tests/unit/audits.test.js`), the server routes (`/api/audits`, `…/record`,
   `…/gaps`, `…/waive`) and the gate on packs and going live (`tests/integration/studioAudits.test.js`); in
   the Studio, the dots in the layer header, the layer's Audits tab (live against the draft: an unsaved
   edit shows which audits it will reset), the Soundscape place's Audits view, and the warnings. Audits are
   ticked by hand at this stage, listening with the existing tools.
2. **Reels and automatic warnings (built 2026-12-11)** for Ends, Joins, Set evenness, Level and Across
   energy (`src/studio/reels.js`, routes `/api/audits/reel`, `…/clip`, `…/checks`, `…/reference`). Clips
   are rendered by the engine's chunk renderer from the engine's own gains, volumes, fades, trims and loop
   overlaps, and cached in `out/studio/audits/`. Ends: last 1.5 s, a 0.4 s breath, first 0.5 s. Joins: each
   seam of a file that runs into itself, plus three epoch handovers for always-on layers. Set evenness: 3 s
   of each file at its level as played (at its set's loudest). Level: the layer, its tag's reference and the
   bed (published always-on loops), 6 s each at energy 0, 1, 2, measured. Across energy: a 90 s and a 3 min
   sweep 0 → 2 → 0. **Revised the same day:** judging a level by toggling between different sounds was hard,
   so Level and Across energy now play the layer **in a context mix** (the bed plus the tag's reference, the
   same stretch with and without the layer, from its first sound; at energy 1 also ±3 dB), and Across energy
   is three 20 s clips (low, mid, high) instead of the sweeps. Joins appears only where a file loops into
   itself. The audits are folds in the Audits tab. The checks (`src/project/auditChecks.js`, thresholds in `THRESHOLDS`) warn in orange on
   the cards and count on the dots and the matrix; they never block or pass anything. The default reference
   is the tag's published layer closest to the tag's median level.
3. **Coming and going (built 2026-12-13):** the director's own plan for the project's seed is searched (up to
   48 h from the reels' fixed start) for the layer's activations, and one is picked to hear **entering** and one
   **leaving** for each kind of transition it can take (`transition` fast / slow, or both for "any"; "whole
   files" for `wholeFiles` and triggers, which have no fades), plus a **cut**: for an `onCut: stop` layer the
   cut that stops it, with the stingers; for a `trigger: cut` layer (a stinger) the cut it lands on, with the
   music it stops, then it playing out. Each clip is the real mix at that moment, kept to the always-on bed and
   those layers: 4 s before the layer enters to 6 s after its fade (and build-in) is done, and the mirror for
   leaving; at most 90 s (an entry keeps its start, a leaving its end). Always-on layers have no reel. No
   automatic warnings yet. Clip ids `come:enter:<kind>`, `come:leave:<kind>`, `come:cut`.
4. **The phone-mark link** and the pairs audit, if wanted.

## 6. Naming (open)

Proposed elsewhere: the global level becomes **energy** (SPACE-SPEC §1). For a layer's own level (rest + follow
× (energy − rest)), "presence" was suggested. Two catches:

- The engine already uses **presence** for a layer's fade in and out (0 = gone, 1 = fully in;
  `presenceAt` in `src/director/stateless.js`). That one is internal and can be renamed ("fade level").
- "Presence 0" reads as *absent*, but a layer at rest still plays.

Alternatives that read right at 0 (calm, still playing) and at 2 (frantic): **agitation** (calm → agitated,
fits creatures, birds, alarms, music alike), **drive**, **heat**. Suggested: **agitation**, with "the layer's
agitation follows the energy".
