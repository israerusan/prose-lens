// Sentence-level paints (heat, long sentences) skip the inline code and math inside them.
import assert from "node:assert/strict";
import { proseSegments } from "../src/editor/decorations";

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
