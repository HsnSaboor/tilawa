import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTracker, loadReferenceIndex } from "../src/index.js";
import type { PositionEvent, ReferenceAssetV3, WordRef } from "../src/index.js";
import type { DecodedPhoneme } from "../src/evidence.js";
import { syntheticFixture, withPosteriors } from "../src/fixtures/index.js";

/**
 * The card-6 coasting, from the stored device trace: on the 4 s speech + 20 s silence take
 * (`.reports/hifz-proof-final/cards/card6/post/run2`, speech ends at 4000 ms) the app marked
 * `1:1:3` at 5067 ms and `1:1:4` at 5339 ms - words never recited, named after the speech ended.
 * The take's silence decodes to no phonemes offline, so what the device fed is rebuilt here: the
 * decoder's stray low-confidence tokens after pauses (breaths) on top of the real phonemes.
 */
const index = loadReferenceIndex(JSON.parse(readFileSync(new URL("../assets/ref-v6-45.json", import.meta.url), "utf8")) as ReferenceAssetV3);
const w = (surah: number, ayah: number, word: number): WordRef => ({ surah, ayah, word });
const find = (r: WordRef) => index.words.find((x) => x.surah === r.surah && x.ayah === r.ayah && x.word === r.word)!;
const key = (r: WordRef) => `${r.surah}:${r.ayah}:${r.word}`;
const passage = { from: w(1, 1, 1), to: w(1, 7, 9) };

/** A hand-built stream: phonemes spaced `frameMs` apart, each carrying its own decoder confidence. */
function stream(build: (push: (p: string, conf: number, gap?: number) => void) => void) {
	const phonemes: DecodedPhoneme[] = [];
	let frame = 0;
	build((p, conf, gap = 0) => {
		frame += gap;
		phonemes.push({ p, start: frame, end: frame + 1, conf });
		frame += 2;
	});
	const tracker = createTracker(index, { mode: "memorization", passage });
	const events = [...tracker.push({ inventory: index.inventoryId, frameMs: 20, phonemes }), ...tracker.end()];
	return events.filter((e): e is PositionEvent => e.type === "position");
}

const sayWord = (push: (p: string, conf: number, gap?: number) => void, r: WordRef, conf: number, gap = 0) => {
	const word = find(r);
	for (let i = word.start; i < word.end; i++) push(index.phonemes[i]!, conf, i === word.start ? gap : 0);
};

describe("silence-driven coasting", () => {
	it("does not walk the run through words on stray tokens after the speech ended", () => {
		// Two phonemes of 1:1:2 are said, then only low-confidence tokens after pauses arrive.
		const positions = stream((push) => {
			sayWord(push, w(1, 1, 1), 0.99);
			const second = find(w(1, 1, 2));
			for (let i = second.start; i < Math.min(second.end, second.start + 2); i++) push(index.phonemes[i]!, 0.99);
			const tokens = [...index.tokens].join("");
			for (let i = 0; i < 30; i++) push(tokens[(i * 5) % tokens.length]!, 0.1, 40);
		});
		const named = positions.filter((e) => e.state === "locked" && e.observed[0]).map((e) => key(e.observed[0]!.word));
		// The last word with real speech evidence is 1:1:1 (1:1:2 was only brushed): nothing after it.
		expect(named.filter((k) => k !== "1:1:1")).toEqual([]);
	});

	it("counts speech time, not wall time, for a held word's budget", () => {
		// The held word's remaining phonemes arrive as low-confidence tokens after pauses: the
		// decoder heard them, the reciter did not say them. The budget must not run on them and
		// decide the word mid-silence; only the end of the take decides.
		const positions = stream((push) => {
			sayWord(push, w(1, 1, 1), 0.99);
			const second = find(w(1, 1, 2));
			for (let i = second.start; i < Math.min(second.end, second.start + 2); i++) push(index.phonemes[i]!, 0.99);
			for (let i = second.start + 2; i < second.end; i++) push(index.phonemes[i]!, 0.1, 40);
			const tokens = [...index.tokens].join("");
			for (let i = 0; i < 10; i++) push(tokens[(i * 5) % tokens.length]!, 0.1, 40);
		});
		const named = positions.filter((e) => e.state === "locked" && e.observed[0] && key(e.observed[0]!.word) === "1:1:2");
		// One decision, at the take's end; never one stamped mid-silence.
		expect(named).toHaveLength(1);
		expect(named[0]!.timeMs).toBe(positions.at(-1)!.timeMs);
	});
});

describe("a lock's named word carries its own evidence", () => {
	it("reports the named word's own matched/covered counts beside the span", () => {
		const fixture = syntheticFixture(index, { id: "support", from: w(1, 1, 1), to: w(1, 1, 4), chunkSize: 4 });
		const tracker = createTracker(index, { mode: "memorization", passage });
		const positions = [...fixture.evidence.flatMap((e) => tracker.push(withPosteriors(index, e))), ...tracker.end()].filter(
			(e): e is PositionEvent => e.type === "position" && e.state === "locked" && !!e.observed[0],
		);
		const wide = positions.filter((e) => e.observed[0]!.span.start.word !== e.observed[0]!.word.word || e.observed[0]!.span.start.ayah !== e.observed[0]!.word.ayah);
		expect(wide.length).toBeGreaterThan(0);
		for (const e of wide) {
			const { support } = e.observed[0]!;
			expect(support).toBeDefined();
			expect(support!.covered).toBeLessThanOrEqual(support!.length);
			expect(support!.matched).toBeLessThanOrEqual(support!.covered);
		}
	});
});
