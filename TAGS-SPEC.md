# Tags on layers and sets, and how combinations play (draft 3, 2026-12-08)

Draft 2 takes in the user's answers to draft 1 (section 5). Draft 3 adds the answers to E and F and how they fit
the director (section 6). **Built 2026-12-08:** pair rules, companions, Studio sliders (see HANDOFF). Set tags
(section 3) are not built yet.

**The goal:** some combinations should play together more or less often. Sometimes they should line up exactly:
`mus_pensive` with the train-station ambience works like two stems of one piece. Each can still play on its own.

## 1. What the director does today

- **Lanes:** the director fills lanes, lowest first. In each slot a lane walks its running order (each layer
  appears `pickWeight` times) and takes the first layer that's free and fits the tag rules.
- **Tag rules:** only two exist today, and both are checked against what's already on:
  - **limit:** at most N layers with a tag at once;
  - **excludes:** never with a tag that's playing.
- **Stateless:** a lane depends only on lower lanes at the same time, so plans stay a pure function of (seed, time).
- **Sets:** a set is chosen by intensity (on/off keys), or by chance once per appearance (`hold: set`). Sets have
  no tags yet.

## 2. Pair rules: chance and overlap

A rule is set for a pair of tags (both ways; one-way rules aren't wanted). It has two numbers from 0 to 1.

```json
"pairs": [
  { "tags": ["hunter", "hunter"], "together": 0.8, "overlap": 0.5 },
  { "tags": ["pensive", "station"], "together": 1, "overlap": 1 },
  { "tags": ["music", "speech"], "together": 0 }
]
```

### 2.1 `together`: the chance they overlap

- **What it means:** when a layer with tag A appears, `together` is the chance that a layer with tag B overlaps it
  (and the same the other way round).
  - 0 = never at the same time. This is what `excludes` does today; `excludes` becomes shorthand for it.
  - 0.5 = half the time.
  - 1 = always, when tag limits allow.
- **How it works: companions.** Each appearance of A gets one seeded roll from its own id. If the roll succeeds, the
  director adds a **companion appearance** of a B layer. That layer is picked among B-tagged layers by their pick
  weights, and its span is worked out from A's span (2.2). It's a pure function of A's appearance, so plans stay
  stateless.
- **Limits:** a companion still respects tag limits. If B is at its limit at that time, the companion is dropped and
  why/when shows "companion skipped: music at its limit".
- **When the roll fails:** with `together` below 1 and the roll failed, B doesn't join this appearance. B can still
  be picked by its own lanes, and then it overlaps by chance. Should a failed roll also keep B away from A?
  - **Yes:** `together` becomes exact (0.5 means half).
  - **No:** `together` is a minimum.
  - **Proposal:** keep B away, so the number means what it says (question E).
- **Each layer still plays on its own:** its normal lane picks are unchanged.

### 2.2 `overlap`: how much of the pair's time is shared

The answer to "of the time they're together, how much do both play?":
- 1 = they start and stop at the same moment. The companion gets exactly A's span: the stems case.
- 0.5 = half of the pair's combined time is shared: B starts part-way through A, or ends part-way through.
  Which side (before or after) is a seeded roll.
- 0 = they "kiss": B starts as A ends, or ends as A starts. Never both at once, but always one after the other.

The companion's length equals A's. The shared part is placed at the start or end of A by a seeded roll.

### 2.3 Lining up for stems-like pairs (`overlap: 1`)

- **Same start:** with `overlap: 1` and both layers on `hold: file`, the companion starts on the same sample as A,
  and both loop from there.
- **Same length needed:** they only stay in step if their files are the same length (as real stems are). The Studio
  warns when a pair at overlap 1 holds files of different lengths, and suggests a single stems layer instead if
  they never play apart.
- **Fades:** a companion at overlap 1 fades in and out with A (one envelope), so the pair moves as one.

## 3. Tags on sets

```json
"sets": { "hunter": { "files": [ ... ], "tags": ["hunter"] } }
```

- **Steering:** when a layer picks a set by chance (`hold: set`, or in-turn with several on), the pair rules steer
  it. For example, `mus_mixed`'s Hunter piece is more likely while `necro_hunter` is on.
- **Limits (user: yes):** a set's tags count towards tag limits while that set plays. A layer is picked by its own
  tags. Its chosen set then adds its tags; if that would break a limit, another set is picked, or the appearance is
  skipped.
- **Companions:** a pair rule on a set's tag starts a companion only when that set is the one playing.

## 4. In the Studio

- **Rules → Tags:** each pair rule is a row with two 0–1 sliders: "together" and "overlap".
- **Forecast:** shows the effect, e.g. "mus_hunter with necro_hunter: 4 % → 22 % of its time; when together, 50 %
  shared".
- **Listen:** draws companions joined to the appearance that brought them.

## 5. Decisions (user, 2026-12-07)

- **A.** A number per pair, from 0 to 1.
- **B.** Pair rules work both ways; there are no one-way rules.
- **C.** Set tags count towards limits too.
- **D.** Pair rules only raise or lower the chance they play together. Instead of stretching their time together,
  there's a separate `overlap` (0–1) for how much they overlap, with 1 for start and stop together.

## 6. Decisions on E and F (user, 2026-12-08), and how they fit the director

- **E. Exact:** "integrated into the spacing decided by the seeds so all our probabilities are accurate". A failed
  roll keeps B away from A, so `together` is the real share, and the forecast counts it.
- **F. A companion takes a lane**, enforced in the director (it never adds a layer on top of the lane count).

How this fits the stateless lanes (proposal, draft 3):
- **The roll belongs to A's appearance** (its block id, so a stay that merges pieces rolls once).
- **Lower lanes are fixed first.** When lane i is about to pick A for a piece:
  - A B layer already overlaps it from a lower lane: A is only eligible if the roll succeeds (that B is its
    companion, nothing to add). A failed roll makes A ineligible there, like `excludes`, so B doesn't overlap
    it by accident.
  - No B overlaps: A is eligible either way. Success reserves a companion; failure marks B as "kept away" for
    A's span.
- **Higher lanes:** a reservation from a lower lane claims the lowest higher lane over the companion's span
  (2.2): that lane's pieces are cut around the span, and the span plays the companion. "Kept away" makes every B
  layer ineligible in higher lanes during A's span (why/when: "kept away: hunter roll").
- **Edge cases:**
  - **No higher lane** (A in the top lane): the companion goes in the first density high lane open then, or is
    dropped and shown as "companion: no lane".
  - **Both ways:** a rule is symmetric, but it can only be exact from one side, since one A can overlap two Bs.
    It's measured from the appearance that starts first, and the forecast shows both sides.
  - **Tag limits:** a companion that would break a limit is dropped and shown as "companion: music at its limit".
    The forecast counts this, so the shown share is the real one.

## 7. Order of work

1. Pair rules in tags.json (`pairs`; `excludes` read as `together: 0`). Companions in the director, with why/when
   reasons. Stateless tests (any window and seed give the same plan).
2. `overlap` placement, the shared envelope at 1, and the same-start alignment for held loops.
3. Studio: Rules → Tags pair sliders and forecasts; companions drawn in Listen.
4. Set tags: schema, set picking, limits, companions per set.
