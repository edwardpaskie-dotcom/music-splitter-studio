// FFT wrapper around kissfft-js (the same library the Dec 3 spike used).
// kissfft-js ships no types; this is the whole surface we use.
//
// FFTR semantics (verified Dec 3 in node): forward(real[N]) returns a
// Float32Array view of length N+2 holding interleaved [re,im] pairs for
// bins 0..N/2; inverse(complex[N+2]) returns real[N] scaled by N (so the
// caller divides by N). Both return views into the module's shared heap,
// so callers MUST copy the data before the next FFT call.
import { FFTR } from 'kissfft-js';

export interface RealFft {
  readonly size: number;
  /** Real -> interleaved complex, length size+2. Copy the result. */
  forward(real: Float32Array): Float32Array;
  /** Interleaved complex (length size+2) -> real, length size, scaled by size. Copy the result. */
  inverse(complex: Float32Array): Float32Array;
  dispose(): void;
}

export function createFft(size: number): RealFft {
  const fftr = new FFTR(size);
  return {
    size,
    forward(real: Float32Array): Float32Array {
      // Copy: the returned view is overwritten by the next call.
      return new Float32Array(fftr.forward(real));
    },
    inverse(complex: Float32Array): Float32Array {
      return new Float32Array(fftr.inverse(complex));
    },
    dispose(): void {
      fftr.dispose();
    },
  };
}
