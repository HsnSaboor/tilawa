import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTracker, loadReferenceIndex } from "../src/index.js";
import type { PositionEvent, ReferenceAssetV3, WordRef } from "../src/index.js";
import type { DecodedPhoneme, PhonemeEvidence } from "../src/evidence.js";

/**
 * `audioMs` is the audio consumed at emission: the decoder's final frames so far. `timeMs` dates the position's
 * evidence (the last decoded phoneme), so a re-decision on the same audio - a hold re-report, a word decided on its
 * budget, the take's end - repeats `audioMs`, while a push that brings new audio advances it. A consumer can tell the
 * two apart from the event alone, whatever the arrival time.
 */
const index = loadReferenceIndex(JSON.parse(readFileSync(new URL("../assets/ref-v6-45.json", import.meta.url), "utf8")) as ReferenceAssetV3);
const w = (surah: number, ayah: number, word: number): WordRef => ({ surah, ayah, word });
const find = (r: WordRef) => index.words.find((x) => x.surah === r.surah && x.ayah === r.ayah && x.word === r.word)!;
const passage = { from: w(1, 1, 1), to: w(1, 7, 9) };
const FRAME_MS = 20;

/** Builds evidence in pushes: phonemes are placed on a shared frame clock, each push carrying its own `decodedTo`. */
function stream() {
	const pushes: PhonemeEvidence[] = [];
	/** The `decodedTo` (frame) of each push sent, in order. */
	const decoded: number[] = [];
	let frame = 0;
	let phonemes: DecodedPhoneme[] = [];
	const push = (p: string, conf: number, gap = 0) => {
		frame += gap;
		phonemes.push({ p, start: frame, end: frame + 1, conf });
		frame += 2;
	};
	const sayWord = (r: WordRef, conf = 1, gap = 0) => {
		const word = find(r);
		for (let i = word.start; i < word.end; i++) push(index.phonemes[i]!, conf, i === word.start ? gap : 0);
	};
	/**
	 * Send what was built so far as one push. `ahead` stands for a source that has decoded frames past the last
	 * phoneme it reported (silence, a pause): `decodedTo` is the end of the last phoneme plus that.
	 */
	const send = (ahead = 0) => {
		const decodedTo = frame + 1 + ahead;
		decoded.push(decodedTo);
		pushes.push({ inventory: index.inventoryId, frameMs: FRAME_MS, phonemes, decodedTo });
		phonemes = [];
	};
	return { pushes, decoded, sayWord, push, send };
}

/** Runs the take, tagging each position with the push it came out of (-1 for the take's end). */
function run(ahead: (push: number) => number = () => 0) {
	const s = stream();
	s.sayWord(w(1, 1, 1));
	s.send(ahead(0));
	s.sayWord(w(1, 1, 2));
	s.send(ahead(1));
	// A word, then the long gap and the stray low-confidence tokens a pause decodes to: the held word's budget
	// runs out on them, so this one push both names a word and free-runs a hold re-report out of the same audio.
	s.sayWord(w(1, 1, 3));
	for (let i = 0; i < 30; i++) s.push(index.phonemes[find(w(1, 1, 3)).start]!, 0.1, 5);
	s.send(ahead(2));
	const tracker = createTracker(index, { mode: "memorization", passage });
	const positions: { push: number; event: PositionEvent }[] = [];
	const take = (push: number, events: { type: string }[]) => {
		for (const e of events) if (e.type === "position") positions.push({ push, event: e as PositionEvent });
	};
	s.pushes.forEach((e, i) => take(i, tracker.push(e)));
	take(-1, tracker.end());
	return { positions, decoded: s.decoded };
}

describe("audio stamp on position events", () => {
	it("stamps every position with the audio consumed, never less than its own time", () => {
		const { positions } = run();
		expect(positions.length).toBeGreaterThan(1);
		for (const { event } of positions) {
			expect(typeof event.audioMs).toBe("number");
			expect(event.audioMs!).toBeGreaterThanOrEqual(event.timeMs);
		}
	});

	it("reports the decoder's final frame, not the last phoneme's", () => {
		// The source decoded 100 frames of silence past the last phoneme of the first push.
		const { positions, decoded } = run((push) => (push === 0 ? 100 : 0));
		const first = positions.find((p) => p.push === 0)!.event;
		expect(first.timeMs).toBeLessThan(decoded[0]! * FRAME_MS);
		expect(first.audioMs).toBe(decoded[0]! * FRAME_MS);
	});

	it("repeats audioMs on a free run and advances it only with new audio", () => {
		const { positions, decoded } = run();
		const audio = (push: number) => positions.filter((p) => p.push === push).map((p) => p.event);
		// One push is one batch of consumed audio: every position decided from it reports the same audioMs,
		// however many events the tracker free-runs out of it.
		for (const push of [0, 1, 2]) {
			const list = audio(push);
			expect(list.length).toBeGreaterThan(0);
			expect(new Set(list.map((e) => e.audioMs))).toEqual(new Set([decoded[push]! * FRAME_MS]));
		}
		// The free run inside the third push: the hold re-report repeats the stamp (and the time) of the lock.
		const third = audio(2);
		expect(third.length).toBeGreaterThan(1);
		const hold = third.find((e) => e.hold === "start")!;
		expect(hold.audioMs).toBe(third[0]!.audioMs);
		expect(hold.timeMs).toBe(third[0]!.timeMs);
		// New audio advances it, push after push.
		expect(decoded[1]!).toBeGreaterThan(decoded[0]!);
		expect(decoded[2]!).toBeGreaterThan(decoded[1]!);
		expect(audio(1)[0]!.audioMs!).toBeGreaterThan(audio(0)[0]!.audioMs!);
		expect(audio(2)[0]!.audioMs!).toBeGreaterThan(audio(1)[0]!.audioMs!);
		// The take's end consumes nothing: it is a free run and repeats the last push's stamp.
		const end = positions.filter((p) => p.push === -1).map((p) => p.event);
		expect(end.length).toBeGreaterThan(0);
		expect(new Set(end.map((e) => e.audioMs))).toEqual(new Set([decoded[2]! * FRAME_MS]));
	});
});
