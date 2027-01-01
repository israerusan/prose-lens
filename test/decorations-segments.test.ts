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

// Round 5: an HTML tag or a URL's %20 is markup inside the sentence, not an embed.
{
	for (const src of ["Some <em>very</em> long words here.", "See [the page](https://x.test/a%20b) for more words."]) {
		const pieces = proseSegments({ source: src, masked: maskText(src) }, 0, src.length);
		assert.equal(pieces.length, 1, `${src}: ${JSON.stringify(pieces)}`);
	}
	const comment = "Words %%note%% more words and <!-- c --> the end.";
	assert.equal(proseSegments({ source: comment, masked: maskText(comment) }, 0, comment.length).length, 3, "comments still split");
}

// Round 6: a `$` or backtick inside a link destination or an HTML attribute is not an embed.
{
	for (const src of ["See [the page](https://x.test/$id) for more words.", 'Some <span title="a `b`">long</span> words here.']) {
		const pieces = proseSegments({ source: src, masked: maskText(src) }, 0, src.length);
		assert.equal(pieces.length, 1, `${src}: ${JSON.stringify(pieces)}`);
	}
	const real = "Words `code` and [x](https://y.test) and more.";
	assert.equal(proseSegments({ source: real, masked: maskText(real) }, 0, real.length).length, 2, "a real code span still splits");
}

// Round 7: a quoted attribute holding `>` and `$` is still one tag.
{
	const src = 'Some <span title="a > $x">long</span> words here.';
	assert.equal(proseSegments({ source: src, masked: maskText(src) }, 0, src.length).length, 1);
}

// Round 9: the paint uses the mask's URL zones (bare URLs, nested parens in destinations).
{
	for (const src of ["Query www.graph.test/me?$select=id for the long words here.", "See https://graph.test/me?$select=id for the long words here.", "See [page](https://a.test/a(b)$c) for the long words here."]) {
		assert.equal(proseSegments({ source: src, masked: maskText(src) }, 0, src.length).length, 1, src);
	}
}
