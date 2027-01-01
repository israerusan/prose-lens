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

// Round 2 (Claude #5): capitalised by a quote or a colon is not a name.
{
	const { analyze: run } = await import("../src/core/ruleEngine.mjs");
	const adverbs = (doc) => run(doc, { isPro: true }).marks.filter((m) => m.rule === "adverb").length;
	assert.equal(adverbs('He whispered, "Slowly, now." She nodded.'), 1, "dialogue after a speech tag");
	assert.equal(adverbs("Step one: Carefully remove the cover."), 1, "after a colon");
	assert.equal(adverbs("The instruction was:\nCarefully remove the cover."), 1, "after a colon and a soft line break");
	assert.equal(adverbs("The instruction was:\r\nCarefully remove the cover."), 1, "CRLF too");
	assert.equal(adverbs("World War I. Finally he came home."), 1, "a false join never hides the next sentence's adverb");
	assert.equal(adverbs("We moved to Oak Dr. Suddenly the rent doubled."), 1, "Oak Dr. ends its sentence");
	assert.equal(adverbs("Then Emily arrived and Kelly left."), 0, "names mid-sentence are still names");
}

// Round 3: a closing quote before a name does not make it a sentence start.
{
	const { analyze: run } = await import("../src/core/ruleEngine.mjs");
	const adverbs = (doc) => run(doc, { isPro: true }).marks.filter((m) => m.rule === "adverb").map((m) => m.word);
	assert.deepEqual(adverbs('"We should go," Rowly said.'), [], "a closing quote, then a name");
	assert.deepEqual(adverbs("Authors I reread: Priestly and others."), ["priestly"], "a colon still opens a clause (accepted)");
	assert.deepEqual(adverbs('She said "Slowly" and left.'), ["slowly"], "an opening quote at a word boundary");
}

// Round 4: emphasis inside an opening quote, and a dash, still open a clause.
{
	const { analyze: run } = await import("../src/core/ruleEngine.mjs");
	const adverbs = (doc) => run(doc, { isPro: true }).marks.filter((m) => m.rule === "adverb").map((m) => m.word);
	assert.deepEqual(adverbs('He said, "*Slowly*, now."'), ["slowly"]);
	assert.deepEqual(adverbs('He said, "**Slowly**, now."'), ["slowly"]);
	assert.deepEqual(adverbs("He paused — Suddenly the lights went out."), ["suddenly"]);
	assert.deepEqual(adverbs('"We should go," *Rowly* said.'), [], "a closing quote, then an emphasised name");
}
