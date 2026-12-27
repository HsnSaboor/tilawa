import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTracker, loadReferenceIndex } from "../src/index.js";
import type { PositionEvent, ReferenceAssetV3, WordRef } from "../src/index.js";
import { syntheticFixture, withPosteriors } from "../src/fixtures/index.js";

const index = loadReferenceIndex(JSON.parse(readFileSync(new URL("../assets/ref-v6-45.json", import.meta.url), "utf8")) as ReferenceAssetV3);
const w = (surah: number, ayah: number, word: number): WordRef => ({ surah, ayah, word });
const find = (r: WordRef) => index.words.find((x) => x.surah === r.surah && x.ayah === r.ayah && x.word === r.word)!;
const key = (r: WordRef) => `${r.surah}:${r.ayah}:${r.word}`;
const same = (a: WordRef, b: WordRef) => key(a) === key(b);

describe("held word budget", () => {
	it("decides a held word at a long silence, not when the run later passes it", () => {
		const from = w(1, 1, 1);
		const held = w(1, 2, 1);
		const heldAt = find(held).start - find(from).start;
		const len = find(held).end - find(held).start;
		const fixture = syntheticFixture(index, {
			id: "hold-gap",
			from,
			to: held,
			chunkSize: 8,
			edits: [
				// A decoder slip on the onset leaves the word held, not dropped.
				{ kind: "del", at: heldAt, count: 1 },
				// Two seconds of silence before its last phoneme (20 ms frames).
				{ kind: "gap", at: heldAt + len - 1, frames: 100 },
				// Then the reciter starts the passage over: the run goes back before it passes the held word.
				{ kind: "repeat", from: 0, to: find(w(1, 2, 2)).start - find(from).start },
			],
		});
		// The first phoneme after the silence, in the tracker's own time: its frame is where the budget is spent.
		let gapEndMs = 0;
		let prevEnd = 0;
		for (const e of fixture.evidence) {
			for (const ph of e.phonemes) {
				if (ph.start - prevEnd > 10) gapEndMs = (ph.end + 1) * e.frameMs;
				prevEnd = ph.end;
			}
		}
		const tracker = createTracker(index, { mode: "memorization", passage: { from: w(1, 1, 1), to: w(1, 7, 9) } });
		const events = [...fixture.evidence.flatMap((e) => tracker.push(withPosteriors(index, e))), ...tracker.end()];
		const positions = events.filter((e): e is PositionEvent => e.type === "position");
		const named = positions.filter((e) => e.state === "locked" && e.observed[0] && same(e.observed[0].word, held));
		expect(gapEndMs).toBeGreaterThan(0);
		// Reported when the silence ended, not one phoneme later when the run got past the word.
		expect(named[0]?.timeMs).toBe(gapEndMs);
	});

	it("never names a word the whole-word rule does not support, however long the wait", () => {
		// The same take with the rest of the held word cut out and a long silence after it: the brush is the
		// word's opening only. The budget may give up on it, but it may not name it.
		const from = w(1, 1, 1);
		const held = w(1, 2, 1);
		const heldAt = find(held).start - find(from).start;
		const len = find(held).end - find(held).start;
		const fixture = syntheticFixture(index, {
			id: "hold-gap-cut",
			from,
			to: held,
			chunkSize: 8,
			edits: [
				{ kind: "del", at: heldAt + 2, count: len - 2 },
				{ kind: "gap", at: heldAt + 2, frames: 100 },
				{ kind: "repeat", from: 0, to: find(w(1, 1, 4)).start - find(from).start },
			],
		});
		const tracker = createTracker(index, { mode: "memorization", passage: { from: w(1, 1, 1), to: w(1, 7, 9) } });
		const events = [...fixture.evidence.flatMap((e) => tracker.push(withPosteriors(index, e))), ...tracker.end()];
		const positions = events.filter((e): e is PositionEvent => e.type === "position");
		const named = positions.filter((e) => e.state === "locked" && e.observed[0] && same(e.observed[0].word, held));
		// The budget may report it early, but it may never name it without whole-word support: the only
		// naming left is the end-of-take landing decision, at the take's end (the end rule's allowance).
		expect(named.length).toBeGreaterThan(0);
		expect(named.every((e) => e.timeMs === positions.at(-1)!.timeMs)).toBe(true);
	});
});

describe("held word at the end of a take", () => {
	it("does not name a word the run only brushed when the take ends", () => {
		// The run enters the word, hears one phoneme, and the take ends (a clip cut at a word boundary).
		// Naming it would paint a word that was never said: the landing rule's end-of-take allowance is for a
		// word the clip cut short, not for one it never entered.
		const from = w(1, 1, 1);
		const held = w(1, 2, 1);
		const heldAt = find(held).start - find(from).start;
		const len = find(held).end - find(held).start;
		const fixture = syntheticFixture(index, {
			id: "hold-end-brush",
			from,
			to: held,
			chunkSize: 8,
			edits: [
				{ kind: "del", at: heldAt + 1, count: len - 1 },
				{ kind: "gap", at: heldAt + 1, frames: 100 },
			],
		});
		const tracker = createTracker(index, { mode: "memorization", passage: { from: w(1, 1, 1), to: w(1, 7, 9) } });
		const events = [...fixture.evidence.flatMap((e) => tracker.push(withPosteriors(index, e))), ...tracker.end()];
		const positions = events.filter((e): e is PositionEvent => e.type === "position");
		const named = positions.filter((e) => e.state === "locked" && e.observed[0] && same(e.observed[0].word, held));
		expect(named).toHaveLength(0);
	});
});
