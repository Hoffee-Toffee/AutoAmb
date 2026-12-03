import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Render tests run real FFmpeg in parallel; on a 4-thread machine the
    // 5 s default timed out tests that pass in 2-3 s alone.
    testTimeout: 60_000,
    // Setup hooks too (they make tones and probe them): at the 10 s default
    // a slow hook silently skipped a file's tests.
    hookTimeout: 60_000,
  },
})
