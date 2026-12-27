import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTracker, loadReferenceIndex } from "../src/index.js";
import type { PositionEvent, ReferenceAssetV3, TrackerOptions, WordRef } from "../src/index.js";
import { syntheticFixture, withPosteriors } from "../src/fixtures/index.js";
import type { Edit } from "../src/fixtures/index.js";

const index = loadReferenceIndex(JSON.parse(readFileSync(new URL("../assets/ref-v6-45.json", import.meta.url), "utf8")) as ReferenceAssetV3);
const w = (surah: number, ayah: number, word: number): WordRef => ({ surah, ayah, word });
const find = (r: WordRef) => index.words.find((x) => x.surah === r.surah && x.ayah === r.ayah && x.word === r.word)!;
const key = (r: WordRef) => `${r.surah}:${r.ayah}:${r.word}`;

/** Replay a synthetic take of `from`..`to`, with `t` merged into the tracker options. */
function positions(from: WordRef, to: WordRef, t: TrackerOptions, edits: Edit[] = []): PositionEvent[] {
	const f = syntheticFixture(index, { id: "leading", from, to, edits, chunkSize: 8 });
	const tracker = createTracker(index, { mode: "memorization", ...t });
	const out = [...f.evidence.flatMap((e) => tracker.push(withPosteriors(index, e))), ...tracker.end()];
	return out.filter((e): e is PositionEvent => e.type === "position");
}

/** Every word a locked event named, in order. */
const locked = (p: PositionEvent[]) => p.filter((e) => e.state === "locked").flatMap((e) => e.observed.map((c) => key(c.word)));

describe("single leading word", () => {
	const passage = { from: w(2, 1, 1), to: w(2, 10, 5) };

	it("locks a one-word span that heard the whole word inside the passage", () => {
		// 2:9:1 is ten phonemes, past the evidence floor, and the passage declares where it is. A reciter already
		// at that word (after a jump, or a switched-to session) used to stay ungraded until a second span word
		// arrived: the span bound requires two, and only the passage's first word was exempt.
		const p = positions(w(2, 9, 1), w(2, 9, 1), { passage });
		expect(locked(p)).toContain("2:9:1");
	});

	it("never locks a word it did not hear whole", () => {
		// The same word with one phoneme cut out of the middle and one alien sound added: enough phonemes,
		// not enough word. Only a real match/substitution of every phoneme is support.
		const p = positions(w(2, 9, 1), w(2, 9, 1), { passage }, [
			{ kind: "del", at: 3, count: 1 },
			{ kind: "ins", at: 8, text: "ب" },
		]);
		expect(locked(p)).not.toContain("2:9:1");
	});

	it("does not lock a single word outside the declared passage", () => {
		// 2:9:1 heard whole, but the passage is elsewhere: the one-word exemption is the passage's, not a
		// general relaxation of the span bound.
		const p = positions(w(2, 9, 1), w(2, 9, 1), { passage: { from: w(2, 255, 1), to: w(2, 255, 20) } });
		expect(locked(p)).not.toContain("2:9:1");
	});
});

describe("shared opening", () => {
	it("stays unanchored on the word cut out of the take (owner case skip-s1-w3)", () => {
		// 1:1:1-2 recited, then 1:1:4. 1:1:4 shares its opening with 1:1:3, so the cursor enters the word that
		// was never said; its remaining phonemes are only deletions, so the whole-word rule refuses it.
		const from = w(1, 1, 1);
		const to = w(1, 1, 4);
		const cut = w(1, 1, 3);
		const p = positions(from, to, { passage: { from: w(1, 1, 1), to: w(1, 7, 9) } }, [
			{ kind: "del", at: find(cut).start - find(from).start, count: find(cut).end - find(cut).start },
		]);
		expect(locked(p)).not.toContain("1:1:3");
	});
});
