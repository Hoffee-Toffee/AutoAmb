/**
 * How the phone host (MLAP's nodejs-project/main.js) starts a stream. It lives
 * in the engine, so it ships in each pack: start-up tuning needs a new pack,
 * not a new app build. The host uses these when the pack has them, and its own
 * older constants otherwise.
 *
 * Start-up = render the first chunks + the player's own start-up buffer. The
 * stream starts at a whole second (not the next 15 s chunk boundary), with
 * short lead-in chunks so the first audio renders in a second or two.
 */
export const DEVICE_STREAM = {
  // Short first chunks (s); then regular chunks on the chunk grid.
  leadIn: [2, 4, 8],
  // Chunks rendered before the encoder starts (here the first 2 + 4 s).
  bufferChunks: 2,
  workers: 2,
  // How early the player needs audio to start on time (s).
  playerLead: 1.5,
  // Expected time to render the start-up buffer (s), with a little margin.
  render: 3,
  // Other runStream options. leadSeconds: hand audio this far ahead of the
  // clock, so the player fills its start-up buffer at once.
  stream: { leadSeconds: 3 },
}

/** The stream's start time (epoch seconds) for a start requested at `now`. */
export function deviceStartTime(now, s = DEVICE_STREAM) {
  return Math.ceil(now + s.render + s.playerLead)
}
