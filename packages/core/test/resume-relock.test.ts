import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTracker, loadReferenceIndex } from "../src/index.js";
import type { PhraseAsset, PositionEvent, ReferenceAssetV3, TrackerOptions, WordRef } from "../src/index.js";
import { syntheticFixture } from "../src/fixtures/index.js";

const index = loadReferenceIndex(JSON.parse(readFileSync(new URL("../assets/ref-v3.json", import.meta.url), "utf8")) as ReferenceAssetV3);
const phrases = JSON.parse(readFileSync(new URL("../assets/phrases-v1.json", import.meta.url), "utf8")) as PhraseAsset;
const w = (surah: number, ayah: number, word: number): WordRef => ({ surah, ayah, word });
const find = (r: WordRef) => index.words.find((x) => x.surah === r.surah && x.ayah === r.ayah && x.word === r.word)!;
const key = (r: WordRef | null | undefined) => (r ? `${r.surah}:${r.ayah}:${r.word}` : "-");
const phon = (r: WordRef) => index.phonemes.slice(find(r).start, find(r).end);
type Edit = NonNullable<Parameters<typeof syntheticFixture>[1]["edits"]>[number];

/** Recite `from`..`to` with `edits`, through the tracker, in 8-phoneme chunks. */
function run(from: WordRef, to: WordRef, edits: Edit[], t: TrackerOptions = {}) {
  const f = syntheticFixture(index, { id: "r", from, to, edits, chunkSize: 8 });
  const tracker = createTracker(index, { mode: "memorization", phrases, ...t });
  const pos: PositionEvent[] = [];
  for (const e of f.evidence) for (const x of tracker.push(e)) if (x.type === "position") pos.push(x);
  for (const x of tracker.end()) if (x.type === "position") pos.push(x);
  return pos;
}
const named = (events: PositionEvent[], r: WordRef) => events.filter((e) => e.observed.some((c) => key(c.word) === key(r)));
const fatiha = { from: w(1, 1, 1), to: w(1, 7, 9) };

describe("resume after skip", () => {
  // 1:2:2 is skipped in place and said later before 1:5:1, where the forward path explains it away.
  const ownerEdits = (): Edit[] => [
    { kind: "del", at: find(w(1, 2, 2)).start - find(w(1, 1, 1)).start, count: find(w(1, 2, 2)).end - find(w(1, 2, 2)).start },
    { kind: "ins", at: find(w(1, 5, 1)).start - find(w(1, 1, 1)).start, text: phon(w(1, 2, 2)) },
  ];

  it("re-opens the skipped word once when it is said later", () => {
    const pos = run(w(1, 1, 1), w(1, 5, 4), ownerEdits(), { passage: fatiha });
    expect(named(pos, w(1, 2, 2)).map((e) => e.state)).toEqual(["locked"]);
  });

  it("can be turned off", () => {
    const pos = run(w(1, 1, 1), w(1, 5, 4), ownerEdits(), { passage: fatiha, refinements: { resumeRelock: false } });
    expect(named(pos, w(1, 2, 2))).toEqual([]);
  });

  it("does not re-open a word already shown (an ordinary repeat is not a resume)", () => {
    const base = find(w(1, 2, 1));
    const pos = run(w(1, 2, 1), w(1, 2, 4), [
      { kind: "repeat", at: find(w(1, 2, 3)).end - base.start, from: find(w(1, 2, 2)).start - base.start, to: find(w(1, 2, 3)).end - base.start },
    ], { passage: fatiha });
    const seen = named(pos, w(1, 2, 2));
    expect(seen.length).toBeLessThanOrEqual(1);
    expect(new Set(seen.map((e) => e.timeMs)).size).toBe(seen.length);
  });

  it("does not re-open a skipped word on a later word with the same sounds", () => {
    // 1:1:3 is skipped; 1:3:1 (الرحمن) has the same phonemes and must not re-open it.
    const base = find(w(1, 1, 1));
    const pos = run(w(1, 1, 1), w(1, 3, 1), [
      { kind: "del", at: find(w(1, 1, 3)).start - base.start, count: find(w(1, 1, 3)).end - find(w(1, 1, 3)).start },
    ], { passage: fatiha });
    expect(named(pos, w(1, 1, 3))).toEqual([]);
  });
});
