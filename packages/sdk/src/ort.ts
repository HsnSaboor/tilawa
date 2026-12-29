import type { InferenceBackend, Tensor } from "./model.js";

/** The subset of the API that onnxruntime-node, onnxruntime-web and onnxruntime-react-native share. */
export interface OrtModule {
  Tensor: new (type: "float32" | "int64", data: Float32Array | BigInt64Array, dims: readonly number[]) => unknown;
  InferenceSession: {
    create(model: string | Uint8Array, options?: Record<string, unknown>): Promise<OrtSession>;
  };
}

interface OrtSession {
  run(feeds: Record<string, unknown>): Promise<Record<string, { type: string; data: unknown; dims: readonly number[] }>>;
  release?(): Promise<void>;
}

/**
 * Session options for every backend, named so each one is a decision rather than drift from ONNX Runtime's defaults.
 * Shapes are fixed for the life of a model, and the session queue already serialises inference.
 */
export const ORT_SESSION_OPTIONS = Object.freeze({
  /** Offline optimisation of the fixed streaming graph: fold, fuse and constant-fold once at creation. */
  graphOptimizationLevel: "all" as const,
  /** One inference at a time: callers queue on the session anyway, and parallel nodes only add wasm contention. */
  executionMode: "sequential" as const,
  /** Repeated same-shape runs reuse the CPU arena instead of re-allocating it every window. */
  enableCpuMemArena: true,
  /** Fixed shapes: one memory pattern serves every run. */
  enableMemPattern: true,
  /** No profile: it writes a file and costs time on a device we are trying to keep cheap. */
  enableProfiling: false,
});

export async function ortBackend(ort: OrtModule, model: string | Uint8Array, name: string, options: Record<string, unknown> = {}): Promise<InferenceBackend> {
  const session = await ort.InferenceSession.create(model, { ...ORT_SESSION_OPTIONS, ...options });
  return {
    name,
    async run(feeds) {
      const input: Record<string, unknown> = {};
      for (const [k, t] of Object.entries(feeds)) input[k] = new ort.Tensor(t.type, t.data, t.dims);
      const out = await session.run(input);
      const res: Record<string, Tensor> = {};
      for (const [k, t] of Object.entries(out)) res[k] = { type: t.type as Tensor["type"], data: t.data as Tensor["data"], dims: t.dims };
      return res;
    },
    async release() {
      await session.release?.();
    },
  };
}
