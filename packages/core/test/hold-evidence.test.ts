import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTracker, loadReferenceIndex } from "../src/index.js";
import type { PositionEvent, ReferenceAssetV3, WordRef } from "../src/index.js";
import { syntheticFixture, withPosteriors } from "../src/fixtures/index.js";

const index = loadReferenceIndex(JSON.parse(readFileSync(new URL("../assets/ref-v3.json", import.meta.url), "utf8")) as ReferenceAssetV3);
const w = (surah: number, ayah: number, word: number): WordRef => ({ surah, ayah, word });
const find = (r: WordRef) => index.words.find((x) => x.surah === r.surah && x.ayah === r.ayah && x.word === r.word)!;
const key = (r: WordRef) => `${r.surah}:${r.ayah}:${r.word}`;
const same = (a: WordRef, b: WordRef) => key(a) === key(b);

const positionsOf = (events: ReturnType<ReturnType<typeof createTracker>["push"]>[]) => events.filter((e): e is PositionEvent => e.type === "position");

describe("a hold's time", () => {
	it("stamps the hold at the anchor it holds, not at the frame the hold began", () => {
		// The reciter reads into a word, then the stream turns to noise: the global search is lost, the anchor
		// is held. The hold is not new evidence - its event must carry the anchor's own time, or a consumer
		// that paints by event time shows the anchor at the hold instant, long after it was heard.
		const from = w(1, 1, 1);
		const to = w(1, 2, 1);
		const len = find(to).end - find(to).start;
		const fixture = syntheticFixture(index, {
			id: "hold-stamp",
			from,
			to,
			chunkSize: 8,
			edits: [{ kind: "noise", at: len, length: 40, seed: 3 }],
		});
		const tracker = createTracker(index, { mode: "memorization", passage: { from: w(1, 1, 1), to: w(1, 7, 9) } });
		const positions = positionsOf([...fixture.evidence.flatMap((e) => tracker.push(withPosteriors(index, e))), ...tracker.end()]);
		const holds = positions.filter((e) => e.hold === "start");
		expect(holds.length).toBeGreaterThan(0);
		for (const hold of holds) {
			const held = hold.observed[0]!.word;
			const before = positions.slice(0, positions.indexOf(hold)).filter((e) => e.hold !== "start" && e.observed[0] && same(e.observed[0].word, held));
			expect(before.length).toBeGreaterThan(0);
			// The last time the held word itself was reported.
			expect(hold.timeMs).toBe(before.at(-1)!.timeMs);
		}
	});
});

describe("a held word named after its evidence", () => {


	// BLOCKED-ON-ENGINE (card 6/5): the word is named a second time at 2560 ms, 780 ms after its only
	// evidence (1780 ms), when the run wanders back over it in noise. Expected failure: fix and flip to `it`.
	it.fails("names a held word once, however long the run wanders after it", () => {
		// The word is cut short and the stream turns to noise. A run that comes back over it must not name
		// it again: a second naming is a second green for a word already shown, stamped later than it was heard.
		const from = w(1, 1, 1);
		const held = w(1, 2, 1);
		const heldAt = find(held).start - find(from).start;
		const len = find(held).end - find(held).start;
		const fixture = syntheticFixture(index, {
			id: "hold-named-once",
			from,
			to: held,
			chunkSize: 8,
			edits: [
				{ kind: "del", at: heldAt + 2, count: len - 2 },
				{ kind: "noise", at: heldAt + 2, length: 20, seed: 1 },
			],
		});
		const tracker = createTracker(index, { mode: "memorization", passage: { from: w(1, 1, 1), to: w(1, 7, 9) } });
		const positions = positionsOf([...fixture.evidence.flatMap((e) => tracker.push(withPosteriors(index, e))), ...tracker.end()]);
		const named = positions.filter((e) => e.state === "locked" && e.observed[0] && same(e.observed[0].word, held));
		expect(named).toHaveLength(1);
	});
});
