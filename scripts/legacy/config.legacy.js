// LEGACY: the Dead Space config as it was before projects (2026-12-02).
// Converted once to projects/deadspace/ by scripts/convert-legacy-config.js;
// kept for reference. The live config is the project folder.

/** Record which helper made a layer (read by the converter, invisible to the engine). */
const preset = (out, name, args) => Object.defineProperty(out, '__preset', { value: { name, args } })

// ── helpers for the layer configs below ─────────────────────────────────────

/**
 * Set weights for a layer whose sets are tiers (e.g. distant → near).
 * `<set>_weight` turns a set on from the intensity key that sets it to 1;
 * keys act as thresholds. Where two tiers are on, a cycling layer alternates
 * between them, which blends one into the next.
 */
const tiers = (names, on) => Object.fromEntries(names.map((n) => [`${n}_weight`, on.includes(n) ? 1 : 0]))

// Breath: the breathing files run from calm (quiet, long) to exertion
// (short, ~20 dB louder), then asphyxiation gasps.
const BREATH = ['calm_in', 'calm_out', 'laboured_in', 'laboured_out', 'heavy_in', 'asphyx', 'heavy_out']
const breath = (...on) => tiers(BREATH, on)

/**
 * Heartbeat at a BPM: each beat is split 40:60 between systole (boom → ba)
 * and diastole (ba → next boom). In a cycling layer each set's frequency is
 * the gap *before* it, so the ba's gap is the systole and the boom's the
 * diastole.
 */
const heartbeat = (bpm, systole = 0.4) => {
  const beat = 60 / bpm
  return { diastolic_frequency: 1 / (beat * systole), systolic_frequency: 1 / (beat * (1 - systole)) }
}

/**
 * Music stems that build with intensity: stems enter one by one and all stay
 * in, the newest a little louder than the rest, and the overall level rises
 * (about -6 dB at rest), so the full build punches. A stem's `<set>_volume`
 * replaces the key's `volume`, so the rise is built into the stem values.
 */
const STEM_BUILD = {
  0: { '0_volume': 0.5, '1_volume': 0, '2_volume': 0, '3_volume': 0 },
  0.6: { '0_volume': 0.55, '1_volume': 0.65, '2_volume': 0, '3_volume': 0 },
  1.2: { '0_volume': 0.6, '1_volume': 0.7, '2_volume': 0.85, '3_volume': 0 },
  1.8: { '0_volume': 0.65, '1_volume': 0.75, '2_volume': 0.85, '3_volume': 1 },
}
/** A stems layer from a file pattern with `{n}` for the stem number (1-4). */
const stems = (pattern, extra = {}) => preset({
  category: 'mus',
  tags: ['music'],
  // All four stems together peak about +8 dBFS before the master gain. 0.4
  // puts music about 1-2 dB above the rest of the mix at a high (measured
  // 2026-12-02: at 0.28 it sat ~2 dB under it and sounded subdued), with
  // full-mix peaks still a few dB under the limiter.
  volume: 0.4,
  sets: Object.fromEntries([0, 1, 2, 3].map((i) => [i, pattern.replace('{n}', String(i + 1))])),
  intensity: STEM_BUILD,
  variance: 0,
  frequency: 0,
  bufferBetweenSounds: true,
  cycleMode: 'stems',
  crossfade: 0.05,
  holdFile: true, // one piece per activation, looping (not a new one each loop)
  transition: 'slow', // music always eases in and out
  buildIn: 90, // stems enter one by one over the first ~90 s, then follow the global level
  pickWeight: 2, // picked twice as often as other layers: music ~35% of the time, not ~23%
  ...extra,
}, 'stems', [pattern, extra])

/**
 * A looping bed whose tiers all play at once (cycleMode 'parallel'), each
 * with its own volume curve. `points` are [intensity, tier, volume]: each
 * tier peaks at its point and fades linearly into its neighbours, so as
 * intensity moves, one tier crossfades into the next (distant → near) even
 * part-way through a loop.
 */
const bed = (category, tags, sets, points, extra = {}) => {
  const names = Object.keys(sets)
  const intensity = {}
  for (const [at, tier, volume] of points) {
    intensity[at] = Object.fromEntries(names.map((n) => [`${n}_volume`, n === tier ? volume : 0]))
  }
  return preset({
    category,
    tags,
    volume: 1,
    sets,
    intensity,
    frequency: 0, // gapless
    variance: 0,
    directionality: 'none',
    bufferBetweenSounds: true,
    cycleMode: 'parallel',
    crossfade: 3, // each tier's loops blend into each other
    holdFile: true, // one room per activation, not a new file every loop
    transition: 'slow', // long looped beds always ease in and out
    ...extra,
  }, 'bed', [category, tags, sets, points, extra])
}

export default {
  config: {
    audioDir: 'C:\\Users\\Admin\\Music\\Amb Cats',
    outputFile: 'output.mp3',
    duration: 15 * 4 * 5,
    chunkDuration: 15,
    scheduleGranularity: 0.01,
    frequencyUnit: 1,
    // How a set picks its next file: 'shuffle' plays every file once in a
    // seeded random order before any repeats (a shuffle bag, per activation);
    // 'weighted' favours files played less. A layer's `fileOrder` overrides.
    fileOrder: 'shuffle',
    // Master gain: the soundscape's loudness. 0.6 puts the full mix at about
    // -16 LUFS with peaks under -1 dBFS, so the -1 dBFS limiter
    // (config.limiter) is only a safety net. YouTube turns down anything
    // louder than about -14 LUFS, but never turns quiet streams up.
    volume: 0.6,
  },
  // The live encoder (npm run stream). The RTMP URL holds the stream key, so
  // it comes from the AUTOAMB_STREAM_URL environment variable, never config.
  stream: {
    output: 'out/stream/stream.mp4', // used when no URL is set
    background: 'assets/deadspace-background.jpg',
    bufferChunks: 4, // rendered ahead: startup wait vs headroom
    workers: 2, // chunks rendered at once
    fps: 30,
    videoBitrate: '2500k',
    audioBitrate: '192k',
  },
  director: {
    // Director V2: one global intensity that all layers follow (see
    // src/director/globalIntensity.js); layers fade in and out separately.
    mode: 'v2',
    global: {
      base: { knot: 600, range: [0.2, 0.9] }, // a slow wander between highs
      highs: {
        every: 300, // about one high every 5 min
        chance: 0.85,
        peak: [1.3, 2],
        hold: [5, 40],
        rise: { fast: [10, 30], slow: [60, 150] },
        fall: { fast: [15, 40], slow: [90, 200] },
      },
    },
    // Coming in / going out (seconds); a layer's `transition` picks the kind.
    transitions: { fast: [4, 15], slow: [25, 60] },
    minLayers: 4,
    maxLayers: 3, // three dynamic layers at once (plus the constant ones) sounded best
    // Each layer plays 3-6 min; a repeat pick extends it instead, up to 12.
    minDuration: 60 * 3,
    maxDuration: 60 * 6,
    maxExtended: 60 * 12,
    // Handovers overlap ("one over") or leave a gap ("one under") of 20-40 s,
    // alternating, and no two layer starts/ends fall within 20 s.
    transitionGap: [20, 40],
    transitionSpacing: 20,
    // At most this many layers with a tag at once (a layer with several
    // tags counts towards each).
    tagLimits: {
      music: 1,
      room: 2,
      speech: 1, // announcements and computer voices never overlap
      vocal: 2, // screams, panic, moans, babble may overlap
      whisper: 1,
      necro: 1,
      metal: 2,
      alarm: 1,
      eerie: 1,
      machine: 1,
      fire: 1,
      creature: 1,
    },
    // Never together: music and voices (except a lane's own brief handover).
    tagExclusions: [
      ['music', 'vocal'],
      ['music', 'speech'],
    ],
  },
  layers: {
    // ── clarke: always on ──────────────────────────────────────────────────
    breath: {
      isConstant: true,
      rhythm: true, // keeps breathing across the 5-min epochs
      category: 'isc',
      tags: ['clarke'],
      volume: 1,
      sets: {
        calm_in: 'isac_vx_breathing_hlmt01_(0[0-4]).ogg',
        calm_out: 'isac_vx_breathing_hlmt01_(0[5-9]).ogg',
        laboured_in: 'isac_vx_breathing_hlmt01_(10|12|19|2[01]).ogg',
        laboured_out: 'isac_vx_breathing_hlmt01_(11|1[3-8]|2[2-7]).ogg',
        heavy_in: 'isac_vx_breathing_hlmt01_(2[89]|3[0-2]).ogg',
        asphyx: 'isac_vx_breath_asphyxiation_hlmt01_\\d{2}.ogg',
        heavy_out: 'isac_vx_breathing_hlmt01_(3[3-7]).ogg',
      },
      // Buffered: the gap before a sound is 1 / its set's frequency. Short
      // after an inhale, longer before the next breath, shrinking per tier,
      // but never racing: even at the top a breath takes about 2.5 s.
      calm_in_frequency: 1 / 2,
      calm_out_frequency: 1 / 0.3,
      laboured_in_frequency: 1 / 1.4,
      laboured_out_frequency: 1 / 0.25,
      heavy_in_frequency: 1 / 0.9,
      heavy_out_frequency: 1 / 0.2,
      asphyx_frequency: 1 / 0.9,
      // Louder tiers are louder files (calm in ~-43 dB, heavy ~-25 dB,
      // asphyxiation ~-15 dB), so the gain eases off as intensity rises. At
      // the top a gasp replaces the inhale (gasp in, heavy out), turned down
      // to sit at the heavy breaths' level instead of jumping out.
      intensity: {
        0: { volume: 1.6, ...breath('calm_in', 'calm_out') },
        0.6: { volume: 1.3, ...breath('calm_in', 'calm_out', 'laboured_in', 'laboured_out') },
        0.9: { volume: 1.1, ...breath('laboured_in', 'laboured_out') },
        1.3: { volume: 0.9, ...breath('laboured_in', 'laboured_out', 'heavy_in', 'heavy_out') },
        1.6: { volume: 0.7, ...breath('heavy_in', 'heavy_out') },
        1.85: { volume: 0.6, asphyx_volume: 0.25, ...breath('asphyx', 'heavy_out') },
      },
      variance: 0.15,
      directionality: 'none',
      cycleMode: 'sets',
      bufferBetweenSounds: true,
    },
    heartbeat: {
      isConstant: true,
      rhythm: true, // keeps the beat across the 5-min epochs
      category: 'isc',
      tags: ['clarke'],
      volume: 1,
      sets: {
        systolic: 'marker_heartbeat_01_boom_ba_seq_00.ogg',
        diastolic: 'marker_heartbeat_01_boom_ba_seq_01.ogg',
      },
      // Calm 45 BPM to 140 BPM highly stressed (from the earlier heartbeat
      // notes), 40:60 systole:diastole. Volume rises so it becomes prominent,
      // peaking at 0.5 (the user, 2026-12-02: the old resting 0.5 is the
      // right level for the peak).
      intensity: {
        0: { volume: 0.07, ...heartbeat(45) },
        0.5: { volume: 0.11, ...heartbeat(60) },
        1: { volume: 0.18, ...heartbeat(90) },
        1.5: { volume: 0.32, ...heartbeat(115) },
        2: { volume: 0.5, ...heartbeat(140) },
      },
      variance: 0.02,
      directionality: 'none',
      cycleMode: 'sets',
    },

    // ── music: stems that build with intensity ─────────────────────────────
    mus: stems('\\d+\\. Ch03 Outer Decon Room 0{n}\\.mp3'),
    mus_creepy: stems('\\d+\\. Creepy \\d+[ab]?[ -]0{n}\\.mp3'), // 6 pieces
    mus_tension: stems('\\d+\\. Tension 0\\d-0{n}\\.mp3'), // 6 pieces
    mus_ch03: stems('\\d+\\. Ch03 (?!Outer|Decon Build|Med String Build).+ 0{n}\\.mp3'), // 7 pieces (the short Build cues don't loop)
    mus_chase: stems('\\d+\\. Chase 0\\d(-|a )0{n}\\.mp3'), // 5 pieces, for highs
    // Single drone tracks: moody, then tense, then horror.
    mus_drone: bed(
      'mus',
      ['music'],
      {
        moody: '\\d+\\. (Drone Ominous Moody 0[12]|Neutral)\\.mp3',
        tense: '\\d+\\. (Drone Ominous Tense|Drone Mallice)\\.mp3',
        horror: '\\d+\\. (Hive Mind|Horrific)\\.mp3',
      },
      [[0, 'moody', 0.15], [0.9, 'tense', 0.25], [1.7, 'horror', 0.35]],
      { crossfade: 4, pickWeight: 2 },
    ),

    // ── room: beds and room tones ──────────────────────────────────────────
    bg: {
      isConstant: true,
      category: 'amb',
      tags: ['room'],
      volume: 1,
      normalize: -26, // LUFS: each tone evened out to this, then the layer volume
      sets: [
        'amb_generic_room_tone_\\d{2}.exa.ogg',
        'amb_mainframe_(inactive|server_room_01|vent).exa.ogg',
        'amb_sml_(room_misc_01|tech_lab_01|vent_01|elevator_01).exa.ogg',
        'amb_med_(room_misc_01|ts_entry_hallway|undrgrnd_hallway_01|hallway_misc_01).exa.ogg',
        'amb_(spacey_roomtone_01|lrg_vacant_room_01|conduit_room_01|crypt_storage_fridge_hum_01).exa.ogg',
        'amb_empty_(courtyard|mall|space_lrg|trans_hub|warehouse).exa.ogg',
      ],
      crossfade: 3,
      epochCrossfade: 4, // blend into the next 5-min tone
      holdFile: true, // one tone per 5 min, looped
      intensity: {
        0: { volume: 1, frequency: 0 },
      },
      variance: 0,
      bufferBetweenSounds: true,
    },
    room: {
      category: 'amb',
      tags: ['room'],
      volume: 1,
      normalize: -30,
      holdFile: true,
      sets: {
        norm: 'amb_(lrg_(atrium_01|church_atrium_01|warehouse_01|mall_01|train_station_01|hydrogen_room_01)|empty_school|planet_walk|living_quarters_birds_01).exa.ogg',
      },
      intensity: {
        0: { volume: 1, frequency: 0 },
        2: { volume: 1, frequency: 0 },
      },
      variance: 0,
      directionality: 'none',
      bufferBetweenSounds: true,
      crossfade: 3, // back-to-back room tones blend into each other
    },
    // The comm array decays as intensity rises.
    comm: bed(
      'amb',
      ['room'],
      {
        very_healthy: 'amb_comm_array_very_healthy.exa.ogg',
        healthy: 'amb_comm_array_healthy.exa.ogg',
        mending: 'amb_comm_array_mending.exa.ogg',
        broken: 'amb_comm_array_broken.exa.ogg',
      },
      [[0, 'very_healthy', 0.18], [0.5, 'healthy', 0.18], [1, 'mending', 0.2], [1.5, 'broken', 0.22]],
    ),
    // Fans and drones, then heavy machinery.
    hum: bed(
      'amb',
      ['room'],
      {
        low: 'amb_(fan_drone_01|refrigeration_drone_01|mainframe_server_room_01|hall_drone_01).exa.ogg',
        high: 'amb_(industrial_0[12]|heavy_machinery_01|air_filtration_loud|lrg_thruster_room_01).exa.ogg',
      },
      [[0, 'low', 0.18], [0.6, 'low', 0.18], [1.6, 'high', 0.15]],
    ),
    // A dead ship, then one with something in it.
    derelict: bed(
      'amb',
      ['room'],
      {
        creepy: 'amb_(massd1_)?dead_ship_creepy_0[1-3].exa.ogg',
        infested: 'amb_(massd1_dead_ship_necros_01|creepy_empty_space_01|horror_hallway_01).exa.ogg',
      },
      [[0, 'creepy', 0.2], [0.7, 'creepy', 0.2], [1.5, 'infested', 0.22]],
    ),
    // The corruption gets closer.
    corruption: bed(
      'amb',
      ['room'],
      {
        distant: 'amb_distant_corruption_quad.exa.ogg',
        near: 'amb_(corruption_01|lrg_corruption_room_01).exa.ogg',
        inside: 'amb_hivemind_(interior|throat)_quad.exa.ogg',
      },
      [[0, 'distant', 0.2], [0.9, 'near', 0.18], [1.7, 'inside', 0.3]],
    ),
    // Blizzard (Dead Space 3): a breeze to a storm.
    wind: bed(
      'amb',
      ['room'],
      {
        light: 'amb_blizzard_(small_01|interior_small_01|tent_int_01|cave_int_0[1-3]).exa.ogg',
        medium: 'amb_blizzard_medium_0[1-8].exa.ogg',
        storm: 'amb_blizzard_(large_0[1-6]|canyon_01|combat_01).exa.ogg',
      },
      [[0, 'light', 0.2], [0.8, 'medium', 0.2], [1.6, 'storm', 0.2]],
    ),

    // ── more places: beds that move from calm to tense ─────────────────────
    // (normalized to -30 LUFS, so files recorded at different levels match)
    ship: bed(
      'amb',
      ['room'],
      {
        quiet: 'amb_massd1_general_med_0[1-3].exa.ogg',
        busy: 'amb_massd1_general_lrg_0[1-3].exa.ogg',
      },
      [[0, 'quiet', 1], [0.6, 'quiet', 1], [1.6, 'busy', 1]],
      { normalize: -28 },
    ),
    science: bed(
      'amb',
      ['room'],
      {
        lab: 'amb_science_general_med_0[1-3].exa.ogg',
        biolab: 'amb_(science_general_lrg_01|biolab_quad|biolab_hall_quad).exa.ogg',
      },
      [[0, 'lab', 1], [0.6, 'lab', 1], [1.6, 'biolab', 1]],
      { normalize: -28 },
    ),
    unitology: bed(
      'amb',
      ['room'],
      {
        chapel: 'amb_unitology_(sml|med)_01.exa.ogg',
        church: 'amb_(unitology_lrg_01|unitology_gen_01|uni_church_01|unitology).exa.ogg',
      },
      [[0, 'chapel', 1], [0.6, 'chapel', 1], [1.6, 'church', 1]],
      { normalize: -28 },
    ),
    city: bed(
      'amb',
      ['room'],
      {
        indoors: 'amb_city_(apartment|lobby|office_space|store|courtyard|office_trans).exa.ogg',
        streets: 'amb_city_(alleyway_0[12]|ravine|ravine_workshop|lower_hall|office_pit|bladerunner).exa.ogg',
      },
      [[0, 'indoors', 1], [0.6, 'indoors', 1], [1.6, 'streets', 1]],
      { normalize: -28 },
    ),
    eudora: bed(
      'amb',
      ['room'],
      {
        aboard: 'amb_eudora_(common_room|bridge|hallway_commons|lower_hall|gangplank).exa.ogg',
        attacked: 'amb_eudora_attacked_01.exa.ogg',
      },
      [[0, 'aboard', 1], [1, 'aboard', 1], [1.8, 'attacked', 1]],
      { normalize: -28 },
    ),
    medical: bed(
      'amb',
      ['room'],
      {
        wards: 'amb_med_(bathroom_01|hallway_church_trans_01).exa.ogg',
        plant: 'amb_med_(hydrogen_hallway_0[12]|industrial_hallway_01|infrastructure|infrastructure_2|lab_vats_01).exa.ogg',
        failing: 'amb_med_hallway_shaking_01.exa.ogg',
      },
      [[0, 'wards', 1], [0.9, 'plant', 1], [1.7, 'failing', 1]],
      { normalize: -28 },
    ),
    alien: bed(
      'amb',
      ['room'],
      {
        city: 'amb_alien_city_[abc]_0[12].exa.ogg',
        machine: 'amb_alien_machine_climb_0[12].exa.ogg',
      },
      [[0, 'city', 1], [0.8, 'city', 1], [1.6, 'machine', 1]],
      { normalize: -28 },
    ),
    space: bed(
      'amb',
      ['room'],
      {
        drift: 'amb_(ch_10_space_distant|spaceship_hall_01|pod_halo_01|pod_01|pod_hallway_01|gravity_room_massive_01).exa.ogg',
        strain: 'amb_(grav_tether_shake_quad|ch10_earthquake_01).exa.ogg',
      },
      [[0, 'drift', 1], [0.8, 'drift', 1], [1.6, 'strain', 1]],
      { normalize: -28 },
    ),

    // ── more one-shots ─────────────────────────────────────────────────────
    // Computers nearby: beeps, typing, a sickbay console. One spot.
    machine: {
      category: 'sfx',
      tags: ['machine'],
      volume: 1,
      normalize: -30,
      sets: '(mainframe_beeps_emx_merged|prop_npc_computer_typing|amb_computer_sickbay)_\\d{2}(.exa)?.ogg',
      // (the shortest beeps are too short to measure, so they keep their own level)
      intensity: {
        0: { volume: 0.25, frequency: 1 / 10 },
        2: { volume: 0.4, frequency: 1 / 4 },
      },
      variance: 4,
      directionality: 'shared',
    },
    // A fire somewhere: a crackling bed that grows.
    fire: bed(
      'sfx',
      ['fire'],
      { fire: 'massd1_fire_loops_\\d{2}(.exa)?.ogg' },
      [[0, 'fire', 0.5], [2, 'fire', 1]],
      { normalize: -24, directionality: 'shared' },
    ),
    // Flies over something dead: one spot, more of them as it gets worse.
    flies: {
      category: 'sfx',
      tags: ['creature'],
      volume: 1,
      normalize: -30,
      sets: 'flies_buzzing_\\d{2}(.exa)?.ogg',
      bufferBetweenSounds: true,
      holdFile: false,
      intensity: {
        0: { volume: 0.6, frequency: 1 / 6 },
        2: { volume: 1, frequency: 1 / 1 },
      },
      variance: 3,
      directionality: 'shared',
    },
    // Patients on the psych ward.
    psych: {
      category: 'sfx',
      tags: ['vocal'],
      volume: 1,
      normalize: -28,
      sets: 'npcs_psych_(ward|hall_patients)_\\d{2}(.exa)?.ogg',
      intensity: {
        0: { volume: 0.6, frequency: 1 / 14 },
        2: { volume: 1, frequency: 1 / 5 },
      },
      variance: 4,
      directionality: 'unique',
    },
    // A baby crying somewhere it shouldn't be.
    baby: {
      category: 'npc',
      tags: ['vocal'],
      volume: 1,
      normalize: -30,
      sets: 'amb_baby_cry_0[0-8].ogg',
      intensity: {
        0: { volume: 0.6, frequency: 1 / 20 },
        2: { volume: 1, frequency: 1 / 8 },
      },
      variance: 5,
      directionality: 'shared',
    },

    // ── whispers ───────────────────────────────────────────────────────────
    // A whispering bed: a faint hum of whispers to full dementia.
    dementia: bed(
      'amb',
      ['whisper', 'room'],
      {
        faint: 'amb_decon_room_quad_01.exa.ogg',
        voices: '(chapter08_intro_whispers_0[12]|chapter02_tram_dementia).exa.ogg',
        dementia: '(amb_dementia_01|dementia_quad_01|amb_dementialand_v01).exa.ogg',
      },
      [[0, 'faint', 0.35], [0.8, 'voices', 0.25], [1.5, 'dementia', 0.12]],
    ),
    // Single whispers from around the listener.
    whispers: {
      category: 'sfx',
      tags: ['whisper'],
      volume: 1,
      sets: {
        soft: '(amb_whisperphone_lt_\\d{2}.ogg|whisper_ishimura_\\d{2}.exa.ogg)',
        close: '(amb_whisperphone_\\d{2}.ogg|whisper_\\d{2}.exa.ogg)',
      },
      intensity: {
        0: { volume: 0.25, soft_frequency: 1 / 12, close_frequency: 1 / 20, ...tiers(['soft', 'close'], ['soft']) },
        1: { volume: 0.4, soft_frequency: 1 / 7, close_frequency: 1 / 10, ...tiers(['soft', 'close'], ['soft', 'close']) },
        2: { volume: 0.6, soft_frequency: 1 / 4, close_frequency: 1 / 5, ...tiers(['soft', 'close'], ['soft', 'close']) },
      },
      variance: 4,
      directionality: 'unique',
    },

    // ── vocal: may overlap (up to 2) ───────────────────────────────────────
    // A crowd in panic: far away, then close.
    panic: bed(
      'npc',
      ['vocal'],
      {
        far: 'amb_(hub_chaos_far_01|lrg_crwd_panicmuffle_01|med_hallway_panic_lite).exa.ogg',
        near: 'amb_(hub_chaos_near_01|lrg_crwd_panic_01|med_hallway_panic_0[12]|med_hallway_panic_busy).exa.ogg',
      },
      [[0, 'far', 0.3], [0.6, 'far', 0.3], [1.6, 'near', 0.25]],
    ),
    // Distant screams, then closer ones, more often.
    screams: {
      category: 'npc',
      tags: ['vocal'],
      volume: 1,
      sets: {
        far: 'amb_screams_01_lt_0[0-2].ogg',
        near: 'amb_screams_01_0[0-6].ogg',
      },
      intensity: {
        0: { volume: 0.2, far_frequency: 1 / 15, near_frequency: 1 / 20, ...tiers(['far', 'near'], ['far']) },
        1: { volume: 0.35, far_frequency: 1 / 9, near_frequency: 1 / 12, ...tiers(['far', 'near'], ['far', 'near']) },
        2: { volume: 0.55, far_frequency: 1 / 6, near_frequency: 1 / 5, ...tiers(['far', 'near'], ['far', 'near']) },
      },
      variance: 5,
      directionality: 'unique',
    },
    // Moans and the morgue's voices.
    moans: {
      category: 'npc',
      tags: ['vocal'],
      volume: 1,
      sets: '(char_ai_human_moan_short_0\\d|amb_morgue_voices_lt_0[0-6]).ogg',
      intensity: {
        0: { volume: 0.2, frequency: 1 / 12 },
        1: { volume: 0.32, frequency: 1 / 7 },
        2: { volume: 0.5, frequency: 1 / 3.5 },
      },
      variance: 3,
      directionality: 'unique',
    },
    crazy: {
      category: 'npc',
      tags: ['vocal'],
      volume: 1,
      sets: 'observation_z01_\\d{2}.ogg',
      intensity: { 0: { volume: 0.25, frequency: 1 } },
      bufferBetweenSounds: true,
      variance: 0,
      directionality: 'shared',
    },

    // ── speech: never overlaps (max 1) ─────────────────────────────────────
    annc: {
      category: 'sfx',
      tags: ['speech'],
      volume: 1,
      sets: 'audio_pa_02_04.exa.ogg',
      intensity: {
        0: { volume: 0.15, frequency: 1 / 45 },
        2: { volume: 0.15, frequency: 1 / 45 },
      },
      variance: 0,
      directionality: 'shared',
    },
    guide_annc: {
      category: 'npc',
      tags: ['speech'],
      volume: 1,
      sets: 'audio_pa_03_\\d{2}.exa.ogg',
      intensity: {
        0: { volume: 0.25, frequency: 1 / 2 },
      },
      variance: 0,
      cycleMode: 'files',
      bufferBetweenSounds: true,
    },
    // The ship's computer voice, now and then.
    computer: {
      category: 'sfx',
      tags: ['speech'],
      volume: 1,
      sets: '(computerladybanks|living_int_computerlady)_\\d{2}.ogg',
      intensity: {
        0: { volume: 0.2, frequency: 1 / 12 },
        1: { volume: 0.32, frequency: 1 / 6 },
        2: { volume: 0.5, frequency: 1 / 2.5 },
      },
      bufferBetweenSounds: true,
      variance: 3,
      directionality: 'shared',
    },

    // ── necromorphs ────────────────────────────────────────────────────────
    // Skittering, then snarls and growls, then howls and roars.
    necro: {
      category: 'nec',
      tags: ['necro'],
      volume: 1,
      sets: {
        skitter: '(tube_beetle_move_\\d{2}.ogg|swarm_skitter_01.exa.ogg|swarm_\\d{2}.ogg)',
        snarl: '(vx_snarl_0\\d.ogg|cfs_(divider|slasher)_snarl_0\\d.exa.ogg|cfs_sup_slasher_growl_0\\d.exa.ogg)',
        roar: '(divider_awareness_howl_0\\d|pack_howl_quad_0\\d|hunter_quad_roar_0\\d|distant_pos_brute_roar_01|cfs_brute_roar_ext_01|cfs_sup_slasher_roar_0\\d).exa.ogg',
      },
      intensity: {
        0: { volume: 0.2, skitter_frequency: 1 / 8, snarl_frequency: 1 / 15, roar_frequency: 1 / 30, ...tiers(['skitter', 'snarl', 'roar'], ['skitter']) },
        0.8: { volume: 0.32, skitter_frequency: 1 / 5, snarl_frequency: 1 / 9, roar_frequency: 1 / 20, ...tiers(['skitter', 'snarl', 'roar'], ['skitter', 'snarl']) },
        1.4: { volume: 0.45, skitter_frequency: 1 / 4, snarl_frequency: 1 / 6, roar_frequency: 1 / 12, ...tiers(['skitter', 'snarl', 'roar'], ['skitter', 'snarl', 'roar']) },
        2: { volume: 0.45, skitter_frequency: 1 / 3, snarl_frequency: 1 / 4, roar_frequency: 1 / 8, ...tiers(['skitter', 'snarl', 'roar'], ['snarl', 'roar']) },
      },
      variance: 3,
      directionality: 'unique',
    },
    // Something moving in the vents: far off, then close. One vent.
    vents: {
      category: 'met',
      tags: ['metal'],
      volume: 1,
      sets: {
        far: 'amb_oneshot_scuffles_airvent_far_lt_0[0-5].ogg',
        near: 'amb_quadshot_airvent_scuffles_\\d{2}.exa.ogg',
      },
      intensity: {
        0: { volume: 0.25, far_frequency: 1 / 12, near_frequency: 1 / 20, ...tiers(['far', 'near'], ['far']) },
        1: { volume: 0.35, far_frequency: 1 / 8, near_frequency: 1 / 10, ...tiers(['far', 'near'], ['far', 'near']) },
        2: { volume: 0.5, far_frequency: 1 / 10, near_frequency: 1 / 4, ...tiers(['far', 'near'], ['near']) },
      },
      variance: 3,
      directionality: 'shared',
    },

    // ── metal, electric, alarms, eerie ─────────────────────────────────────
    drip: {
      category: 'drp',
      tags: ['water'],
      volume: 1,
      sets: {
        solo: 'water_drips_((0[4-9])|([1-9][0-9])).ogg',
        norm: 'water_drips_0[0-3].ogg',
      },
      intensity: {
        0: { volume: 0.1, solo_frequency: 1 / 10, norm_frequency: 1 / 10 },
        0.5: { volume: 0.5, solo_frequency: 1 / 4, norm_frequency: 1 / 10 },
        1: { volume: 1, solo_frequency: 1 / 2, norm_frequency: 1 / 10 },
        2: { volume: 2, solo_frequency: 1 / 2, norm_frequency: 1 / 2 },
      },
      variance: 0.25,
      // One leak: every drip of an activation comes from the same spot.
      directionality: 'shared',
      pitchSpeedRange: [0.9, 1.1],
    },
    clang: {
      category: 'met',
      tags: ['metal'],
      volume: 1,
      sets: [
        'amb_air_release_\\d{2}.ogg',
        'amb_glass_stress_\\d{2}.ogg',
        'amb_ship_damage_\\d{2}.ogg',
        'amb_quadshot_airvent_scuffles_\\d{2}.exa.ogg',
        'amb_quadshot_pipe_stress_(lite|med|lrg)_[a-z]_\\d{2}\\.exa\\.ogg',
        'aud_church_hallways_01_\\d{2}.ogg',
        'aud_indoc_center_01_\\d{2}.ogg',
        'aud_observation_center_01_\\d{2}.ogg',
        'aud_pastor_vent_01_\\d{2}.ogg',
        'bing_stairwell_\\d{2}.exa.ogg',
        'creepy_tram_metal_lt_\\d{2}.ogg',
        'crypt_coldsuit_room_\\d{2}.ogg',
        'prop_pipe_plates_thunk_01_\\d{2}.ogg',
        'safe_room_\\d{2}.ogg',
        'sonar_room_z01_\\d{2}.ogg',
        'ssfx_bing_stairwell_\\d{2}.exa.ogg',
        'ssfx_ship_creak_\\d{2}.exa.ogg',
        'zerog_z01_\\d{2}.ogg',
      ],
      intensity: {
        0: { volume: 0.25, frequency: 1 / 20 },
        1.5: { volume: 0.5, frequency: 1 / 10 },
        2: { volume: 0.7, frequency: 1 / 5 },
      },
      variance: 0.5,
      directionality: 'unique',
      pitchSpeedRange: [0.9, 1.1],
    },
    // The hull groaning under strain.
    groans: {
      category: 'sfx',
      tags: ['metal'],
      volume: 1,
      sets: 'ambi_tortured_metal(_02)?_\\d{2}.ogg',
      intensity: {
        0: { volume: 0.2, frequency: 1 / 15 },
        1: { volume: 0.32, frequency: 1 / 8 },
        2: { volume: 0.5, frequency: 1 / 4 },
      },
      variance: 4,
      directionality: 'unique',
    },
    // Sparking wiring, in one place.
    zap: {
      category: 'zap',
      tags: ['electric'],
      volume: 1,
      sets: '.*\\.ogg',
      intensity: {
        0: { volume: 0.2, frequency: 1 / 10 },
        1: { volume: 0.32, frequency: 1 / 4 },
        2: { volume: 0.5, frequency: 1 / 1.5 },
      },
      variance: 2,
      directionality: 'shared',
    },
    // A soft ship alarm, then klaxons and sirens.
    alarm: bed(
      'sfx',
      ['alarm'],
      {
        soft: '(prologue_ship_alarm_02_lp_\\d{2}|poison_alarm_lp_01_\\d{2}).ogg',
        loud: '(quarantine_siren_lp_0[12]_\\d{2}|magpie_alarm_(large|medium)_(left|right)_lp_01_\\d{2}|rosetta_(hall_)?gas_alarm_\\d{2}).ogg',
      },
      [[0, 'soft', 0.12], [0.8, 'soft', 0.12], [1.6, 'loud', 0.15]],
      { directionality: 'shared', crossfade: 1 },
    ),
    // Waterphone, airy tones and ghostly swells: unsettling, not musical.
    eerie: {
      category: 'sfx',
      tags: ['eerie'],
      volume: 1,
      sets: '(amb_waterphone_\\d{2}|amb_church_waterphone_01_\\d{2}|amb_oneshot_tones_airy_lt_\\d{2}|amb_psych_cym_02_\\d{2}|amb_ghost_01_\\d{2}).ogg',
      intensity: {
        0: { volume: 0.2, frequency: 1 / 18 },
        1: { volume: 0.3, frequency: 1 / 10 },
        2: { volume: 0.45, frequency: 1 / 6 },
      },
      variance: 5,
      directionality: 'unique',
    },
  },
}
