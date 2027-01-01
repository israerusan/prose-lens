// Sentence-level paints (heat, long sentences) skip the inline code and math inside them.
import assert from "node:assert/strict";
import { proseSegments } from "../src/editor/decorations";
import { maskText } from "../src/core/mask.mjs";

const source = "Run the `npm install` step now.";
const masked = "Run the               step now.";
assert.equal(masked.length, source.length);
const pieces = proseSegments({ source, masked }, 0, source.length).map(([a, b]) => source.slice(a, b));
assert.deepEqual(pieces, ["Run the", "step now."], "the code span is not painted");
assert.deepEqual(
	proseSegments({ source: "Plain prose here.", masked: "Plain prose here." }, 0, 17),
	[[0, 17]],
	"an ordinary sentence is one piece"
);
console.log("decorations-segments: ok");

// Only embeds split a sentence: bold, italics, links and tags are part of it (round 3: one
// sentence showed a "starts here" bar before every emphasised word).
{
	const src = "A **really important** point with _one_ [[Linked Note]] and #tag here.";
	const masked = maskText(src);
	assert.deepEqual(proseSegments({ source: src, masked }, 0, src.length), [[0, src.length]], "one piece");
	const withCode = "Before `code` and **bold** after.";
	const pieces = proseSegments({ source: withCode, masked: maskText(withCode) }, 0, withCode.length).map(([a, b]) => withCode.slice(a, b));
	assert.deepEqual(pieces, ["Before", "and **bold** after."]);
}

// Round 4: code wrapped in bold still splits the sentence paint.
{
	const src = "Words **`code`** here and more.";
	const pieces = proseSegments({ source: src, masked: maskText(src) }, 0, src.length).map(([a, b]) => src.slice(a, b));
	assert.ok(!pieces.some((piece) => piece.includes("code")), JSON.stringify(pieces));
}
