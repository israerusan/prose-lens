import assert from "node:assert";
import { maskText } from "../src/core/mask.mjs";
import { segmentSentences, splitBlocks, words } from "../src/core/segment.mjs";

const sentencesOf = (text) => segmentSentences(text, maskText(text));

// --- basic segmentation -------------------------------------------------------
const basic = sentencesOf("One sentence here. And a second one! A third?");
assert.equal(basic.length, 3);
assert.equal(basic[0].words, 3);

// Offsets are absolute and point at real text.
const doc = "Alpha beta. Gamma delta.";
const two = sentencesOf(doc);
assert.equal(doc.slice(two[1].from, two[1].to).trim(), "Gamma delta.");

// --- soft-wrapped prose must NOT shatter into fragments -----------------------
// This is the case that breaks a naive newline splitter: one sentence, hard-wrapped.
const wrapped = sentencesOf("The quick brown fox\njumps over the lazy dog\nand keeps running.");
assert.equal(wrapped.length, 1, "a hard-wrapped sentence is still one sentence");
assert.equal(wrapped[0].words, 12);

// --- list items must NOT merge into one giant sentence ------------------------
// The mirror-image failure: bullets with no terminal punctuation.
const list = sentencesOf("- first item\n- second item\n- third item");
assert.equal(list.length, 3, "each bullet is its own sentence");

// --- a blank line always ends a block -----------------------------------------
const paragraphs = sentencesOf("First para line one\nline two\n\nSecond para.");
assert.equal(paragraphs.length, 2);

// --- masked regions produce no sentences --------------------------------------
const withCode = sentencesOf("Prose here.\n\n```js\nconst x = 1;\nconst y = 2;\n```\n\nMore prose.");
assert.equal(withCode.length, 2, "a code fence must not contribute sentences");
for (const sentence of withCode) {
	assert.ok(!sentence.text.includes("const"), "code leaked into a sentence");
}

// A note that is nothing but code has no sentences at all.
assert.equal(sentencesOf("```\nwas deleted by the system\n```").length, 0);

// --- words ---------------------------------------------------------------------
const masked = maskText("Hello there, world's end — co-operate.");
const found = words(masked, 0, masked.length);
assert.deepEqual(
	found.map((word) => word.text),
	["Hello", "there", "world's", "end", "co-operate"]
);
// Offsets are real.
assert.equal(masked.slice(found[2].from, found[2].to), "world's");

// Numbers are not words (they have no syllables and would skew the grade).
assert.equal(words(maskText("I have 3 cats"), 0, 13).length, 3);

// --- empty and degenerate -----------------------------------------------------
assert.deepEqual(sentencesOf(""), []);
assert.deepEqual(sentencesOf("   \n\n  "), []);
assert.deepEqual(splitBlocks("", ""), []);

// --- pathological -------------------------------------------------------------
const started = Date.now();
const huge = "word ".repeat(20000);
const hugeSentences = sentencesOf(huge);
assert.ok(hugeSentences.length >= 1);
sentencesOf("a".repeat(50000));
assert.ok(Date.now() - started < 5000, "segmentation of a large document must not hang");

// --- a period after a title or an initial ends no sentence -------------------------------------
// Joined only when surely no sentence end; anything ambiguous keeps the segmenter's split.
{
	const count = (t) => sentencesOf(t).length;
	assert.equal(count("Then Mr. Kelly walked slowly to the door and Mrs. Beverly followed him."), 1);
	assert.equal(count("The meeting with Dr. Alvarez and Prof. Nguyen ran long because St. Paul's was closed. Then we left."), 2);
	assert.equal(count("J. R. R. Tolkien wrote it. It sold well."), 2);
	assert.equal(count("George R. R. Martin wrote it. It sold."), 2);
	assert.equal(count("He met J. R. R. Tolkien there. Then he left."), 2);
	assert.equal(count("See e.g. the appendix, or Fig. 3 there. Done."), 2);
	assert.equal(count("We met at St. Paul's today. Then left."), 2);
	assert.equal(sentencesOf("Then Mr. Kelly walked. Mrs. Beverly followed.")[1].text, "Mrs. Beverly followed.");
	// Sentences that really end on an abbreviation-like word still end.
	for (const [text, n] of [
		["We tried plan A. It failed.", 2],
		["Take vitamin C. It helps.", 2],
		["Bring apples, pears, etc. Then cook them.", 2],
		["I said no. Then we left.", 2],
		["I met Martin Luther King Jr. He spoke to us.", 2],
		["I met Martin Luther King Jr. Later he spoke.", 2],
		["We live on Elm St. The house is blue.", 2],
		["He lives on Elm St. Everyone knows him.", 2],
		["I live in the U.S. It is big.", 2],
		["I moved to the U.S. Today I live in Ohio.", 2],
		["The meeting ends at 3 p.m. Bring snacks.", 2],
		["Call me at 9 a.m. Tomorrow works.", 2],
		["We chose option B. However, it failed badly.", 2],
		["He got an A. Sarah got a B. Nobody failed.", 3],
		["Latency dropped to 40 ms. The cache helped a lot.", 2],
		["I did one more rep. Then I stopped for the day.", 2],
		["I have MS. It is hard some days.", 2],
		["My grandfather fought in World War I. He never spoke of it.", 2],
		["The ship was named for Queen Elizabeth I. She launched it.", 2],
		["See Appendix B. It lists every source.", 2],
		["We need a Plan B. The first one failed.", 2],
		["Grade: B. Next year will be better.", 2],
		["She lives on Oak Dr. The house is blue.", 2],
		["She lives on 5th St. Finally, she moved.", 2],
		// and these stay whole
		["E.g. Paris is big.", 1],
		["I.e. it works.", 1],
		["Then Dr. Smith arrived late.", 1],
		["The meeting with Dr. Alvarez ran long.", 1],
		// the second word past a masked list, task or quote marker, or emphasis
		["- [ ] Call Dr. Kelly tomorrow", 1],
		["1. Then Dr. Lee arrived.", 1],
		["> Ask Dr. Nearly about it.", 1],
		["**Then** Dr. Lee arrived.", 1],
		// after a glued dash or slash
		["The CEO—Mr. Smith—resigned.", 1],
		["She thanked her doctor—Dr. Lee—for the care.", 1],
		["Some languages—e.g. Python—are slow.", 1],
		["Dear Mr./Ms. Jones, hello.", 1],
	]) assert.equal(count(text), n, text);
	// A hard-wrapped line that starts with an initial is still the same sentence.
	assert.equal(count("Most readers first meet the genre through the books of\nJ. R. R. Tolkien, whose maps and languages still set\nthe standard that later writers are measured against."), 1);
	assert.equal(count("> It was written by\n> J. R. R. Tolkien in the end."), 1);
	// Runs of joins stay linear (the joined sentence's whole text was re-read per join).
	const started = Date.now();
	sentencesOf("J. ".repeat(50000));
	sentencesOf("Mr. ".repeat(40000));
	assert.ok(Date.now() - started < 3000, "chained joins stay linear");
}

console.log("ok  segment.test.mjs");
