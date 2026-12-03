// Browser split (Track 1) — model sources, sizes and pipeline constants.
//
// Model-serving decision (see README "Split in browser" for the full
// reasoning): the 66 MB Kim_Vocal_2 model is NOT bundled in the static
// build — Cloudflare Pages caps a single asset at 25 MiB (verified Dec 3,
// 2026: developers.cloudflare.com/pages/platform/limits/), so bundling
// would fail the deploy. It is fetched at runtime from Hugging Face,
// whose CDN answers `access-control-allow-origin: *` (verified Dec 3
// with curl: final response carries ACAO `*` and Content-Length
// 66,759,214), then cached in the Cache API after the first download.
// The SHA-256 below is from the mirror's SHA256SUMS file and is checked
// after download; a mismatch aborts the split instead of running a
// wrong model.
//
// The mirror is aaatmy/uvr-mdx-net-onnx: a community mirror of UVR's
// public release, byte-for-byte copies of the released files. Kim_Vocal_2
// itself was trained by Kimberley Jensen (KimberleyJSN); the author
// stated (2026-10-02) it may be used "in any way you like, including
// for commercial use". The MDX-Net architecture code is kuielab's, MIT.

// --- Kim_Vocal_2 (MDX-Net vocals, the proven in-browser path) ---
export const MDX_MODEL_URL =
  'https://huggingface.co/aaatmy/uvr-mdx-net-onnx/resolve/main/Kim_Vocal_2.onnx';
export const MDX_MODEL_SHA256 =
  'ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b';
export const MDX_MODEL_BYTES = 66759214; // 66.8 MB
export const MDX_MODEL_CACHE_KEY = 'mss-models-v1';

/** Local/dev override: set VITE_BROWSERSPLIT_MDX_URL to point the worker
 * at a local copy of the model instead of Hugging Face (used by the
 * headless test, which serves the spike's copy). Empty = default URL. */
export const MDX_MODEL_URL_OVERRIDE =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_BROWSERSPLIT_MDX_URL ?? '';

// --- MelBand RoFormer student (WebGPU quality upgrade) ---
// musetric/mel-band-roformer-duality-student-onnx, Apache-2.0.
// Graph + external weights; both files must sit in the same directory
// for onnxruntime-web to resolve the .data file. SHA-256s are from the
// model card (verified Dec 3, 2026 by downloading and hashing).
export const MELBAND_MODEL_URL =
  'https://huggingface.co/musetric/mel-band-roformer-duality-student-onnx/resolve/main/duality_student_core_t1100.onnx';
export const MELBAND_MODEL_DATA_URL =
  'https://huggingface.co/musetric/mel-band-roformer-duality-student-onnx/resolve/main/duality_student_core_t1100.onnx.data';
export const MELBAND_MODEL_SHA256 =
  '0198c50e408bf040522aa1b12042628e3218c61c958f06fdc9bb1aad9465a594';
export const MELBAND_MODEL_DATA_SHA256 =
  'd7bea7fae93748cbc210208b8b9728dc274e1cc9e0bdad852ad08294ee1c335b';
export const MELBAND_MODEL_BYTES = 5539495;
export const MELBAND_MODEL_DATA_BYTES = 213244940; // 213 MB

// --- BS-RoFormer 4-stem (drums/bass/other) ---
// silverdaw/bs-roformer-rhythm-onnx, MIT (ZFTurbo checkpoint
// model_bs_roformer_ep_17_sdr_9.6568, MUSDB18-HQ). Single
// self-contained fp16 graph, opset 17.
export const BSROFORMER_MODEL_URL =
  'https://huggingface.co/silverdaw/bs-roformer-rhythm-onnx/resolve/main/bs_roformer_4stem_rhythm_fp16.onnx';
export const BSROFORMER_MODEL_BYTES = 269457840; // ~257 MiB
/** Stem order of the BS-RoFormer outputs (model card). */
export const BSROFORMER_STEM_ORDER = ['drums', 'bass', 'other', 'vocals'] as const;

// --- MDX pipeline constants (identical to the Dec 3 spike) ---
export const MDX_N_FFT = 7680;
export const MDX_HOP = 1024;
export const MDX_DIM_F = 3072;
export const MDX_SEGMENT = 256;
export const MDX_TRIM = MDX_N_FFT >> 1; // 3840
export const MDX_CHUNK = MDX_HOP * (MDX_SEGMENT - 1); // 261120 samples (~5.92 s)
export const MDX_GEN = MDX_CHUNK - 2 * MDX_TRIM; // 253440
export const MDX_OVERLAP = 0.25;
export const MDX_COMPENSATE = 1.009;
export const MDX_STEP = Math.floor((1 - MDX_OVERLAP) * MDX_CHUNK); // 195840

// --- RoFormer host-STFT constants (MelBand student + BS-RoFormer) ---
// Both use torch.stft with n_fft=2048, hop=441, win_length=2048,
// periodic Hann, center=True, normalized=False.
export const ROFORMER_N_FFT = 2048;
export const ROFORMER_HOP = 441;
export const ROFORMER_NBINS = ROFORMER_N_FFT / 2 + 1; // 1025
/** MelBand student window: T=1100 frames ≈ 11.0 s of audio. */
export const MELBAND_FRAMES = 1100;
/** BS-RoFormer window: T=801 frames = 352,800 samples = 8.0 s. */
export const BSROFORMER_FRAMES = 801;
export const BSROFORMER_CHUNK_SAMPLES = 352800;

/** Which engines the UI offers. Flipped only by a passing headless
 * probe (see probes/ + README); MDX is the only proven one. */
export const ENGINE_FLAGS = {
  mdx: true,
  melband: false,
  bsroformer: false,
} as const;

export type BrowserSplitEngine = 'mdx' | 'melband' | 'bsroformer';

/** Stems a browser split can produce. Guitar and piano have NO
 * in-browser source: they stay server/API-only and are NOT folded into
 * "other" (that would mislabel them). The panel says so plainly. */
export const BROWSER_SPLIT_STEMS = ['vocals', 'drums', 'bass', 'other'] as const;
