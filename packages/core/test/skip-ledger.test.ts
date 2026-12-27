import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createChecker, createTracker, loadReferenceIndex } from "../src/index.js";
import type { CheckerEvent, ReferenceAssetV3, WordRef } from "../src/index.js";
import { syntheticFixture, withPosteriors } from "../src/fixtures/index.js";

const index = loadReferenceIndex(JSON.parse(readFileSync(new URL("../assets/ref-v6-45.json", import.meta.url), "utf8")) as ReferenceAssetV3);
const phrases = JSON.parse(readFileSync(new URL("../assets/phrases-v1.json", import.meta.url), "utf8"));
const w = (surah: number, ayah: number, word: number): WordRef => ({ surah, ayah, word });
const find = (r: WordRef) => index.words.find((x) => x.surah === r.surah && x.ayah === r.ayah && x.word === r.word)!;
const key = (r: WordRef) => `${r.surah}:${r.ayah}:${r.word}`;
const phon = (r: WordRef) => index.phonemes.slice(find(r).start, find(r).end);

/** Recite 1:1:1-1:5:4 where 1:4:1-2 are read, then the take goes back to 1:3:1-2, then reads on past a
 *  missing 1:4:3: the ayah-gap ledger runs between ayah 3 and ayah 5 with ayah 4 already partly read. */
function run(): CheckerEvent[] {
	const from = w(1, 1, 1);
	const base = find(from).start;
	const del = (r: WordRef) => ({ kind: "del" as const, at: find(r).start - base, count: find(r).end - find(r).start });
	const fixture = syntheticFixture(index, {
		id: "skip-ledger",
		from,
		to: w(1, 5, 4),
		edits: [
			del(w(1, 3, 1)),
			del(w(1, 3, 2)),
			del(w(1, 4, 3)),
			{ kind: "ins", at: find(w(1, 4, 2)).end - base, text: phon(w(1, 3, 1)) + phon(w(1, 3, 2)) },
		],
		chunkSize: 8,
	});
	const passage = { from, to: w(1, 7, 9) };
	const tracker = createTracker(index, { mode: "memorization", passage, phrases, acquireMs: 1000 });
	const checker = createChecker(index, { phrases, passage });
	const out: CheckerEvent[] = [];
	for (const raw of fixture.evidence) {
		const e = withPosteriors(index, raw);
		const t = tracker.push(e);
		for (const c of checker.push(e, t)) if (c.type === "checker") out.push(c);
	}
	for (const c of checker.end(tracker.end())) if (c.type === "checker") out.push(c);
	return out;
}

describe("skip ledger", () => {
	it("names the unread stretch, not words the run already read", () => {
		const events = run();
		// The tracker read 1:4:1 and 1:4:2 before the take went back; only 1:4:3 was never read.
		const skipped = events.filter((e) => e.errorClass === "skipped_passage").map((e) => key(e.location));
		expect(skipped.filter((k) => k === "1:4:1" || k === "1:4:2")).toEqual([]);
	});
});
