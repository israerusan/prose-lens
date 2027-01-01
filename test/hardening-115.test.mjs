// 1.1.5 hardening pass: behaviour pinned from the review rounds.
import assert from "node:assert/strict";
import { analyze } from "../src/core/ruleEngine.mjs";

const adverbs = (text) =>
	analyze(text, {})
		.marks.filter((m) => m.rule === "adverb")
		.map((m) => m.word);

// Names ending in -ly are not adverbs: mid-sentence (capitalised) and opening a sentence.
assert.deepEqual(adverbs("Emily met Kelly quickly. Beverly left. Sally spoke softly."), ["quickly", "softly"]);
// A capitalised adverb opening a sentence still counts.
assert.deepEqual(adverbs("Finally, the rain stopped. Slowly she turned."), ["finally", "slowly"]);

// A passive mark carries its phrase, so it can be ignored; ignoring it silences only that phrase.
{
	const text = "The report was written by Sam. The cake was eaten.";
	const passive = analyze(text, {}).marks.filter((m) => m.rule === "passive");
	assert.deepEqual(passive.map((m) => m.word), ["was written", "was eaten"]);
	const after = analyze(text, { ignoredWords: ["was written"] }).marks.filter((m) => m.rule === "passive");
	assert.deepEqual(after.map((m) => m.word), ["was eaten"]);
	// Emphasis inside the phrase doesn't leak into the ignorable word.
	const emph = analyze("The cake **was** eaten.", {}).marks.find((m) => m.rule === "passive");
	assert.equal(emph?.word, "was eaten");
}

console.log("hardening-115: ok");
