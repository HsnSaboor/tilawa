/**
 * Coalesces the audio worklet's 128-frame blocks into 120 ms batches before they cross the thread boundary.
 *
 * At 16 kHz the worklet posts every 8 ms; one `postMessage`, resample call, VAD push and session promise per block is
 * pure overhead (the session queue serialises them anyway). 1920 samples is the cadence the app's replay path uses.
 */
export const FLUSH_SAMPLES = 1920; // 120 ms at 16 kHz

export class BlockCoalescer {
  private readonly flushSamples: number;
  private pending = new Float32Array(0);

  constructor(flushSamples = FLUSH_SAMPLES) {
    this.flushSamples = flushSamples;
  }

  /** Samples held back for the next batch. */
  get length(): number {
    return this.pending.length;
  }

  /** Adds a block; returns a batch to push once it reaches the flush size, otherwise null. */
  push(block: Float32Array): Float32Array | null {
    if (!block.length) return null;
    const merged = new Float32Array(this.pending.length + block.length);
    merged.set(this.pending);
    merged.set(block, this.pending.length);
    this.pending = merged;
    if (this.pending.length < this.flushSamples) return null;
    const batch = this.pending;
    this.pending = new Float32Array(0);
    return batch;
  }

  /** The tail still held; call on stop, before ending the session so no audio is lost. */
  flush(): Float32Array | null {
    if (!this.pending.length) return null;
    const tail = this.pending;
    this.pending = new Float32Array(0);
    return tail;
  }
}
