// Minimal typings for kissfft-js (no bundled types).
declare module 'kissfft-js' {
  export class FFTR {
    constructor(size: number);
    size: number;
    forward(real: Float32Array): Float32Array;
    inverse(complex: Float32Array): Float32Array;
    dispose(): void;
  }
  export class FFT {
    constructor(size: number);
    size: number;
    forward(real: Float32Array, imag: Float32Array): [Float32Array, Float32Array];
    inverse(real: Float32Array, imag: Float32Array): [Float32Array, Float32Array];
    dispose(): void;
  }
}
