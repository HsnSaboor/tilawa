import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTracker, loadReferenceIndex } from "../src/index.js";
import type { PositionEvent, ReferenceAssetV3, WordRef } from "../src/index.js";
import { syntheticFixture, withPosteriors } from "../src/fixtures/index.js";

const index = loadReferenceIndex(JSON.parse(readFileSync(new URL("../assets/ref-v6-45.json", import.meta.url), "utf8")) as ReferenceAssetV3);
const w = (surah: number, ayah: number, word: number): WordRef => ({ surah, ayah, word });
const find = (r: WordRef) => index.words.find((x) => x.surah === r.surah && x.ayah === r.ayah && x.word === r.word)!;
const key = (r: WordRef) => `${r.surah}:${r.ayah}:${r.word}`;
const passage = { from: w(1, 1, 1), to: w(1, 7, 9) };

/** The words a take reports when it begins at `start` (or unseeded) and recites `from`..`to`. */
function words(start: WordRef | null, from: WordRef, to: WordRef): string[] {
	const tracker = createTracker(index, { mode: "memorization", passage, ...(start ? { start } : {}) });
	const fixture = syntheticFixture(index, { id: "seed", from, to, chunkSize: 1 });
	const events = [...fixture.evidence.flatMap((e) => tracker.push(withPosteriors(index, e))), ...tracker.end()];
	return events.flatMap((e): string[] => (e.type === "position" && e.state === "locked" && e.observed[0] ? [key(e.observed[0].word)] : []));
}

describe("seeded start", () => {
	it("tracks on from the seeded word without reporting it", () => {
		// The app switched pages at 1:3:1 and the reciter reads on.
		const got = words(w(1, 3, 1), w(1, 3, 2), w(1, 4, 3));
		expect(got).not.toContain("1:3:1");
		expect(got).toContain("1:3:2");
		expect(got).toContain("1:4:1");
	});

	it("tracks a word the unaided acquisition loses", () => {
		// Starting cold at 1:3:2, acquisition is still fitting the passage's opening: 1:3:2 is never locked.
		expect(words(null, w(1, 3, 2), w(1, 4, 3))).not.toContain("1:3:2");
	});

	it("does not lock the seeded word when the reciter is elsewhere", () => {
		const got = words(w(1, 3, 1), w(1, 5, 1), w(1, 5, 4));
		expect(got).not.toContain("1:3:1");
		expect(got).toContain("1:5:1");
	});

	it("still reports the seeded word when it is recited", () => {
		expect(words(w(1, 3, 1), w(1, 3, 1), w(1, 3, 2))).toContain("1:3:1");
	});

	it("keeps a held word across a long silence in a seeded run", () => {
		// The page was switched at 1:3:1; the reciter reads on, the decoder drops 1:4:1's onset, then goes
		// quiet. The held word must still be reported: the budget bounds the wait, it never drops the word.
		const from = w(1, 3, 2);
		const held = w(1, 4, 1);
		const base = find(from).start;
		const fixture = syntheticFixture(index, {
			id: "seed-hold",
			from,
			to: held,
			chunkSize: 1,
			edits: [
				{ kind: "del", at: find(held).start - base, count: 1 },
				{ kind: "gap", at: find(held).start - base + 1, frames: 100 },
			],
		});
		const tracker = createTracker(index, { mode: "memorization", passage, start: w(1, 3, 1) });
		const events = [...fixture.evidence.flatMap((e) => tracker.push(withPosteriors(index, e))), ...tracker.end()];
		const words = events.flatMap((e): string[] => (e.type === "position" && e.state === "locked" && e.observed[0] ? [key(e.observed[0].word)] : []));
		expect(words).toContain("1:4:1");
	});

	it("ignores a seed outside the passage", () => {
		const seeded = createTracker(index, { mode: "memorization", passage, start: w(2, 255, 1) });
		const plain = createTracker(index, { mode: "memorization", passage });
		const fixture = syntheticFixture(index, { id: "seed", from: w(1, 1, 1), to: w(1, 2, 2), chunkSize: 1 });
		const events = (t: ReturnType<typeof createTracker>) =>
			[...fixture.evidence.flatMap((e) => t.push(withPosteriors(index, e))), ...t.end()]
				.filter((e): e is PositionEvent => e.type === "position")
				.map((e) => `${e.timeMs}:${e.state}:${e.observed[0] ? key(e.observed[0].word) : "-"}`);
		expect(events(seeded)).toEqual(events(plain));
	});
});
