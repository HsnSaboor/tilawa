import { describe, expect, it } from "vitest";
import {
  EVENT_SCHEMA_VERSION,
  defaultV6GateConfig,
  loadReferenceIndex,
} from "../src/index.js";
import type { EngineEvent, LiveFrameEvent, ReferenceAssetV6 } from "../src/index.js";
import { RunningCmvnBuffer } from "../src/runtime/v6-cmvn.js";
import { buildMaddDetail, verifyV6PronunciationTimeline } from "../src/runtime/v6-session.js";
import type { V6VerificationFinding, V6Verifier } from "../src/runtime/v6-verifier.js";
import { asset, tinyTilawa, wav } from "./helpers.js";

describe("opt-in live_frame streaming", () => {
  it("emits zero live_frame events when emitLiveFrames is omitted or false", async () => {
    const t = await tinyTilawa();
    try {
      const audio = await wav();
      const snippet = audio.samples.subarray(0, audio.sampleRate * 2);

      for (const policy of [undefined, { emitLiveFrames: false }] as const) {
        const s = t.startFreeRecitation(policy);
        const seen: EngineEvent[] = [];
        s.subscribe((e) => seen.push(e));
        const pushed = await s.pushAudio(snippet, audio.sampleRate);
        const ended = await s.end();

        expect(seen.filter((e) => e.type === "live_frame")).toHaveLength(0);
        expect(pushed.filter((e) => e.type === "live_frame")).toHaveLength(0);
        expect(ended.filter((e) => e.type === "live_frame")).toHaveLength(0);
      }
    } finally {
      await t.dispose();
    }
  });

  it("emits bounded per-chunk live_frame events with phonemes, holds, vad, and signalQuality when emitLiveFrames is true", async () => {
    const t = await tinyTilawa();
    try {
      const audio = await wav();
      const snippet = audio.samples.subarray(0, audio.sampleRate * 2);

      const s = t.startFreeRecitation({ emitLiveFrames: true });
      const liveFrames: LiveFrameEvent[] = [];
      s.subscribe((e) => {
        if (e.type === "live_frame") liveFrames.push(e);
      });

      await s.pushAudio(snippet, audio.sampleRate);
      await s.end();

      // 2 s of audio at 320 ms per hop => at least 5 live_frame events
      expect(liveFrames.length).toBeGreaterThanOrEqual(5);

      let prevAudioMs = 0;
      for (const lf of liveFrames) {
        expect(lf.type).toBe("live_frame");
        expect(lf.v).toBe(EVENT_SCHEMA_VERSION);
        expect(lf.audioMs).toBeGreaterThan(prevAudioMs);
        prevAudioMs = lf.audioMs;

        expect(Array.isArray(lf.phonemes)).toBe(true);
        for (const ph of lf.phonemes) {
          expect(typeof ph.p).toBe("string");
          expect(ph.p.length).toBeGreaterThan(0);
          expect(ph.startMs).toBeGreaterThanOrEqual(0);
          expect(ph.endMs).toBeGreaterThan(ph.startMs);
          expect(ph.conf).toBeGreaterThanOrEqual(0);
          expect(ph.conf).toBeLessThanOrEqual(1);
        }

        for (const v of [lf.holds.shadda, lf.holds.ghunna, lf.holds.madd]) {
          expect(Number.isFinite(v)).toBe(true);
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(1);
        }
        for (const v of [lf.vad.pause, lf.vad.recitation, lf.vad.nonSpeech]) {
          expect(Number.isFinite(v)).toBe(true);
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(1);
        }
        expect(Number.isFinite(lf.signalQuality.snrNorm)).toBe(true);
        expect(Number.isFinite(lf.signalQuality.cleanProb)).toBe(true);
        expect(lf.signalQuality.cleanProb).toBeGreaterThanOrEqual(0);
        expect(lf.signalQuality.cleanProb).toBeLessThanOrEqual(1);
      }

      // Bounded O(1) per-chunk phonemes: later chunks should never re-emit early chunk timestamps
      if (liveFrames.length >= 2) {
        const last = liveFrames.at(-1)!;
        const first = liveFrames[0];
        if (first.phonemes.length > 0 && last.phonemes.length > 0) {
          expect(last.phonemes[0].startMs).toBeGreaterThanOrEqual(first.phonemes[0].startMs);
        }
      }
    } finally {
      await t.dispose();
    }
  });
});

describe("CheckerEvent.madd (MaddDetail) population", () => {
  const index = loadReferenceIndex(asset<ReferenceAssetV6>("ref-v6-45.json"));

  function makeFinding(overrides: Partial<V6VerificationFinding> = {}): V6VerificationFinding {
    return {
      kind: "aligned_word",
      wi: 0,
      errorClass: "madd_natural",
      gate: {
        state: "confirmed",
        probability: 0.92,
        logit: 2.4,
        reason: "confirmed",
      },
      features: {
        verifierLlr: 0.5,
        streamLlr: 0,
        holdDurationRatio: 0.5,
        holdPeakProb: 0.85,
        vadRecitationProb: 0.95,
        vadNonSpeechProb: 0.02,
        signalQuality: 0.9,
        verifierEditRatio: 0,
        declaredMode: true,
      },
      verifierLlr: 0.5,
      verifierEditRatio: 0,
      holdPeakProb: 0.85,
      holdDurationRatio: 0.5,
      signalQuality: 0.9,
      observedTokens: "",
      ...overrides,
    };
  }

  it("populates CheckerEvent.madd in verifyV6PronunciationNode for madd_natural findings", async () => {
    // Find a word with madd class 3 (muttasil) or 4 (lazim) in ref-v6-45
    let wi = -1;
    let expectedClass = 0;
    for (let i = 0; i < index.words.length; i++) {
      const w = index.words[i];
      const slice = index.holds!.madd.slice(w.start, w.end);
      if (slice.includes("3")) {
        wi = i;
        expectedClass = 3;
        break;
      }
    }
    expect(wi).toBeGreaterThanOrEqual(0);
    const w = index.words[wi];

    const mockVerifier: V6Verifier = {
      manifest: {
        schema: "tilawa.v6.verifier/1",
        id: "mock-verifier",
        inventory: index.inventoryId,
        vocabSize: index.tokens.size + 1,
        tokens: [...index.tokens].join(""),
        frameMs: 20,
      },
      backend: { name: "mock", run: async () => ({}), release: async () => {} },
      verifyCandidate: async () => [
        makeFinding({ wi, holdDurationRatio: 0.55, maddClass: expectedClass }),
      ],
      release: async () => {},
    };

    const cmvn = new RunningCmvnBuffer();
    const res = await verifyV6PronunciationTimeline({
      timeline: [{ wi, t10: 50, start10: 10, end10: 60, ref: { surah: w.surah, ayah: w.ayah, word: w.word }, aligned: true }],
      vad20: new Float32Array(120),
      total20: 40,
      cmvn,
      verifier: mockVerifier,
      index,
      gateCfg: defaultV6GateConfig(),
      declaredMode: true,
    });

    expect(res.events).toHaveLength(1);
    const ev = res.events[0];
    expect(ev.errorClass).toBe("madd_natural");
    expect(ev.madd).toEqual({
      held: 2.2, // 0.55 * 4 = 2.2 harakat
      expected: { min: 4, max: 5 },
      direction: "short",
      rule: "muttasil",
    });
  });

  it("handles long direction and guards against NaN or unknown maddClass safely", () => {
    // Long madd: ratio 1.8 * min(2) = 3.6 > max(2) for tabii (class 1)
    const longDetail = buildMaddDetail(makeFinding({ holdDurationRatio: 1.8, maddClass: 1 }), index, 0);
    expect(longDetail).toEqual({
      held: 3.6,
      expected: { min: 2, max: 2 },
      direction: "long",
      rule: "tabii",
    });

    // NaN holdDurationRatio -> safely omitted
    expect(buildMaddDetail(makeFinding({ holdDurationRatio: Number.NaN, maddClass: 3 }), index, 0)).toBeUndefined();

    // Unknown maddClass (99) -> safely omitted
    expect(buildMaddDetail(makeFinding({ holdDurationRatio: 0.5, maddClass: 99 }), index, 0)).toBeUndefined();
  });
});
