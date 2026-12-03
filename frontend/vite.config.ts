import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const __dirname = dirname(fileURLToPath(import.meta.url))

// COOP/COEP headers: required for crossOriginIsolated, which is what
// unlocks multithreaded WASM (onnxruntime-web) and SharedArrayBuffer.
// Without them the browser split still works, single-threaded — the
// panel detects that and says so. The live host must send the same
// headers (see public/_headers); GitHub Pages cannot. CORP is
// 'same-origin' to match public/_headers exactly, so dev/preview is a
// faithful stand-in for the deploy. (The /ort/ dev middleware below
// sets CORP 'cross-origin' on the WASM files themselves, as tested.)
const coopCoepHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
}

// onnxruntime-web loads its WASM binaries from a directory at runtime
// (ort.env.wasm.wasmPaths = '/ort/'), not from the JS bundle. This
// plugin copies the four files the app needs out of node_modules into
// public/ort/ (gitignored, regenerated) so Vite serves them in dev and
// copies them into dist/ at build time. Nothing is committed.
const ORT_WASM_FILES = [
  'ort-wasm-simd-threaded.wasm',
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
  'ort-wasm-simd-threaded.jsep.mjs',
]

function ortWasmPlugin(): Plugin {
  return {
    name: 'mss-ort-wasm',
    buildStart() {
      const srcDir = join(__dirname, 'node_modules', 'onnxruntime-web', 'dist')
      const dstDir = join(__dirname, 'public', 'ort')
      mkdirSync(dstDir, { recursive: true })
      for (const f of ORT_WASM_FILES) {
        const src = join(srcDir, f)
        const dst = join(dstDir, f)
        if (!existsSync(src)) continue
        if (!existsSync(dst) || statSync(src).size !== statSync(dst).size) {
          copyFileSync(src, dst)
        }
      }
    },
    // Dev-only: onnxruntime-web dynamically imports its glue module as
    // `/ort/ort-wasm-simd-threaded.jsep.mjs?import`. Vite dev refuses to
    // transform files under public/ (HTTP 500: "should not be imported
    // from source code"), which broke every browser split in dev with
    // "no available backend found ... Failed to fetch dynamically
    // imported module". This middleware serves /ort/* straight from
    // disk, before Vite's transform pipeline, query string ignored.
    // Production builds do not need it: dist/ort/ is served statically
    // (preview server / Cloudflare Pages) and static servers ignore the
    // query string.
    configureServer(server) {
      const dstDir = join(__dirname, 'public', 'ort')
      // No mount path: check the full URL ourselves. (With a '/ort/'
      // mount, connect strips the prefix before the handler runs, which
      // made the path handling wrong on the first attempt.)
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? ''
        if (!url.startsWith('/ort/')) return next()
        const rawPath = url.split('?')[0].replace(/^\/ort\//, '')
        if (!rawPath || rawPath.includes('..') || rawPath.includes('/')) return next()
        const file = join(dstDir, rawPath)
        if (!existsSync(file)) return next()
        const type = rawPath.endsWith('.wasm')
          ? 'application/wasm'
          : rawPath.endsWith('.mjs') || rawPath.endsWith('.js')
            ? 'text/javascript'
            : 'application/octet-stream'
        res.setHeader('Content-Type', type)
        // All three isolation headers, mirroring the probe server:
        // COEP on the RESPONSE is what unblocks the Emscripten
        // pthread module workers. Without it Chrome blocks their load
        // with net::ERR_BLOCKED_BY_RESPONSE (the dynamic import of the
        // same URL works — only the worker destination needs COEP on
        // the response, because the worker must itself be
        // cross-origin isolated to use SharedArrayBuffer).
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
        res.end(readFileSync(file))
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), ortWasmPlugin()],
  server: {
    port: 5173,
    headers: coopCoepHeaders,
    proxy: {
      '/api': 'http://127.0.0.1:8000',
    },
  },
  preview: {
    port: 4173,
    // Same isolation headers the static host sends (see public/_headers),
    // so `npm run preview` is a faithful local stand-in for the deploy.
    headers: coopCoepHeaders,
  },
})
