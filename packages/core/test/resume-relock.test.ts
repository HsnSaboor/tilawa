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
	// 1:2:2 is skipped in place and said later before 1:4:1. The phonemes are the ones the real decoder heard
	// for the owner's re-recitation (U6 take resume-s1-skip5-then5): one surplus ل, one missing i.
	const ownerEdits = (): Edit[] => [
		{ kind: "del", at: find(w(1, 2, 2)).start - find(w(1, 1, 1)).start, count: find(w(1, 2, 2)).end - find(w(1, 2, 2)).start },
		{ kind: "ins", at: find(w(1, 4, 1)).start - find(w(1, 1, 1)).start, text: "iلAه" },
	];

	it("re-opens the skipped word once when it is said later", () => {
		const pos = run(w(1, 1, 1), w(1, 5, 4), ownerEdits(), { passage: fatiha });
		expect(named(pos, w(1, 2, 2)).map((e) => e.state)).toEqual(["locked"]);
	});

	it("does not disturb the word after the resume", () => {
		// The re-open is added, never emitted through `emit`: the forward lock that follows is not deduped against it.
		const pos = run(w(1, 1, 1), w(1, 5, 4), ownerEdits(), { passage: fatiha });
		expect(named(pos, w(1, 4, 1)).length).toBeGreaterThan(0);
	});

	it("can be turned off", () => {
		const pos = run(w(1, 1, 1), w(1, 5, 4), ownerEdits(), { passage: fatiha, refinements: { resumeRelock: false } });
		expect(named(pos, w(1, 2, 2))).toEqual([]);
	});

	it("does not re-open a skipped word on a later word with the same ending", () => {
		// 1:1:3 is skipped; 1:3:1 (ءaرaحمAنi) ends with 1:1:3's whole text (رaحمAنi). The forward word explains
		// the tail, so this is a continuation, not a resume (the owner matrix's false green at t=5280).
		const base = find(w(1, 1, 1));
		const pos = run(w(1, 1, 1), w(1, 3, 1), [
			{ kind: "del", at: find(w(1, 1, 3)).start - base.start, count: find(w(1, 1, 3)).end - find(w(1, 1, 3)).start },
		], { passage: fatiha });
		expect(named(pos, w(1, 1, 3))).toEqual([]);
	});

	it("does not re-open a word already shown (an ordinary repeat is not a resume)", () => {
		const base = find(w(1, 2, 1));
		const edits: Edit[] = [
			{ kind: "repeat", at: find(w(1, 2, 3)).end - base.start, from: find(w(1, 2, 2)).start - base.start, to: find(w(1, 2, 3)).end - base.start },
		];
		const on = run(w(1, 2, 1), w(1, 2, 4), edits, { passage: fatiha });
		const off = run(w(1, 2, 1), w(1, 2, 4), edits, { passage: fatiha, refinements: { resumeRelock: false } });
		expect(on.map((e) => e.observed.map((c) => key(c.word)).join("+"))).toEqual(off.map((e) => e.observed.map((c) => key(c.word)).join("+")));
	});
});
