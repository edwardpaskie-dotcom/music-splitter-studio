# Deploying Music Splitter Studio (static hosting)

Target: **Cloudflare Pages** (free). Fallbacks: Netlify, Vercel.
Do NOT use GitHub Pages — it cannot set the COOP/COEP headers that
multithreaded WASM needs for `SharedArrayBuffer`.

## What this deploy is

A **frontend-only static site**. The build output is `frontend/dist/`
(`index.html` + hashed JS/CSS + the 9 starter-kit samples). There is no
server component on Pages:

- Works fully client-side: Beat Maker, library, timeline editor,
  **Split with Music AI (visitor's own key)** — all browser-direct.
- Does NOT work on the static site: server split and Mimic. The frontend
  calls same-origin `/api/...` (`BASE = ''` in `frontend/src/api.ts`)
  and there is no backend behind Pages, so those calls 404. Pointing
  them at a hosted backend needs a `VITE_API_BASE`-style change first
  (not done here — out of scope for this track).
- No secrets or keys anywhere in the repo or the build. The Music AI key
  is entered by each visitor in their own browser only.

## Verified on merged master (Dec 3, 2026 — all three tracks merged)

- `cd frontend && npm run build` — clean (only the pre-existing
  chunk-size warning: main JS 698 kB / 197 kB gzip; the browser-split
  worker chunk is 466 kB and the ORT jsep WASM asset is 21.9 MB, both
  under Cloudflare Pages' 25 MiB per-file limit).
- `npm test` — 63/63 pass (12 Mimic + 13 Music AI + 21 Stage 4 + 17
  browser-split).
- Headers served and checked with curl against `npm run preview`
  (which now sends the same headers as production — see
  `frontend/vite.config.ts`):
  - `GET /` → 200, `Cross-Origin-Opener-Policy: same-origin`,
    `Cross-Origin-Embedder-Policy: require-corp`,
    `Cross-Origin-Resource-Policy: same-origin`.
  - `GET /ort/ort-wasm-simd-threaded.wasm` → 200, same headers,
    `Content-Type: application/wasm`.
  - `GET /assets/index-*.js` → 200.
- Headless Chrome against the preview server: `crossOriginIsolated:
  true`, `SharedArrayBuffer` available, app mounts, **zero console
  errors** (10/10 smoke checks, `/tmp/mss-merge-smoke.mjs`). (Local
  check only — re-check on the live URL after deploy.)
- No model files in `frontend/public`, and no model files in the built
  output. The built JS does reference the Hugging Face model URL by
  design: the browser split fetches `Kim_Vocal_2.onnx` (66 MB) at
  runtime from `huggingface.co` (CORS-enabled), because the file is
  over Pages' 25 MiB limit — see README "Split in browser".

## Files this track added

| File | Purpose |
| --- | --- |
| `frontend/public/_headers` | COOP/COEP/CORP + caching. Copied to `dist/_headers` by Vite. Read by Cloudflare Pages **and** Netlify. |
| `wrangler.toml` | Pages project name + build output dir (`./frontend/dist`). No `[build]` table — Pages rejects it. |
| `vercel.json` | Same headers for the Vercel fallback. |
| `frontend/vite.config.ts` | `preview` now sends the same isolation headers, so local preview matches production. No app code changed. |

Why no CSP and no mic/camera block in `_headers`: a wrong CSP would
break the Music AI calls (`api.music.ai`, `cdn.music.ai`) and WASM
compilation, and the app records takes with `getUserMedia`, so the mic
must stay available.

## Deploy — option A: Git-connected (recommended)

Needs: the user's Cloudflare account login. No credentials exist here,
so this is the remaining step for Eddie.

1. Push this branch and merge it (or point the project at it).
2. Open https://dash.cloudflare.com → **Workers & Pages** →
   **Create** → **Pages** → **Connect to Git**.
3. Pick the GitHub repo `edwardpaskie-dotcom/music-splitter-studio`
   and the branch to deploy (production branch).
4. Build settings:
   - **Framework preset:** Vite (or leave unset and fill in manually)
   - **Root directory:** `frontend`
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
   - Node version: 20+ (the repo already builds on Node 24).
   - Note: `wrangler.toml` at the repo root is for the CLI path
     (option B). The dashboard values above point at the same output
     (`dist` under `frontend/` = `./frontend/dist` from the repo root),
     so if the dashboard flags the config file, these settings still
     agree with it.
5. **Save and Deploy.** First deploy takes a couple of minutes.

Expected live URL: **`https://music-splitter-studio.pages.dev`**
(the project name from `wrangler.toml`; Cloudflare may append a
suffix if the name is taken). Every other branch gets a preview URL
like `https://<branch>.music-splitter-studio.pages.dev`.

## Deploy — option B: Wrangler CLI (direct upload, no Git link)

Needs: the user's Cloudflare login (`npx wrangler login` opens a
browser sign-in — do not paste any token here).

```bash
cd frontend && npm run build
npx wrangler pages deploy dist --project-name=music-splitter-studio
```

Wrangler reads `wrangler.toml` for the project name and output dir.
Re-run the two commands after every change you want live.

## Fallbacks (if Cloudflare is a problem)

- **Netlify:** the same `frontend/public/_headers` file is honoured.
  Dashboard → Add new site → Import from Git, build command
  `npm run build`, publish directory `frontend/dist` — or drag the
  `dist/` folder onto https://app.netlify.com/drop (max 1,000 files
  per drop; this site has ~15).
- **Vercel:** `vercel.json` at the repo root carries the same headers.
  `vercel --prod` from the repo root, or import the repo in the
  dashboard with root directory `frontend`.

## The 66 MB model cannot live on Cloudflare Pages

Verified against Cloudflare's own Pages limits docs
(https://developers.cloudflare.com/pages/platform/limits/, checked
Dec 3, 2026): **the maximum file size for a single Pages asset is
25 MiB, on every plan including paid.** A deploy containing a larger
file is refused as a whole.

| Model | Size | Fits on Pages? |
| --- | --- | --- |
| `Kim_Vocal_2.onnx` (in-browser vocals) | 66 MB | **No** — 2.6× the limit |
| MelBand RoFormer fp16 (vocals upgrade) | 861 MB | No |
| musetric student (vocals upgrade) | 213 MB | No |
| Demucs `htdemucs_6s` weights | ~55 MB | No |

So the in-browser split's models **must be fetched from elsewhere**,
not bundled into `frontend/dist/`. Good options (all free):

- **Cloudflare R2** (same account, free tier 10 GB): public bucket,
  enable CORS on the bucket, fetch the model from
  `https://<bucket>.r2.dev/...` or a custom subdomain. Natural fit
  next to a Pages site.
- **Hugging Face Hub CDN**: host the ONNX file in a public Hub repo
  and fetch from `https://huggingface.co/<user>/<repo>/resolve/main/...`
  (sends `Access-Control-Allow-Origin: *`).
- **GitHub Releases**: attach the model to a release and fetch the
  release asset URL.

CORS matters: under `Cross-Origin-Embedder-Policy: require-corp`,
every cross-origin fetch (model file, `api.music.ai`,
`cdn.music.ai`) must arrive with CORS headers
(`Access-Control-Allow-Origin`), or the browser blocks it. If some
cross-origin asset turns out not to send CORS, the escape hatch is
`Cross-Origin-Embedder-Policy: credentialless` instead of
`require-corp` (works in Chrome/Firefox; Safari support is limited
as of 2026) — change it in `frontend/public/_headers` and redeploy.

Mismatch check (Dec 3, 2026): the in-browser track
(`track1-browser-split`) has **not committed a model-hosting choice
yet** — its branch is still at the same base commit and contains no
ONNX/model URL. The earlier spike report only says "66 MB model,
cached after first visit" with no host named. So there is no
conflict to resolve; whoever wires up the model fetch should use R2
or Hugging Face, not Pages.

## After deploy — smoke check on the live URL

```bash
curl -sI https://music-splitter-studio.pages.dev/ | grep -i cross-origin
# expect: Cross-Origin-Opener-Policy: same-origin
#         Cross-Origin-Embedder-Policy: require-corp
```

Then open the site in Chrome, open DevTools console, and confirm
`crossOriginIsolated === true` and no console errors, and that the
Split tab's Music AI flow reaches the key prompt.
