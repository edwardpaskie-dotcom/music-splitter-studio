// Capability detection for in-browser splitting (pure + testable).
//
// The Dec 3 spike measured the MDX run holding ~199 MB JS heap plus the
// 66 MB model on a desktop tab. Phones are far tighter: iOS Safari kills
// tabs around a ~256 MB WASM heap, and the MelBand/BS-RoFormer models
// (213–257 MB) need a real GPU. So instead of crashing the tab, the
// panel detects the weak cases up front and steers the user to the
// server split or the Music AI key path with a plain message.
//
// The detector is a pure function of an environment snapshot so unit
// tests (and the headless capability test, which injects a phone-like
// snapshot) can exercise every branch without a real phone.

export interface CapabilityEnv {
  /** navigator.userAgent. */
  userAgent: string;
  /** navigator.hardwareConcurrency (0/undefined when unknown). */
  hardwareConcurrency?: number;
  /** navigator.deviceMemory in GB (undefined when the browser hides it). */
  deviceMemory?: number;
  /** performance.memory.jsHeapSizeLimit in bytes (Chromium only). */
  jsHeapSizeLimit?: number;
  /** 'ontouchstart' in window && small screen is a phone/tablet hint. */
  isCoarsePointer?: boolean;
  /** screen.width in CSS px (0 when unknown). */
  screenWidth?: number;
  /** window.innerWidth in CSS px (0 when unknown). */
  innerWidth?: number;
  /** navigator.gpu present (WebGPU API exists). */
  hasWebGpuApi?: boolean;
  /** self.crossOriginIsolated (needed for multithreaded WASM). */
  crossOriginIsolated?: boolean;
  /** Test-only override: 'phone' | 'lowmem' | 'desktop'. */
  forceProfile?: 'phone' | 'lowmem' | 'desktop';
}

export type CapabilityVerdict = 'ok' | 'slow' | 'blocked';

export interface Capability {
  verdict: CapabilityVerdict;
  /** True when the device is a phone (or phone-like). */
  isPhone: boolean;
  /** True when WebGPU is likely usable (API present AND not a phone). */
  webGpuLikely: boolean;
  /** True when multithreaded WASM can run (cross-origin isolated). */
  threadedWasm: boolean;
  /** Estimated WASM threads the worker should use (1 when not isolated). */
  wasmThreads: number;
  /** Plain-language explanation shown in the panel. */
  message: string;
  /** Short reason code for tests. */
  reason:
    | 'desktop'
    | 'phone'
    | 'low-memory'
    | 'small-heap'
    | 'single-thread';
}

const PHONE_UA = /iphone|ipad|ipod|android.*mobile|mobile.*safari/i;

export function isPhoneLike(env: CapabilityEnv): boolean {
  if (env.forceProfile === 'phone') return true;
  if (env.forceProfile) return false;
  if (PHONE_UA.test(env.userAgent)) return true;
  // Coarse pointer + narrow screen is the other phone signal (e.g. an
  // iPad with a desktop UA, or a small Android tablet).
  if (env.isCoarsePointer && (env.screenWidth ?? 0) > 0 && (env.screenWidth ?? 0) <= 900) {
    return true;
  }
  return false;
}

export function detectCapability(env: CapabilityEnv): Capability {
  const isPhone = isPhoneLike(env);
  const threadedWasm = env.crossOriginIsolated === true;
  const cores = env.hardwareConcurrency ?? 0;
  const wasmThreads = threadedWasm ? Math.max(1, Math.min(4, cores || 1)) : 1;
  const lowMemory =
    env.forceProfile === 'lowmem' ||
    (typeof env.deviceMemory === 'number' && env.deviceMemory <= 2);
  const smallHeap =
    typeof env.jsHeapSizeLimit === 'number' &&
    env.jsHeapSizeLimit > 0 &&
    env.jsHeapSizeLimit < 512 * 1024 * 1024;

  if (isPhone) {
    return {
      verdict: 'blocked',
      isPhone: true,
      webGpuLikely: false,
      threadedWasm,
      wasmThreads,
      reason: 'phone',
      message:
        'In-browser splitting needs a desktop browser: phones run out of memory on the 66 MB vocals model and the tab gets killed. Use the server split above, or the Music AI key split below — both work fine from a phone.',
    };
  }
  if (lowMemory || smallHeap) {
    return {
      verdict: 'blocked',
      isPhone: false,
      webGpuLikely: false,
      threadedWasm,
      wasmThreads,
      reason: lowMemory ? 'low-memory' : 'small-heap',
      message:
        'This browser reports very little memory for this tab, and the in-browser vocals model needs roughly 300 MB free. Use the server split above, or the Music AI key split below, instead.',
    };
  }
  if (!threadedWasm) {
    return {
      verdict: 'slow',
      isPhone: false,
      webGpuLikely: env.hasWebGpuApi === true,
      threadedWasm: false,
      wasmThreads: 1,
      reason: 'single-thread',
      message:
        'This page is not cross-origin isolated, so the split runs single-threaded and will be slower. It still works — a 3-minute song takes roughly 30–60 minutes on a laptop. (On the live site the host sends the COOP/COEP headers that unlock multithreading.)',
    };
  }
  return {
    verdict: 'ok',
    isPhone: false,
    webGpuLikely: env.hasWebGpuApi === true,
    threadedWasm: true,
    wasmThreads,
    reason: 'desktop',
    message:
      'This browser can split in-browser. It is slow — a 3-minute song takes roughly 30–60 minutes for vocals on a laptop — but it is free and nothing leaves your device.',
  };
}

/** Collect the live environment snapshot in the main thread. */
export function collectCapabilityEnv(): CapabilityEnv {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const perf = performance as Performance & {
    memory?: { jsHeapSizeLimit?: number };
  };
  let forced: CapabilityEnv['forceProfile'];
  try {
    const raw = localStorage.getItem('mss-browser-split-capability-override');
    if (raw === 'phone' || raw === 'lowmem' || raw === 'desktop') forced = raw;
  } catch {
    forced = undefined;
  }
  return {
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemory: nav.deviceMemory,
    jsHeapSizeLimit: perf.memory?.jsHeapSizeLimit,
    isCoarsePointer:
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches,
    screenWidth: typeof screen !== 'undefined' ? screen.width : 0,
    innerWidth: typeof window !== 'undefined' ? window.innerWidth : 0,
    hasWebGpuApi: typeof (navigator as Navigator & { gpu?: unknown }).gpu !== 'undefined',
    crossOriginIsolated: self.crossOriginIsolated,
    forceProfile: forced,
  };
}
