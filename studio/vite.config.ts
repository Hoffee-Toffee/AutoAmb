// The Studio web app (React + Mantine). Dev: `npm run studio:dev` (Vite on 5173,
// API proxied to the Studio server on 5177). Build: `npm run studio:build`
// writes studio/dist, which the Studio server serves at /.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const server = `http://127.0.0.1:${process.env.AUTOAMB_STUDIO_PORT ?? 5177}`

export default defineConfig({
  root: here,
  plugins: [react()],
  resolve: {
    // The engine's browser-safe modules (compile, intensity, director), shared
    // with the server so the UI computes exactly what plays.
    alias: { '@engine': path.join(here, '..', 'src') },
  },
  server: {
    port: 5173,
    proxy: { '/api': server, '/audio': server, '/renders': server, '/stream-files': server, '/stream-loop': server, '/stream-assets': server, '/stream-brand': server },
  },
  build: { outDir: path.join(here, 'dist'), emptyOutDir: true },
})
