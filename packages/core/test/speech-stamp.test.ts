import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTracker, loadReferenceIndex } from "../src/index.js";
import type { PositionEvent, ReferenceAssetV3, WordRef } from "../src/index.js";
import type { DecodedPhoneme, PhonemeEvidence } from "../src/evidence.js";

/**
 * `speechMs` is the end frame (in ms) of the last non-breath phoneme heard (`speechFrame * frameMs`).
 * Unlike `audioMs` (which follows `decodedTo` through streamed silence), `speechMs` freezes on silence
 * and on low-confidence breath tokens after a pause, advancing only when new non-breath speech arrives.
 * Locked events also carry honest per-word `support` ({ matched, covered, length }) on lock paths.
 */
const index = loadReferenceIndex(JSON.parse(readFileSync(new URL("../assets/ref-v6-45.json", import.meta.url), "utf8")) as ReferenceAssetV3);
const w = (surah: number, ayah: number, word: number): WordRef => ({ surah, ayah, word });
const find = (r: WordRef) => index.words.find((x) => x.surah === r.surah && x.ayah === r.ayah && x.word === r.word)!;
const FRAME_MS = 20;

function stream() {
	const pushes: PhonemeEvidence[] = [];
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
	const send = (ahead = 0) => {
		const decodedTo = frame + 1 + ahead;
		decoded.push(decodedTo);
		pushes.push({ inventory: index.inventoryId, frameMs: FRAME_MS, phonemes, decodedTo });
		phonemes = [];
	};
	return { pushes, decoded, sayWord, push, send, getFrame: () => frame };
}

function collect(tracker: ReturnType<typeof createTracker>, pushes: PhonemeEvidence[]) {
	const positions: { push: number; event: PositionEvent }[] = [];
	const take = (push: number, events: { type: string }[]) => {
		for (const e of events) if (e.type === "position") positions.push({ push, event: e as PositionEvent });
	};
	pushes.forEach((e, i) => take(i, tracker.push(e)));
	take(-1, tracker.end());
	return positions;
}

describe("speech stamp and lock support on position events", () => {
	it("freezes speechMs on streamed silence while audioMs advances with decodedTo", () => {
		const passage = { from: w(1, 1, 1), to: w(1, 7, 9) };
		const s = stream();
		s.sayWord(w(1, 1, 1));
		s.sayWord(w(1, 1, 2));
		const lastSpeechFrame = s.getFrame();
		const expectedSpeechMs = lastSpeechFrame * FRAME_MS;
		// 500 frames (10 s) of silence past the last decoded phoneme.
		s.send(500);
		// Another silence-only push advancing decodedTo further.
		s.send(1000);

		const tracker = createTracker(index, { mode: "memorization", passage });
		const positions = collect(tracker, s.pushes);
		expect(positions.length).toBeGreaterThan(0);

		// The openingLock event fires mid-push; by the end of push 0 (after word 2), speechMs equals word 2's end frame.
		const push0 = positions.filter((p) => p.push === 0).map((p) => p.event);
		const first = push0[0]!;
		const lastPush0 = push0.at(-1)!;
		expect(first.speechMs).toBe(first.timeMs);
		expect(lastPush0.speechMs).toBe(expectedSpeechMs);
		expect(lastPush0.audioMs).toBe(s.decoded[0]! * FRAME_MS);
		expect(lastPush0.audioMs!).toBeGreaterThan(lastPush0.speechMs!);

		// Take end repeats both the frozen speechMs and the last push's audioMs.
		const end = positions.filter((p) => p.push === -1).map((p) => p.event);
		expect(end.length).toBeGreaterThan(0);
		expect(new Set(end.map((e) => e.speechMs))).toEqual(new Set([expectedSpeechMs]));
		expect(new Set(end.map((e) => e.audioMs))).toEqual(new Set([s.decoded[1]! * FRAME_MS]));
	});

	it("keeps speechMs frozen on breath tokens after a pause and advances it on real speech", () => {
		const passage = { from: w(1, 1, 1), to: w(1, 7, 9) };
		const s = stream();
		s.sayWord(w(1, 1, 1));
		s.send();
		s.sayWord(w(1, 1, 2));
		s.send();
		s.sayWord(w(1, 1, 3));
		const afterWord3Ms = s.getFrame() * FRAME_MS;
		// Long pause (>= GAP_PAD_S = 300 ms, 15 frames at 20 ms/frame) + low-confidence stray tokens (classified as breaths).
		for (let i = 0; i < 30; i++) s.push(index.phonemes[find(w(1, 1, 3)).start]!, 0.1, 20);
		s.send(50);
		// Now real speech resumes on words 4..6 (enough to re-lock after the hold).
		s.sayWord(w(1, 1, 4), 1, 20);
		s.sayWord(w(1, 2, 1), 1, 0);
		s.sayWord(w(1, 2, 2), 1, 0);
		const afterSpeechResumedMs = s.getFrame() * FRAME_MS;
		s.send();

		const tracker = createTracker(index, { mode: "memorization", passage });
		const positions = collect(tracker, s.pushes);

		const push0 = positions.filter((p) => p.push === 0).map((p) => p.event);
		const push1 = positions.filter((p) => p.push === 1).map((p) => p.event);
		const push2 = positions.filter((p) => p.push === 2).map((p) => p.event);
		const push3 = positions.filter((p) => p.push === 3).map((p) => p.event);

		expect(push0.length).toBeGreaterThan(0);
		expect(push1.length).toBeGreaterThan(0);
		expect(push2.length).toBeGreaterThan(1);
		expect(push3.length).toBeGreaterThan(0);

		// Push 2 contains word 3 followed only by breaths: speechMs stops at word 3 while audioMs advances past it;
		// beginHold keeps the anchor's own timeMs.
		expect(new Set(push2.map((e) => e.speechMs))).toEqual(new Set([afterWord3Ms]));
		expect(push2[0]!.audioMs!).toBeGreaterThan(afterWord3Ms);
		expect(push2.at(-1)!.audioMs!).toBeGreaterThan(afterWord3Ms);
		expect(push2.at(-1)!.hold).toBe("start");
		expect(push2.at(-1)!.timeMs).toBe(afterWord3Ms);

		// Real speech in push 3 advances speechMs.
		expect(push1[0]!.speechMs!).toBeGreaterThan(push0[0]!.speechMs!);
		expect(push2[0]!.speechMs!).toBeGreaterThan(push1[0]!.speechMs!);
		expect(push3.at(-1)!.speechMs).toBe(afterSpeechResumedMs);
	});

	it("attaches honest per-word support on initial declared-passage and global locks", () => {
		// 1) Declared-passage openingLock (Al-Ikhlas 112:1:1).
		const s1 = stream();
		s1.sayWord(w(112, 1, 1));
		s1.sayWord(w(112, 1, 2));
		s1.send();
		const t1 = createTracker(index, { mode: "memorization", passage: { from: w(112, 1, 1), to: w(112, 4, 5) } });
		const p1 = collect(t1, s1.pushes).filter((p) => p.event.state === "locked");
		expect(p1.length).toBeGreaterThan(0);
		for (const { event } of p1) {
			const cand = event.observed[0]!;
			expect(cand.support).toBeDefined();
			expect(cand.support!.length).toBeGreaterThan(0);
			expect(cand.support!.matched).toBeGreaterThanOrEqual(0);
			expect(cand.support!.covered).toBeGreaterThanOrEqual(cand.support!.matched);
			expect(cand.support!.covered).toBeLessThanOrEqual(cand.support!.length);
		}
		const firstWordRef = p1[0]!.event.observed[0]!.word;
		const firstWordLen = find(firstWordRef).end - find(firstWordRef).start;
		expect(p1[0]!.event.observed[0]!.support).toEqual({
			matched: firstWordLen,
			covered: firstWordLen,
			length: firstWordLen,
		});

		// 2) Global lock (no declared passage -> assess() / toCandidate()).
		const s2 = stream();
		s2.sayWord(w(112, 1, 1));
		s2.sayWord(w(112, 1, 2));
		s2.sayWord(w(112, 1, 3));
		s2.sayWord(w(112, 1, 4));
		s2.send();
		const t2 = createTracker(index, { mode: "free" });
		const p2 = collect(t2, s2.pushes).filter((p) => p.event.state === "locked");
		expect(p2.length).toBeGreaterThan(0);
		for (const { event } of p2) {
			const cand = event.observed[0]!;
			expect(cand.support).toBeDefined();
			expect(cand.support!.length).toBeGreaterThan(0);
			expect(cand.support!.covered).toBeGreaterThanOrEqual(cand.support!.matched);
			expect(cand.support!.covered).toBeLessThanOrEqual(cand.support!.length);
		}
	});
});
