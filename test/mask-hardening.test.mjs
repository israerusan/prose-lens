// Mask fixes from the 2026-12-31 hardening review (Codex round 1). Each case failed before.
import assert from "node:assert/strict";
import { maskText } from "../src/core/mask.mjs";
import { analyze } from "../src/core/ruleEngine.mjs";

const words = (masked) => masked.split(/\s+/).filter(Boolean);
const rules = (doc) => analyze(doc, { isPro: true }).marks.map((mark) => mark.rule);

// Every case keeps the offset invariant.
function mask(text) {
	const out = maskText(text);
	assert.equal(out.length, text.length, "same length");
	for (let i = 0; i < text.length; i++) {
		if (out[i] !== text[i]) assert.equal(out[i], " ", `masked char ${i} is a space`);
		if (text[i] === "\n") assert.equal(out[i], "\n", "newlines survive");
	}
	return out;
}

// --- #2 HTML comments resolve in document order with code spans and math -------------
{
	// A backtick inside the comment used to pair with one in the prose after it.
	const out = mask("<!-- ` --> Clearly visible `word` after.");
	assert.deepEqual(words(out), ["Clearly", "visible", "after."], "the comment is hidden, the prose after it is not");
	assert.ok(rules("<!-- ` --> Clearly visible `word` after.").includes("weasel"), "and the rules see it");

	// A `$` inside a comment cannot open math that swallows the prose after it.
	assert.deepEqual(words(mask("<!-- $x --> Then it was$ fine.")), ["Then", "it", "was$", "fine."]);

	// The other way round: a `<!--` inside a code span is code, not a comment opener.
	assert.deepEqual(words(mask("Type `<!--` to start. Then write prose -->.")), ["Type", "to", "start.", "Then", "write", "prose", "-->."]);

	// An arrow with no comment open is prose.
	assert.deepEqual(words(mask("A --> B")), ["A", "-->", "B"]);

	// An unclosed comment is literal, not the rest of the note.
	assert.ok(mask("<!-- never closed\n\nReal prose here.").includes("Real prose here."));
}

// --- #3 No length cap on comments or display math -------------------------------------
{
	const long = "quietly ".repeat(700); // 5,600 characters
	assert.deepEqual(words(mask(`<!--${long}--> Clearly.`)), ["Clearly."], "a long comment is hidden whole");
	assert.deepEqual(words(mask(`$$${long}$$ Clearly.`)), ["Clearly."], "a long formula is hidden whole");
	assert.equal(rules(`<!--${long}-->\n\nShe ran.`).filter((r) => r === "adverb").length, 0, "no adverb marks from hidden text");

	// Display math across blank lines, and a `%%` inside it is math.
	assert.deepEqual(words(mask("$$\na\n\nb %% c\n$$\nAfter.")), ["After."]);
	// A backtick inside display math cannot open a code span.
	assert.deepEqual(words(mask("$$ `x $$ y ` b")), ["y", "`", "b"]);
}

// --- #4 Indented code inside a blockquote ------------------------------------------------
{
	assert.deepEqual(words(mask("> Quote.\n>\n>     quietly(code)\n")), ["Quote."], "indentation is measured after the quote marker");
	assert.equal(rules("> Intro.\n>\n>     quietly(code)\n").includes("adverb"), false);
	// One space after `>` belongs to the marker: `>    x` (4 spaces) is only 3 columns in.
	assert.deepEqual(words(mask(">    three columns in\n")), ["three", "columns", "in"]);
	// A lazy continuation of a quoted paragraph is still prose.
	assert.deepEqual(words(mask("> A paragraph\n>     continued here\n")), ["A", "paragraph", "continued", "here"]);
	// Nested quotes measure past every marker.
	assert.deepEqual(words(mask("> > Deep.\n> >\n> >     code()\n")), ["Deep."]);
}

// --- #5 Reference links ------------------------------------------------------------------
{
	const doc = 'A [reference][id] here.\n\n[id]: https://example.com "Title"\n';
	assert.deepEqual(words(mask(doc)), ["A", "reference", "here."], "only the visible text survives; the definition is masked whole");
	const analysis = analyze(doc, { isPro: true });
	assert.equal(analysis.stats.sentences, 1, "the definition is not a sentence");
	assert.equal(analysis.stats.words, 3, "and its label is not a word");

	// Collapsed and shortcut references keep their text; labels are case-insensitive.
	assert.deepEqual(words(mask("Use [Id][] and [id].\n\n[ID]: /x\n")), ["Use", "Id", "and", "id", "."]);
	// An undefined label is literal text the reader sees.
	assert.ok(mask("Say [nope] here.").includes("[nope]"));
	// An image by reference is masked whole.
	assert.deepEqual(words(mask("See ![logo].\n\n[logo]: /logo.png\n")), ["See", "."]);
	// A footnote definition is prose, not a link reference.
	assert.ok(mask("Text [^1].\n\n[^1]: A footnote that is prose.\n").includes("A footnote that is prose."));
	// An inline link right after a shortcut-looking label is still an inline link.
	assert.deepEqual(words(mask("Go [there](https://x.y) now.\n\n[there]: /z\n")), ["Go", "there", "now."]);
}

console.log("mask-hardening: ok");
