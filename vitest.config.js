import { configDefaults, defineConfig } from 'vitest/config'
import path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  // The Studio's alias for the engine's browser-safe modules (studio/vite.config.ts).
  resolve: { alias: { '@engine': path.join(here, 'src') } },
  test: {
    // Render tests run real FFmpeg in parallel; on a 4-thread machine the
    // 5 s default timed out tests that pass in 2-3 s alone.
    testTimeout: 60_000,
    // Setup hooks too (they make tones and probe them): at the 10 s default
    // a slow hook silently skipped a file's tests.
    hookTimeout: 60_000,
    // Agent worktrees (.claude/worktrees) hold copies of the tests.
    exclude: [...configDefaults.exclude, '.claude/**'],
  },
})
