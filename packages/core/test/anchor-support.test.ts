import { describe, expect, it } from "vitest";
import { supportedWord } from "../src/index.js";
import type { AlignmentOp } from "../src/align.js";

/** Words of four phonemes each, so a path's refAt maps to a word by integer division. */
const wordAt = (p: number) => Math.floor(p / 4);

const match = (refAt: number): AlignmentOp => ({ op: "match", ref: "ب", refAt, obsAt: refAt });
const del = (refAt: number): AlignmentOp => ({ op: "del", ref: "ب", refAt });
const ins = (obsAt: number): AlignmentOp => ({ op: "ins", obs: "ب", obsAt });

describe("supportedWord", () => {
  it("names the last word the path heard, not a word it only deleted", () => {
    // Word 1 heard, word 2 deleted whole, an inserted sound after it: the span reaches word 2, the audio does not.
    const path = [match(0), match(1), del(4), del(5), del(6), del(7), ins(2)];
    expect(supportedWord(path, 0, wordAt, 0)).toBe(0);
  });

  it("keeps the span end when its last word was heard", () => {
    const path = [match(0), match(4), match(5), del(6), ins(3)];
    expect(supportedWord(path, 0, wordAt, 0)).toBe(1);
  });

  it("falls back for a path with no heard reference phoneme", () => {
    expect(supportedWord([del(0), ins(0)], 0, wordAt, 3)).toBe(3);
  });

  it("is relative to the match's offset", () => {
    const path = [match(0), match(1), del(2)];
    expect(supportedWord(path, 8, wordAt, 0)).toBe(2);
  });
});
