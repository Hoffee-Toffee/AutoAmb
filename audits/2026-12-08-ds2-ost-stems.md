# Dead Space 2 in-game OST in `Amb Cats/mus`: which files are stems (2026-12-08)

The 270 `Dead_Space_2_Ingame_OST_-_NNN_…` files (flattened into `mus` on 2026-12-08). Most areas come as six files:
two **ambient** stems and their mix, and two **chase** stems and their mix.

| Role | Name in the file | What it is |
|---|---|---|
| A | Ambient Core 1 (also Alert Core 1, Layer 1) | stem |
| B | Ambient Core 2 (also Ambient Layer 2, Alert Core 2, Layer 2) | stem |
| A + B | Ambient (also Alert, or the plain name, e.g. "Brute Fight") | the two stems already mixed |
| C | Chase Buildup (also Shootout Buildup) | stem |
| D | Chase Layer (also Shootout Layer) | stem |
| C + D | Chase Peak (also Shootout Peak) | the two stems already mixed |

**How this was checked:** each mix's loudness envelope (100 ms frames) was fitted as a weighted sum of its two
stems' envelopes (and the plain-named mixes by waveform). Every mix fits, with what's left over 10–35 dB down
("fits (dB)" below; lower is closer), and the main stem lines up at the start. The mixes are the two stems at
roughly −4 to −5 dB each, sometimes one louder, so a stems layer can make them itself.

**Lengths:** an area's stems are mostly the same length to within 0.1 s. Where one is ~10 s longer (e.g.
Sequence 03's Core 2: 266 s against 256 s), the extra is a decay tail after the loop point (the level falls
10–20 dB over those seconds), not more music. To keep them together, trim the longer one to its siblings'
length (per-file `trimEnd`) or let `crossfade: "auto"` take the tail. Odd ones:
- Sequence 05's Core 1 is 219 s against 115 s for the rest: about two passes, then a quiet stretch.
- Processing Facility's chase stems are 516 s: one long piece, not a repeat (its two halves don't match).

## The groups

| Area | A | B | A+B (fits, dB) | C | D | C+D (fits, dB) |
|---|---|---|---|---|---|---|
| Sequence 01 | 14 (240 s) | 15 (240 s) | 16 (240 s) -23.8 | 17 (250 s) | 18 (250 s) | 19 (250 s) -22.9 |
| Sequence 02 | 23 (250 s) | 24 (239 s) | 25 (250 s) -16.5 | 26 (250 s) | 27 (250 s) | 28 (250 s) -15 |
| Tripod Boss | 32 (136 s) | 33 (136 s) | 34 (136 s) -21 | – | – | – |
| Upside Down | – | – | – | 38 (132 s) | 39 (132 s) | 40 (132 s) -26.4 |
| Sequence 03 | 44 (256 s) | 45 (266 s) | 46 (256 s) -11.5 | 47 (266 s) | 48 (266 s) | 49 (266 s) -28.9 |
| Sequence 04 | 50 (244 s) | 51 (254 s) | 52 (244 s) -11.5 | 53 (254 s) | 54 (254 s) | 55 (254 s) -23.6 |
| Sequence 05 | 56 (219 s) | 57 (115 s) | 58 (115 s) -13.9 | 59 (125 s) | 60 (115 s) | 61 (125 s) -15 |
| Sequence 06 | 62 (250 s) | 63 (250 s) | 64 (250 s) -22.9 | 65 (250 s) | 66 (250 s) | 67 (250 s) -17 |
| Sequence 07 | 68 (254 s) | 69 (244 s) | 70 (244 s) -21.4 | 71 (254 s) | 72 (254 s) | 73 (254 s) -25.3 |
| Cryo Morgue | 76 (259 s) | 77 (259 s) | 78 (259 s) -11.8 | 79 (259 s) | 80 (259 s) | 81 (259 s) -18.6 |
| Sequence 08 | 83 (249 s) | 84 (260 s) | 85 (260 s) -10.1 | 86 (260 s) | 87 (260 s) | 88 (260 s) -23 |
| Sequence 09 | 94 (247 s) | 95 (247 s) | 96 (247 s) -14.8 | 97 (257 s) | 98 (257 s) | 99 (257 s) -16.9 |
| Sequence 10 | 100 (253 s) | 101 (253 s) | 102 (253 s) -19.5 | 103 (253 s) | 104 (253 s) | 105 (253 s) -21.8 |
| Plaza Combat | 106 (253 s) | 107 (253 s) | 108 (253 s) -20.6 | – | – | – |
| Elementary School | 110 (246 s) | 111 (239 s) | 112 (240 s) -17.6 | – | – | – |
| Brute Fight | 121 (245 s) | 122 (245 s) | 123 (245 s) -22.2 | – | – | – |
| Sequence 11 | 125 (250 s) | 126 (250 s) | 127 (250 s) -22.2 | 128 (250 s) | 129 (250 s) | 130 (251 s) -21.3 |
| Sequence 12 | 131 (243 s) | 132 (243 s) | 133 (243 s) -16.7 | 134 (253 s) | 135 (253 s) | 136 (253 s) -26.3 |
| Sequence 13 | 137 (251 s) | 138 (251 s) | 139 (251 s) -21.1 | 140 (251 s) | 141 (251 s) | 142 (251 s) -34.7 |
| Maintenance Room | – | – | – | 146 (259 s) | 147 (259 s) | 148 (259 s) -17.7 |
| Sequence 14 | 153 (252 s) | 154 (252 s) | 155 (252 s) -18.9 | 156 (262 s) | 157 (262 s) | 158 (262 s) -23.8 |
| Sequence 15 | 159 (258 s) | 160 (258 s) | 161 (258 s) -16 | 162 (258 s) | 163 (258 s) | 164 (258 s) -17 |
| Processing Facility | 165 (253 s) | 166 (259 s) | 167 (257 s) -21.8 | 168 (516 s) | 169 (516 s) | 170 (516 s) -25.5 |
| Sequence 16 | 177 (250 s) | 178 (250 s) | 179 (250 s) -23.6 | 180 (250 s) | 181 (240 s) | 182 (250 s) -32.9 |
| Sequence 17 | 186 (265 s) | 187 (265 s) | 188 (265 s) -21.4 | 189 (265 s) | 190 (265 s) | 191 (265 s) -29 |
| Sequence 18 | 192 (251 s) | 193 (251 s) | 194 (251 s) -14.9 | 195 (251 s) | 196 (251 s) | 197 (251 s) -22.9 |
| Sequence 19 | 199 (307 s) | 200 (307 s) | 201 (307 s) -15.9 | 202 (307 s) | 203 (307 s) | 204 (307 s) -26.5 |
| Sequence 20 | – | – | – | 206 (253 s) | 207 (253 s) | 208 (253 s) -22.1 |
| Sequence 21 | 209 (254 s) | 210 (254 s) | 211 (254 s) -25.2 | 212 (254 s) | 213 (254 s) | 214 (254 s) -33.9 |
| Sequence 22 | 215 (220 s) | 216 (220 s) | 217 (220 s) -16.9 | 218 (220 s) | 219 (220 s) | 220 (220 s) -22.8 |
| Sequence 23 | 222 (246 s) | 223 (246 s) | 224 (246 s) -17.7 | 225 (246 s) | 226 (246 s) | 227 (246 s) -19.1 |
| Ubermorph | 228 (248 s) | 229 (248 s) | 230 (248 s) -19.2 | 231 (248 s) | 232 (248 s) | 233 (248 s) -18.2 |
| Sequence 24 | – | – | – | 242 (92 s) | 243 (92 s) | 244 (92 s) -19.3 |
| Sequence 25 | – | – | – | 245 (134 s) | 246 (134 s) | 247 (134 s) -21.9 |

The numbers are the files' own (`Dead_Space_2_Ingame_OST_-_NNN_…`). Notes:
- Sequence 01's B is "Ambient Layer 2".
- Sequences 20, 24 and 25 and Maintenance Room have chase stems only.
- Sequence 16's Core 1 (177) is the same recording as "Familiar Corridors" (174).
- Upside Down: "Alert" (36) and "Alert 2" (37) are separate cues; its shootout files are C, D and C + D.
- Crawlers Attack (113–115: plain, Layer, Tense) is named differently and wasn't fitted; it may be another set.

## Standalone files (93)

Cues, stingers, menu and story music, not in a stem set:
1 Title Screen · 2 Menu Music · 3 Menu Music 2 · 4 Intro · 5 Franco Is Turned · 6 Running In Strait Jacket · 7 Door Attack · 8 Security Killed From Above · 9 Passage Ambience · 10 Enter Observation Room · 11 Troubled Medical Officer · 12 Bloody Suicide · 13 Wheelchair Scare · 20 Flicker of Sanity · 21 Getting Stasis Module · 22 Puker Intro · 29 Enter Patient Care · 30 Suit Upgrade · 31 Tripod Boss Intro · 35 Tripod Boss End · 36 Upside Down Alert · 37 Upside Down Alert 2 · 41 Mall Main Music · 42 Mall Music 1 · 43 Mall Music 2 · 74 Nicole Sringe Attack · 75 Stalkers · 82 Mortuary Shunt Gravity Offline · 89 Fall From The Vents · 90 On Top of The Church · 91 Daina's Secret · 92 Tormentor Attack · 93 Blowing Up the Tormentor · 109 Isaac Meets Ellie · 113 Crawlers Attack · 114 Crawlers Attack Layer · 115 Crawlers Attack Tense · 116 Nightlight · 117 Cafeteria Puker Scare · 118 Gymn Music · 119 Elevator Scare · 120 Transportation Hub · 124 Tiedemann Turns Off Power · 143 Enter The Elevator · 144 Elevator Fight · 145 Howard Philips Apartment · 149 Security Mainframe · 150 Scare From The Ceiling · 151 Solar Array Alignement · 152 Halo Jump · 171 Fuel Storage Tripod Boss · 172 Fuel Storage Escape · 173 Enter The Ishimura · 174 Familiar Corridors · 175 The Ship Remembers · 176 Echoes in Rusted Steel · 183 Stross Attacks Ellie · 184 Tenticle Grab · 185 Isaac Kills Stross · 198 Who Am I · 205 Farewell To Ellie · 221 Core Sample Storage · 234 Killing Tiedemann · 235 Nicole Explodes · 236 Nicole Defeated · 237 Ellie To The Rescue · 238 Airless Jump · 239 Reaching The Shuttle · 240 Ending · 241 Credits · 248 Trixies Candies · 249 Toy Toy Music · 250 Levitations Music · 251 Aquarium Music · 252 Elevator · 253 Unitology Souvenir · 254 Unitology Bells · 255 Reveal Musics · 256 Lose · 257 Isaac Suicide · 258 Eye Stab Fail · 259 Chase Ending · 260 Slasher Scare · 261 Stingers Small · 262 Stingers Small Brass · 263 Stingers Medium · 264 Stingers Medium Brass · 265 Stingers Large · 266 Stingers Large Brass · 267 Slasher Plays Dead · 268 Enemy Spotted · 269 Randomized Stinger · 270 Failures

## Suggested setup (not done; the user's call)

- For each area, one **stems** layer: A, B, C and D. With the stem-level presets at "2 at a time" it goes
  A → A+B → B+C → C+D as intensity rises (ambient, then into the chase). Or keep ambient and chase as separate
  two-stem layers.
- Leave the mixed files (A + B, C + D) out of stems layers; they could be one-file versions in a plain music layer.
- Trim the ~10 s tails so an area's stems match in length.
