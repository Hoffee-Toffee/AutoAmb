# The director in a space: energy, character, even spreading (draft 1, 2026-12-11)

From the phone mark of 2026-12-09 ("whatever that algorithm is that spreads points on a sphere … could this be
used for the scheduler handling tagging rules and probabilities?") and the discussion after it. Draft: nothing
here is built. Experiments are in section 6. Sections 1–2 are the naming and the model; 3–5 are what each part
would take.

## 1. Names

**The algorithm.** Spreading points evenly on a sphere is the **Thomson problem**: points repel each other
(like electrons) until they settle. The answer is found by **relaxation**: start from some points (random from
a seed), push them apart a little at a time, repeat. The related **Tammes problem** maximises the smallest
distance instead. The closed-form shortcut is the **Fibonacci (golden-angle) lattice**: point *i* of *n* is
placed directly, with no starting state and no iterations. More generally these are **low-discrepancy
sequences** and **blue noise** (PLAN.md, phone marks 2026-12-08/09).

**"Intensity"** comes from Dead Space and fits it, but not New Zealand birdsong or a Minecraft cave. Proposed:

| Now | Proposed | Why |
|---|---|---|
| global intensity | **energy** | How much is happening, for any soundscape: a storm, a dawn chorus, a red alert, a chase. Used the same way in adaptive game music. |
| highs | **surges** | A rise, hold and fall of energy. |
| base level | **baseline** | |
| cuts | cuts | Already neutral. |
| a layer's intensity points (`intensity: { "1.2": … }`) | **energy points** ("at energy 1.2") | The points are positions on the same scale. |
| a layer's own intensity (rest + follow × …) | open: "presence" suggested; **agitation** proposed (AUDIT-SPEC §6) | "Presence" is already the engine's word for a layer's fade in and out, and "presence 0" reads as absent. |

Size of the rename: about 1,000 uses (`src` 330, tests 344, layer files 69, the Studio 83, docs 145), and packs
on the phone carry compiled configs with `intensity` in them. Done as: Studio labels first, then the schema
with a migration (as `migrate-stream` did), and the engine reading both names until old packs are gone.

## 2. The model: what kind (tags), where and what character (space), how much (energy)

- **Tags are kinds, not similarity.** In Dead Space every tag that matters has `limit: 1` (one music, one
  necro, one creature…). Tags say what *can't* play together. The simulation (section 6.3) shows that putting
  layers near their tags mostly collides with those limits: the nearest three layers are often three necros,
  and two of them get vetoed. So tags stay as rules (limits, exclusions, pair rules), applied after any choice.
- **The space says what belongs in one scene.** A layer's position is its place or character: medical bay,
  engineering, a cave, the bush at dawn. That's information projects don't have yet: someone has to decide
  that morgue, flies and dementia go together. Spread evenly and unarranged, the space means nothing, and
  picking from it is a shuffle with extra steps.
- **Energy is a separate axis.** It has ends (0–2), while character doesn't. A sphere suits character (no
  edges: no layer starves for sitting at a border, and a wandering point never hits a wall). Two ways to
  combine them:
  - **Cylinder:** character on the sphere, energy as height. Simple: today's energy curve stays as it is.
  - **Ball:** direction = character, distance from the centre = energy. Calm sits near the centre, where
    every character is close (calm is less distinct), and surges push outward in *some direction*, so surges
    differ in kind: a creature surge, an alarm-and-machine surge, a psychological (whispers, dementia) surge.
    This matches the 2026-12-03 mark ("necros distance sways music … music of differing type and intensity").
- **The director is a point moving through the space,** computed from (seed, T) like the energy curve, so
  restarts and replays still agree. Each lane draws a layer weighted by closeness (`exp((cos θ − 1) / τ)`,
  where **τ, the temperature**, runs from coherent (small) to varied (large)), then applies the tag rules as
  today. A weighted draw is better than the nearest *n* (the same combination on every pass through a region)
  or a radius (the layer count would swing). The density curve stays in charge of how many lanes there are.

### Several points, or several spheres

- **Points per layer:** a layer can have several homes (alarm near engineering and near red alert), or one
  point per set (whispers' `soft` near the centre, `close` further out). The layer scores by its nearest
  point. Separating them isn't needed: tag limits already stop one kind from filling the lanes.
- **A sphere per lane kind** (beds, creatures, music): the director's one position is read in each, so kinds
  stay apart by construction and stay coherent through the shared position. Heavier to author, and only
  worth it if one shared space proves too crowded.

## 3. Seed, recompute, or store

The idea: store only the seed and recompute the spread wherever it's needed. Measured (section 6.1–6.2):

- **Deterministic enough.** Relaxation uses only `+ − × ÷ √`, which give the same result on every engine. A
  nudge of one bit at the start changes the end by ~1e-15, because the points settle into the same minimum.
  So phone and PC would agree.
- **But slow:** relaxation costs N² per step: 1.2 s for 67 points, 2.8 s for 129, 50 s for 400 on this PC
  (the phone slower). That's fine once, not on every start.
- **And it doesn't survive algorithm changes.** The reverse: change the iteration count or the step and
  every point moves, which is a whole-scene change on every device (HOSTING-SPEC §8). Stored positions are what
  survive an algorithm change.
- **Hand placement can only be stored.** Once a layer is dragged on a map, no seed reproduces it.

So: spread from the seed once (in the Studio, or when compiling), **store the positions in the project**
(three numbers per point), and pack them with the compiled config as now. Re-spread only on request.
**Relaxation earns its cost when adding a layer:** pin every existing point and relax only the new one, so
nothing else moves and a running stream doesn't jump. The Fibonacci lattice can't do that (adding a point
moves them all). For a first spread in 3-D, the lattice is as even as relaxation and instant (min distance
0.272 against 0.274 for 129 points).

## 4. Where even spreading helps most: the path, the surges, the rolls

- **The director's path:** waypoints taken from an even (Fibonacci) sequence in a seeded order, eased between,
  visit every region evenly. In the simulation that undid the fairness cost of nearby picking: worst
  absence 14.1 h → 10.1 h, least-played layer 0.20 h → 0.47 h a day (today's shuffle: 9.4 h and 0.47 h).
- **Surges:** each 5-minute slot rolls an 85 % chance on its own today, so droughts and clusters of big peaks
  happen. Times and peak heights from a jittered golden-ratio sequence remove those, and the result can't
  sound like a fixed cycle. Cheap, stateless (slot *k* → `frac(seed + k × 0.618…)` plus a hashed jitter), and
  measurable.
- **Rule rolls:** pair rules and pick weights (PLAN.md).

## 5. The other soundscapes

Ideas for Dead Space, New Zealand, Minecraft, Star Trek, Alien/Isolation and Saw. What each would ask of
the model:

| Soundscape | Space (where / what character) | Energy | What's new |
|---|---|---|---|
| Dead Space | ship areas: medical, engineering, mining, Unitology | random surges, cuts | (today's) |
| Alien / Isolation | station areas | one stalker's **proximity**: near = high energy, closer sounds | distance driven by energy (the engine has distance) |
| Saw | rooms, trap types | slow build, sudden cuts | clocks and mechanisms as rhythm layers |
| Star Trek | **places**: bridge, engineering, sickbay, Ten Forward | mostly calm; red alert as a surge with an alarm | places are the main axis; long calm |
| Minecraft | **biomes and caves** | low; rare cave sounds, long musical silences on purpose | silence as a choice: density down to 0 lanes; rarity done fairly |
| New Zealand | bush, coast, alpine, wetland | **driven by the clock**: dawn chorus at real dawn, night birds at night; weather surges | energy and place from wall-clock time (still a function of T, so still stateless) |

The space idea fits Star Trek, Minecraft and New Zealand better than Dead Space: they have *places*, where
Dead Space is "one horror ship". Public streams of game or film audio may draw copyright claims; New Zealand
(own or licensed recordings) has no such risk.

## 6. Experiments (2026-12-11, scratch scripts, not in the repo)

**6.1 Evenness and time** (Thomson relaxation, 400 steps, from seeded random points):

| Points | Dimensions | Time | Closest pair: random → relaxed (Fibonacci) | Largest gap: random → relaxed (Fibonacci) |
|---|---|---|---|---|
| 67 | 3 | 1.2 s | 0.055 → 0.390 (0.377) | 0.64 → 0.31 (0.33) |
| 129 | 3 | 2.8 s | 0.028 → 0.274 (0.272) | 0.42 → 0.22 (0.23) |
| 129 | 4 | 4.1 s | 0.037 → 0.412 | 0.64 → 0.48 |
| 400 | 3 | 50 s | 0.003 → 0.151 (0.155) | 0.27 → 0.13 (0.13) |

**6.2 Determinism:** one start coordinate nudged by one bit: results differ by 3e-16 after 50 steps and 1.4e-15
after 1,000. The relaxation is stable, not chaotic.

**6.3 Director, 24 h** (the 63 dynamic Dead Space layers, 16 tags with their limits and exclusions, 3 lanes,
a new pick every 4 minutes; positions = the mean of the layer's tag anchors, spread evenly, plus jitter):

| Picking | Least / median / most played (h a day) | Worst absence | Picks sharing a tag |
|---|---|---|---|
| shuffle (today, roughly) | 0.47 / 1.13 / 1.93 | 9.4 h | 7 % |
| nearby, τ 0.5 | 0.47 / 1.07 / 2.20 | 10.2 h | 10 % |
| nearby, τ 0.25 | 0.20 / 1.13 / 2.13 | 14.1 h | 11 % |
| nearby, τ 0.1 | 0.13 / 1.00 / 2.93 | 14.9 h | 12 % |
| nearby, τ 0.25, even path | 0.47 / 1.07 / 2.67 | 10.1 h | 11 % |

Reading: with positions from tags, coherence barely moves (the limits veto same-tag picks) and fairness gets
worse as τ shrinks. The even path fixes most of the fairness cost. A real test of coherence needs positions
that mean something (places), which is the authoring step in section 2.

## 7. Suggested order

1. **Even surges and rolls** (section 4), behind a director option, measured on 24 h plans: longest gap
   between surges, longest absence per layer, how close the shares come out. Small, and useful on its own.
2. **The rename** (section 1): Studio labels, then the schema with a migration.
3. **The space as an experiment:** a 2-D map in the Studio to place layers by place or character, positions
   stored in the project, the cylinder first (energy unchanged), `pick: "nearby"` with τ, the even path.
   Judged by listening to renders and by the same 24 h measures. The ball (surges with a direction) after
   that, if the cylinder works.
