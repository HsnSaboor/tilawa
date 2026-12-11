import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTracker, loadReferenceIndex, supportedWord } from "../src/index.js";
import type { PositionEvent, ReferenceAsset, ReferenceAssetV3, WordRef } from "../src/index.js";
import { syntheticFixture, withPosteriors } from "../src/fixtures/index.js";
import type { Fixture } from "../src/fixtures/index.js";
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

const index = loadReferenceIndex(JSON.parse(readFileSync(new URL("../assets/ref-v3.json", import.meta.url), "utf8")) as ReferenceAssetV3);
const w = (surah: number, ayah: number, word: number): WordRef => ({ surah, ayah, word });
const find = (r: WordRef) => index.words.find((x) => x.surah === r.surah && x.ayah === r.ayah && x.word === r.word)!;

const fmt = (r: WordRef) => `${r.surah}:${r.ayah}:${r.word}`;
const same = (a: WordRef, b: WordRef) => fmt(a) === fmt(b);

/** The words reported as the anchor when a take recites `from`..`to` with `cut` dropped out (all of them when absent). */
function anchors(from: WordRef, to: WordRef, cut?: WordRef): WordRef[] {
	const base = find(from).start;
	const fixture = syntheticFixture(index, {
		id: cut ? `skip-${fmt(cut)}` : "clean",
		from,
		to,
		edits: cut ? [{ kind: "del", at: find(cut).start - base, count: find(cut).end - find(cut).start }] : [],
		chunkSize: 1,
	});
	const tracker = createTracker(index, { mode: "memorization", passage: { from: w(1, 1, 1), to: w(1, 7, 9) } });
	const events = [...fixture.evidence.flatMap((e) => tracker.push(withPosteriors(index, e))), ...tracker.end()];
	return events.flatMap((e): WordRef[] => (e.type === "position" && e.state === "locked" ? e.observed.map((c) => c.word) : []));
}

describe("skipped word anchor", () => {
	it("never reports the word cut out of the take (owner case skip-s1-w3)", () => {
		// 1:1:1-2 recited, then 1:1:4. 1:1:4 shares ٱلرَّحـ with 1:1:3, so the local DP consumes its first ر as
		// a match on 1:1:3 and the cursor used to advance into the word that was never said.
		const words = anchors(w(1, 1, 1), w(1, 1, 4), w(1, 1, 3));
		expect(words.some((r) => r.surah === 1 && r.ayah === 1 && r.word === 3)).toBe(false);
	});

	it("still reports every word of a take that recites the whole passage", () => {
		const words = anchors(w(1, 1, 1), w(1, 7, 9));
		const fatiha = index.words.filter((x) => x.surah === 1);
		expect(fatiha.filter((x) => words.some((r) => same(r, x)))).toHaveLength(fatiha.length);
	});

	// Every word of al-Fatiha cut out of a perfectly decoded take in turn: the next word's opening is heard in its
	// place, so the cursor enters the skipped word. The anchor must have the whole word's acoustic support, not just
	// that opening (owner matrix: skip-s1-w5/w7/w9/w11/w13/w15/w17/w19/w21/w25/w27 were all named this way).
	for (const cut of index.words.filter((x) => x.surah === 1)) {
		it(`never reports ${cut.surah}:${cut.ayah}:${cut.word} when it is cut out`, () => {
			const words = anchors(w(1, 1, 1), w(1, 7, 9), cut);
			expect(words.some((r) => same(r, cut))).toBe(false);
		});
	}
});

describe("held word release", () => {
	it("still reports a word the decoder heard with its onset missing", () => {
		// The real takes' commonest slip: the first phoneme (often the hamza) is not decoded, so the word is heard
		// from its second phoneme to its end (e.g. 1:3:1 heard as رaحمAنi). The hold must release it, not drop it.
		const from = w(1, 1, 1);
		const slip = w(1, 3, 1);
		const fixture = syntheticFixture(index, {
			id: "onset-slip",
			from,
			to: w(1, 4, 3),
			edits: [{ kind: "del", at: find(slip).start - find(from).start, count: 1 }],
			chunkSize: 1,
		});
		const tracker = createTracker(index, { mode: "memorization", passage: { from: w(1, 1, 1), to: w(1, 7, 9) } });
		const events = [...fixture.evidence.flatMap((e) => tracker.push(withPosteriors(index, e))), ...tracker.end()];
		const words = events.flatMap((e): WordRef[] => (e.type === "position" && e.state === "locked" ? e.observed.map((c) => c.word) : []));
		expect(words.some((r) => same(r, slip))).toBe(true);
	});

	it("still reports a word the decoder heard with a middle phoneme missing", () => {
		const from = w(1, 1, 1);
		const slip = w(1, 6, 1);
		const fixture = syntheticFixture(index, {
			id: "middle-slip",
			from,
			to: w(1, 6, 3),
			edits: [{ kind: "del", at: find(slip).start - find(from).start + 3, count: 1 }],
			chunkSize: 1,
		});
		const tracker = createTracker(index, { mode: "memorization", passage: { from: w(1, 1, 1), to: w(1, 7, 9) } });
		const events = [...fixture.evidence.flatMap((e) => tracker.push(withPosteriors(index, e))), ...tracker.end()];
		const words = events.flatMap((e): WordRef[] => (e.type === "position" && e.state === "locked" ? e.observed.map((c) => c.word) : []));
		expect(words.some((r) => same(r, slip))).toBe(true);
	});

	const v2 = loadReferenceIndex(JSON.parse(readFileSync(new URL("../assets/ref-v2.json", import.meta.url), "utf8")) as ReferenceAsset);

	it("reports a held word once when the take ends before the next word arrives", () => {
		// 1:1:1-2 and the shared opening of 1:1:3, then the stream stops: 1:1:4 opens the same way, but no rival
		// continuation can arrive any more, so the held word is decided on what was heard.
		const from = w(1, 1, 1);
		const fixture = syntheticFixture(index, { id: "held-end", from, to: w(1, 1, 3), chunkSize: 1 });
		const base = find(from).start;
		const keep = find(w(1, 1, 3)).start - base + 3; // through the رaح 1:1:4 shares
		const tracker = createTracker(index, { mode: "memorization", passage: { from: w(1, 1, 1), to: w(1, 7, 7) } });
		const events = [...fixture.evidence.slice(0, keep).flatMap((e) => tracker.push(withPosteriors(index, e))), ...tracker.end()];
		const words = events.flatMap((e) => (e.type === "position" ? e.observed.map((c) => c.word) : []));
		expect(words.filter((r) => r.surah === 1 && r.ayah === 1 && r.word === 3)).toHaveLength(1);
	});

	it("re-locks a word held for a shared opening once the next word tells them apart", () => {
		// A real take (tlog row 536) recites 100:3:2 with the next word sharing its opening. The hold delays the
		// anchor; it must never drop the word that was said.
		const fixture = JSON.parse(
			readFileSync(new URL("./fixtures/tlog/tlog-clean-00000-of-00411-536.json", import.meta.url), "utf8"),
		) as Fixture;
		const span = fixture.expect!.span!;
		const tracker = createTracker(v2, { mode: "memorization", passage: { from: span.start, to: span.end } });
		const events = [...fixture.evidence.flatMap((e) => tracker.push(e)), ...tracker.end()];
		const words = events.flatMap((e) => (e.type === "position" && e.state === "locked" ? e.observed.map((c) => c.word) : []));
		expect(words.some((r) => r.surah === 100 && r.ayah === 3 && r.word === 2)).toBe(true);
	});
});
