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

// --- Round 2 #1: only `-->` closes an HTML comment -----------------------------------------
{
	// A second `<!--` inside a comment is comment text, not its end.
	assert.deepEqual(words(mask("<!-- hidden <!-- still hidden --> Clearly visible.")), ["Clearly", "visible."]);
	assert.ok(rules("<!-- hidden <!-- still hidden --> Clearly visible.").includes("weasel"));
	// Several nested openers, one closer: all hidden, prose after it visible.
	assert.deepEqual(words(mask("<!-- a <!-- b <!-- c --> after")), ["after"]);
	// Unclosed even with a nested opener: literal.
	assert.ok(mask("<!-- a <!-- b\n\nReal prose.").includes("Real prose."));
}

// --- Round 2 #2: inline math in the same document-order scan ------------------------------
{
	// A backtick inside inline math is math; it used to pair with a later one, hide the prose
	// between and expose the code.
	const doc = "$x ` y$ Clearly visible `code` after.";
	assert.deepEqual(words(mask(doc)), ["Clearly", "visible", "after."]);
	assert.ok(rules(doc).includes("weasel"));
	// The other way round: a `$` inside a code span is code.
	assert.deepEqual(words(mask("Run `echo $x` then $y$ done.")), ["Run", "then", "done."]);
	// Currency is prose, exactly as before.
	assert.deepEqual(words(mask("It cost $5 and the report was written for $10.")), ["It", "cost", "$5", "and", "the", "report", "was", "written", "for", "$10."]);
	// Math starting with a digit stays prose (decided).
	assert.ok(mask("$2x + 3$ was solved.").includes("2x + 3"));
	// Inline math does not cross a line, and does not close after whitespace.
	assert.ok(mask("$a\nb$ c").includes("a"), "no closer on the same line: literal");
	assert.deepEqual(words(mask("$a $b c$ d")), ["d"], "the first $ closes at the first $ after non-space");
	// Display math still wins over a single $ inside it.
	assert.deepEqual(words(mask("$$ a $b $$ after")), ["after"]);
}

// --- Round 2 #3: a reference definition cannot interrupt a paragraph ----------------------
{
	// Directly under prose, the line is part of that paragraph: visible, and it defines nothing.
	const doc = "Prose before\n[id]: https://example.com\n\nA [link][id] here.";
	const out = mask(doc);
	assert.ok(out.includes("[id]:"), "the would-be definition stays visible prose");
	assert.ok(out.includes("[link][id]"), "and the label is undefined, so the reference is literal");
	// After a blank line, a heading, or another definition, it is a definition.
	assert.deepEqual(words(mask("Text.\n\n[a]: /x\n[b]: /y\n\n[one][a] [two][b]")), ["Text.", "one", "two"]);
	assert.deepEqual(words(mask("# Title\n[a]: /x\nSee [it][a].")), ["See", "it", "."]);
	assert.deepEqual(words(mask("[a]: /x\nSee [a].")), ["See", "a", "."], "at the start of the note");
	// Inside a quote, under a quoted paragraph line: still a paragraph continuation.
	assert.ok(mask("> Quoted prose\n> [a]: /x\n").includes("[a]:"));
}


// Round 2 (Claude #4): a line that merely starts with `[Label]:` is prose, not a definition.
{
	const line = "[Edit]: the server was moved yesterday by the team.";
	assert.ok(words(maskText(line)).includes("moved"), "prose after the colon is not a link destination");
	assert.ok(rules(line).includes("passive"), "so its passive is still marked");
	for (const def of ["[id]: https://example.com", '[id]: https://example.com "Title"', "[id]: <a b.md> (Title)", "[id]: ./notes/a.md 'T'"]) {
		assert.equal(maskText(def).trim(), "", def);
	}
}

// Round 3 (Codex #1): syntax inside a block comment is comment text. A fence, a heading-shaped
// line or a setext underline inside `%% … %%` or `<!-- … -->` no longer swallows the closer.
{
	const visible = (doc) => words(maskText(doc));
	for (const doc of [
		"%% hidden\n```\n%%\nProse was quickly written.",
		"<!-- hidden\n```\n-->\nProse was quickly written.",
		"%% hidden\n# %%\nProse was quickly written.",
		"%%\nhidden\n===\n%%\nProse was quickly written.",
		"%% hidden\n| a | b |\n|---|---|\n%%\nProse was quickly written.",
	]) {
		assert.deepEqual(visible(doc), ["Prose", "was", "quickly", "written."], JSON.stringify(doc));
		assert.equal(maskText(doc).length, doc.length);
	}
	// What follows the closer on its line is prose; a second comment on that line still hides.
	assert.deepEqual(visible("%% a\nb %% seen %% not seen %% too"), ["seen", "too"]);
	// A fence before the comment still wins: a `%%` inside code is code, not an opener.
	assert.deepEqual(visible("```\n%%\n```\nProse here. %% x %% end"), ["Prose", "here.", "end"]);
	// A `%%` inside an inline code span does not open a comment across lines.
	assert.deepEqual(visible("Use `%%` to comment.\nNext line here.\n%% real %%"), ["Use", "to", "comment.", "Next", "line", "here."]);
	// Unclosed: literal, and fences after it still work.
	assert.deepEqual(visible("%% never closed\n```\ncode\n```\nProse."), ["%%", "never", "closed", "Prose."]);
}

// Round 3 (Codex #3): an escaped dollar is a literal dollar, in inline and display math.
{
	assert.deepEqual(words(maskText("A \\$x and \\$y were quickly written.")), ["A", "\\$x", "and", "\\$y", "were", "quickly", "written."]);
	assert.deepEqual(words(maskText("\\$$ not math \\$$ visible.")), ["\\$$", "not", "math", "\\$$", "visible."]);
	// An even run of backslashes does not escape: `\\\\$y$` is a backslash, then math.
	assert.deepEqual(words(maskText("A $x$ and \\\\$y$ ok.")), ["A", "and", "\\\\", "ok."]);
	assert.ok(rules("A \\$x and \\$y were quickly written.").includes("passive"), "the words between are marked again");
}

// Round 3 (Codex #4): a definition's destination and title may follow on the next lines.
{
	assert.deepEqual(words(maskText("[read carefully][ref]\n\n[ref]:\n  https://example.com")), ["read", "carefully"]);
	assert.deepEqual(
		words(maskText('[read carefully][ref]\n\n[ref]: https://example.com\n  "Title"\nNext para.')),
		["read", "carefully", "Next", "para."],
		"a title on the next line belongs to the definition"
	);
	// The line after a destination that is not a title is a paragraph of its own.
	assert.deepEqual(words(maskText("[ref]:\n  https://example.com\nNot a title here.\n\n[ref]")), ["Not", "a", "title", "here.", "ref"]);
	// Still not under a paragraph line.
	assert.ok(words(maskText("Prose before\n[ref]:\n  https://example.com")).includes("[ref]:"));
}

// Round 4 (Codex #1): math is resolved in the same document-order pass as fences and comments.
{
	// A comment opener inside inline math is math, not a comment hiding the prose after it.
	assert.deepEqual(words(maskText("$x <!--$ and clearly visible.\n\nMore prose -->")), ["and", "clearly", "visible.", "More", "prose", "-->"]);
	assert.ok(rules("$x <!--$ and the cake was eaten by Sam.\n\nLater -->").includes("passive"), "and its rules still run");
	// A backtick line inside display math is not a fence.
	assert.deepEqual(words(maskText("$$\n```\nx\n$$\nProse was quickly written.")), ["Prose", "was", "quickly", "written."]);
	assert.ok(rules("$$\n```\nx\n$$\nShe walked slowly home.").includes("adverb"), "and the prose after it is marked");
	// A `%%` inside display math does not open a comment; a real one after it still does.
	assert.deepEqual(words(maskText("$$\na %% b\n$$\nVisible words here.\n%% hidden %%")), ["Visible", "words", "here."]);
	// First opener wins the other way round too: math inside a comment is comment text.
	assert.deepEqual(words(maskText("%% $$\n```\n%%\nAfter the comment.")), ["After", "the", "comment."]);
	// Unchanged: currency is not math, an escaped dollar is a dollar, and code is code.
	assert.deepEqual(words(maskText("Pay $5 or $10 <!-- c\n-->after.")), ["Pay", "$5", "or", "$10", "after."]);
	assert.deepEqual(words(maskText("\\$x <!--\\$ hidden\n-->shown")), ["\\$x", "shown"]);
	assert.deepEqual(words(maskText("`$` <!-- c\n-->after.")), ["after."]);
	// An unclosed $$ is literal, and fences after it still work.
	assert.deepEqual(words(maskText("$$ never closed\n```\ncode\n```\nProse.")), ["$$", "never", "closed", "Prose."]);
}

// Round 5: a code span running on to the next line of its paragraph hides its contents from
// the block pass, so a `$$` or `<!--` inside it opens nothing.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	assert.deepEqual(words(maskText("Before `code $$\nmore code` then quickly.\n\nLater $$ done.")), ["Before", "then", "quickly.", "Later", "$$", "done."]);
	assert.deepEqual(words(maskText("Before `code <!--\nmore` then quickly.\n\nLater --> done.")), ["Before", "then", "quickly.", "Later", "-->", "done."]);
	// A blank line ends the paragraph: an unmatched backtick does not reach past it.
	assert.deepEqual(words(maskText("A `tick\n\nB $$ x $$ c")), ["A", "`tick", "B", "c"]);
}

// Round 5 (Claude): block-pass closer searches stop at a line that opens a fence.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	const tickThenFence = "Wrap code in ``` like this:\n```js\nlet x = 1;\n```\nThe rest was quickly said.\n\nAnother paragraph was written by me.";
	const m1 = words(maskText(tickThenFence));
	assert.ok(!m1.includes("let") && !m1.includes("js"), "the fence is code: " + JSON.stringify(m1));
	assert.ok(m1.includes("quickly") && m1.includes("Another"), "the prose after it survives: " + JSON.stringify(m1));
	const loneTick = "Type ` to start:\n```js\nlet a = `b`;\n```\nThen it was quickly done.";
	const m2 = words(maskText(loneTick));
	assert.ok(!m2.includes("let") && m2.includes("quickly"), JSON.stringify(m2));
	const dollarsThenBash = "Dinner was $$ but worth it.\n\n```bash\necho $$\n```\n\nThe next paragraph was quickly written.";
	const m3 = words(maskText(dollarsThenBash));
	assert.ok(m3.includes("Dinner") && m3.includes("worth") && m3.includes("quickly") && !m3.includes("echo"), JSON.stringify(m3));
	// A display block opening its own line may still hold a backtick line (round 4).
	assert.deepEqual(words(maskText("$$\n```\n$$\nThen slowly prose.")), ["Then", "slowly", "prose."]);
}

// Round 6: a fence after a task checkbox bounds a code span like any other fence.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	const m = words(maskText("Press ` key\n- [ ] ```js\n  let v = `value`;\n  ```\nAfter quickly written."));
	assert.ok(!m.includes("value") && !m.includes("`value`;") && m.includes("quickly"), JSON.stringify(m));
}

// Round 6 (Claude): the fence-line test is linear, and a code span wrapped inside a list item
// does not turn a later item fence into a root fence.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	const timed = (label, text, limitMs) => {
		const at = performance.now();
		maskText(text);
		const ms = performance.now() - at;
		assert.ok(ms < limitMs, `${label}: ${ms.toFixed(0)} ms`);
	};
	timed("spaced list markers", "Run `make` now.\n```\n" + ("-   ".repeat(40) + "-\n").repeat(200) + "```\n", 500);
	timed("tabbed markers", "A `b` c.\n" + ("-\t\t\t".repeat(30) + "-\n").repeat(200), 500);
	timed("fences, no blank lines", "a ` b\n```\nx `y`\n```\n".repeat(15000), 1500);
	const m = words(maskText("- Run `npm\n  install` first:\n  ```bash\n  npm i\n\nThe report was written quickly by the team."));
	assert.ok(m.includes("quickly") && m.includes("team."), JSON.stringify(m));
}

// Round 7: a comment spanning lines inside a list item keeps the list; a `$` in a link
// destination or a bare URL does not pair with later math.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	const inList = words(maskText("- item %% comment\n  still comment %%\n  ```js\n  code\n\nOutside prose quickly."));
	assert.ok(inList.includes("quickly.") && !inList.includes("code"), JSON.stringify(inList));
	const ended = words(maskText("- item %% comment\nstill %%\n  ```js\n  code\n```\nAfter."));
	assert.ok(ended.includes("After."), "a comment that ends the list: the later fence is a root fence and closes " + JSON.stringify(ended));
	const link = words(maskText("See [this](https://example.com/$id) and quickly finish $x$ here."));
	assert.ok(link.includes("quickly") && link.includes("finish") && !link.includes("$x$"), JSON.stringify(link));
	const graph = words(maskText("Filter with [select](https://graph.microsoft.com/v1.0/me?$select=id) and it is really fast, then page with [top](https://graph.microsoft.com/v1.0/me?$top=5)."));
	assert.ok(graph.includes("really") && !graph.some((w) => w.includes("top=5")), JSON.stringify(graph));
	const bare = words(maskText("Call https://g.test/me?$select=id and it is really fast, then https://g.test/me?$top=5 works."));
	assert.ok(bare.includes("really") && bare.includes("works."), JSON.stringify(bare));
}

// Round 8: a `$` in a URL is a character in both passes; every other delimiter in a URL keeps
// its meaning.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	const afterComment = words(maskText("https://a.test/$foo <!-- https://b.test/$bar\n```\nhidden\n-->\nClearly visible prose."));
	assert.ok(afterComment.includes("Clearly") && !afterComment.includes("hidden"), JSON.stringify(afterComment));
	const comment = words(maskText("%% see https://example.com/%% Clearly prose."));
	assert.ok(comment.includes("Clearly") && !comment.includes("see"), JSON.stringify(comment));
	const formula = words(maskText("$x + https://example.com/$ Clearly prose."));
	assert.ok(formula.includes("Clearly") && !formula.includes("x"), JSON.stringify(formula));
	const www = words(maskText("See www.example.com/$select=x then clearly here $y$ after."));
	assert.ok(www.includes("clearly") && www.includes("after."), JSON.stringify(www));
	const parens = words(maskText("[x](https://example.com/a(b)?$id=1) clearly here $y$ after."));
	assert.ok(parens.includes("clearly") && parens.includes("after."), JSON.stringify(parens));
}

// Round 8 (Claude): a URL touching a comment's closer leaves the closer a closer.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	const cases = [
		["Visible one. %%see https://x.test/page%% Visible two.\n\nLater para. %%secret note%% Tail words.", ["two.", "Later", "Tail"], ["secret", "see"]],
		["Shown. <!--https://x.test/a--> Also shown.", ["Shown.", "Also", "shown."], ["<!--"]],
		["<!-- src https://x.test/page--> Visible two.\n\nTail prose. <!-- hidden -->", ["two.", "Tail", "prose."], ["hidden", "src"]],
		["A https://a.test/?$x=1 %% note https://b.test/?$y=2\n```\n%% after words.\n\nSecond paragraph prose here.", ["after", "Second", "here."], ["note"]],
	];
	for (const [src, keep, drop] of cases) {
		const w = words(maskText(src));
		for (const k of keep) assert.ok(w.includes(k), `${JSON.stringify(src)} keeps ${k}: ${JSON.stringify(w)}`);
		for (const x of drop) assert.ok(!w.some((v) => v.includes(x)), `${JSON.stringify(src)} hides ${x}: ${JSON.stringify(w)}`);
	}
}

// Round 9: a `$$` in a URL closes an open display block; a code span ends a destination
// candidate; link destinations balance one level of parentheses.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	const display = words(maskText("$$x+https://example.com/$$ quickly written. $$y$$"));
	assert.ok(display.includes("quickly") && !display.some((w) => w.includes("y$$")), JSON.stringify(display));
	const code = words(maskText("`](foo`$x$ quickly written."));
	assert.ok(code.includes("quickly") && !code.some((w) => w.includes("x")), JSON.stringify(code));
	const nested = words(maskText("[label](foo(bar)quickly) was written."));
	assert.deepEqual(nested, ["label", "was", "written."]);
	assert.deepEqual(words(maskText("[a](b\\)c) d.")), ["a", "d."], "an escaped paren stays in the destination");
}

// Round 9 (Claude): bare URLs keep balanced parentheses; an escape never crosses a line.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	assert.deepEqual(words(maskText("See https://en.wikipedia.org/wiki/Mercury_(planet) for details.")), ["See", "for", "details."]);
	assert.deepEqual(words(maskText("(see https://x.test/a) now.")), ["(see", ")", "now."], "an unbalanced ) ends the URL");
	const win = words(maskText("Path [dir](C:\\Users\\\n$x$ is clearly math."));
	assert.ok(!win.includes("$x$") && win.includes("clearly"), JSON.stringify(win));
}

// Round 10: a `](` in a comment zones nothing after it; escapes inside nested destination
// parens; bare URLs of any length.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	assert.ok(!words(maskText("<!-- ](foo-->$quickly$ text.")).some((w) => w.includes("quickly")));
	assert.deepEqual(words(maskText("[label](foo(bar\\)baz)quickly) text.")), ["label", "text."]);
	const long = "See https://x.test/" + "a".repeat(3000) + "/quickly now.";
	assert.deepEqual(words(maskText(long)), ["See", "now."]);
}

// Round 10 (Claude): one destination reader, no length cap; `_url_`; other title forms.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	const blob = "![](data:image/png;base64," + "QUJD".repeat(400) + ") Then we left.";
	assert.deepEqual(words(maskText(blob)), ["Then", "we", "left."]);
	assert.deepEqual(words(maskText("![Photo of a slowly moving river](https://x.test/" + "a".repeat(600) + ") ok.")), ["ok."]);
	assert.deepEqual(words(maskText("The guide is at _https://docs.test/really/basically_ for now.")).filter((w) => /really|basically/.test(w)), []);
	assert.deepEqual(words(maskText("Go [here](https://x.com/really 'basically') now.")), ["Go", "here", "now."]);
	assert.deepEqual(words(maskText("Go [here](https://x.com/a (basically)) now.")), ["Go", "here", "now."]);
	assert.deepEqual(words(maskText("Go [here](<my notes/really basically.md>) now.")), ["Go", "here", "now."]);
	assert.deepEqual(words(maskText("[a](x(y(z))w) end.")), ["a", "end."]);
	assert.deepEqual(words(maskText("[a](b) and [c](d \"t\") e.")), ["a", "and", "c", "e."]);
}

// Round 10: a run of failed link starts stays linear.
{
	const t0 = performance.now();
	maskText("[a](".repeat(75000));
	maskText("[a](x(".repeat(50000));
	assert.ok(performance.now() - t0 < 2000, "failed link starts must not rescan their destination");
}

// Round 11: angle destinations stop at comment/code boundaries; `<`/`>` in a link's own
// destination; an unclosed `(` is no link.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	assert.ok(!words(maskText("%% ](<foo%% $x$ quickly > later")).some((w) => w.includes("$x$")));
	assert.deepEqual(words(maskText("See [a](https://x.com/?q=a>b) end.")), ["See", "a", "end."]);
	assert.deepEqual(words(maskText("See [a](u<v.md) end.")), ["See", "a", "end."]);
	assert.ok(words(maskText("[x](foo(bar \"title\") end.")).includes("[x](foo(bar"));
}

// Round 12: a destination is zoned exactly when it is masked as a link.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	const odata = words(maskText("Read [the docs](https://api.example.com/items?$filter=price>5&$top=10) before you really start and pay $x$ later."));
	assert.deepEqual(odata, ["Read", "the", "docs", "before", "you", "really", "start", "and", "pay", "later."]);
	const gt = words(maskText("[label](?q=a>b$x) carefully $y$ suddenly."));
	assert.deepEqual(gt, ["label", "carefully", "suddenly."]);
	const disp = words(maskText("[label](?q=a>b$$x) carefully\n\nnext $$y$$ line."));
	assert.ok(disp.includes("carefully") && disp.includes("next") && disp.includes("line."), JSON.stringify(disp));
	const unclosed = words(maskText("[label](foo($quickly$ carefully"));
	assert.ok(!unclosed.some((w) => w.includes("quickly")), JSON.stringify(unclosed));
}

// Round 13: a `](` with no label before it zones nothing.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	assert.ok(!words(maskText("<!-- ](foo-->$quickly$) carefully.")).some((w) => w.includes("quickly")));
	assert.deepEqual(words(maskText("See [a](x?$id=1) then $m$ ok.")), ["See", "a", "then", "ok."]);
}

// Round 13 (Claude): badges, titles with `$`, `]` without `(`, wrapped labels.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	assert.deepEqual(words(maskText("[![Build status is really quickly failing](badge.svg)](docs/build.md) is great.")), ["is", "great."]);
	assert.deepEqual(words(maskText("[![alt](img.png)](rel/path?$top=5) text and $y$ more words here.")), ["text", "and", "more", "words", "here."]);
	const title = words(maskText("See [bash docs](https://gnu.org/bash \"About $PATH\") and you will really learn it quickly. It is $x$ here."));
	assert.deepEqual(title, ["See", "bash", "docs", "and", "you", "will", "really", "learn", "it", "quickly.", "It", "is", "here."]);
	const disp = words(maskText("See [docs](rel.md \"$$ block\") and quickly go.\n\nLater $$x$$ text."));
	assert.deepEqual(disp, ["See", "docs", "and", "quickly", "go.", "Later", "text."]);
	assert.ok(!words(maskText("Pick [one] or](?$q) then quickly $y$ here.")).some((w) => w.includes("$q")));
	assert.deepEqual(words(maskText("[wrapped\nlabel](notes/Some-File.md) end.")), ["wrapped", "label", "end."]);
	assert.deepEqual(words(maskText("[not\n\na label](x) end.")).includes("label](x)"), true);
}

// Round 14: one link reader (linkAt) for both passes: nested brackets, images beside text,
// long inner images, escaped brackets, CRLF blank lines.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	assert.deepEqual(words(maskText("Read [the [v2] spec](docs/spec-finally.md) today.")), ["Read", "the", "[v2]", "spec", "today."]);
	assert.ok(!words(maskText("Read [the [v2] spec](docs/spec-finally.md) today.")).some((w) => w.includes("finally")));
	assert.deepEqual(words(maskText("[![icon](i.png) Download the guide](guide-really-quickly.pdf)")), ["Download", "the", "guide"]);
	assert.deepEqual(words(maskText("[![shot](s.png) ](docs/actually-basically.md) ok.")), ["ok."]);
	assert.deepEqual(words(maskText("[![shot](s.png)\n](docs/setup.md) ok.")), ["ok."]);
	assert.deepEqual(words(maskText("[See ![alt](img)](url?$foo=1) visible prose $x$ after.")), ["See", "visible", "prose", "after."]);
	const big = "[![chart](data:image/png;base64," + "A".repeat(300) + ")](report$v2.md) shows the cost went up by $x$ percent.";
	assert.deepEqual(words(maskText(big)), ["shows", "the", "cost", "went", "up", "by", "percent."]);
	assert.ok(words(maskText("\\[label](really) visible prose.")).some((w) => w.includes("really")), "an escaped [ is literal");
	assert.ok(words(maskText("[a\r\n\r\nb](x.md) end.")).some((w) => w.includes("(x.md)")), "a CRLF blank line ends a label");
	assert.deepEqual(words(maskText("[a\nb\nc](x.md) end.")), ["a", "b", "c", "end."]);
	const t0 = performance.now();
	for (const s of ["[".repeat(300000), "[![".repeat(100000), "[a](".repeat(75000), "[[a]](".repeat(50000), "[\n".repeat(150000)]) maskText(s);
	assert.ok(performance.now() - t0 < 4000, "link starts stay linear");
}

// Round 15: brackets in code or comments inside a label; an escape before a blank line.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	const code = words(maskText("[see `]` here](foo?$select=one) after $x$ quickly."));
	assert.ok(code.includes("after") && code.includes("quickly.") && !code.some((w) => w.includes("select")), JSON.stringify(code));
	const cm = words(maskText("[see %%]%% here](foo?$q=1) after $x$ quickly."));
	assert.ok(cm.includes("after") && !cm.some((w) => w.includes("$q")), JSON.stringify(cm));
	for (const nl of ["\n", "\r\n"]) {
		const esc = words(maskText("[first\\" + nl + nl + "second](url) quickly."));
		assert.ok(esc.some((w) => w.includes("(url)")), JSON.stringify(esc));
	}
	const t0 = performance.now();
	for (const s of ["[`".repeat(150000), "[``a".repeat(75000), "[%%".repeat(100000), "[<!--".repeat(60000)]) maskText(s);
	assert.ok(performance.now() - t0 < 4000, "spans in link scans stay linear");
}

// Round 15 (Claude): a link's destination and title are never walked for links.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	const w = words(maskText("Read [the guide](https://x.com/wiki/![x) and then really check every setting below](https://y.com) twice."));
	assert.ok(w.includes("really") && w.includes("then") && w.includes("below]("), JSON.stringify(w));
	const t2 = words(maskText('Read [the guide](https://x.com/a "Step ![1") and really check it](https://y.com) twice.'));
	assert.ok(t2.includes("really"), JSON.stringify(t2));
	const t0 = performance.now();
	maskText("[a](x".repeat(32000) + ")".repeat(32000));
	maskText("[a [b](x".repeat(20000) + ")".repeat(20000) + "]".repeat(20000));
	assert.ok(performance.now() - t0 < 3000, "nested destinations stay linear");
}

// Round 16: a `]` in math inside link text, or in an image's destination or title inside it.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	for (const src of [
		"[range $x \\in (0, 1]$ details](foo?$select=one) after $x$ quickly.",
		"[![chart](image].png) read this](foo?$select=one) after $x$ quickly.",
		'[![chart](image.png "a ] b") read this](foo?$select=one) after $x$ quickly.',
	]) {
		const w = words(maskText(src));
		assert.ok(w.includes("after") && w.includes("quickly.") && !w.some((x) => x.includes("select")), src + " -> " + JSON.stringify(w));
	}
	// Prices in link text are no math: the closer must not follow a space.
	assert.ok(words(maskText("[$5 or $10 plan](p.md) ok.")).includes("plan"));
	const t0 = performance.now();
	for (const s of ["[$a".repeat(100000), "[$a]$".repeat(60000), "[a](x(".repeat(50000), "[[a](".repeat(60000)]) maskText(s);
	assert.ok(performance.now() - t0 < 4000, "math and tails in the bracket scan stay linear");
}

// Round 17: math inside link text follows the math pass's one-line, 500-character rule.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	const across = words(maskText("[cost $x](destinationquickly)\nnext$ and slowly."));
	assert.ok(!across.some((w) => w.includes("destinationquickly")), JSON.stringify(across));
	const wrapped = words(maskText("[x $y\nz](foo?$select=one) after $x$ quickly."));
	assert.ok(wrapped.includes("after") && !wrapped.some((w) => w.includes("select")), JSON.stringify(wrapped));
	const home = words(maskText("[the $HOME\nvariable](docs/really-basic-setup.md) explained. It costs 5$ now."));
	assert.ok(!home.some((w) => w.includes("really")), JSON.stringify(home));
	const t0 = performance.now();
	maskText("[$a$".repeat(75000));
	assert.ok(performance.now() - t0 < 2000, "math in labels on one long line stays linear");
}

// Round 18: a bare URL's `$` inside link text is no math opener.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	const w = words(maskText("[see www.example.com/$foo](really/$filter=abc) and $x$ clearly after"));
	assert.ok(!w.some((x) => x.includes("really")) && w.includes("and") && w.includes("after"), JSON.stringify(w));
	const t0 = performance.now();
	maskText("[www.".repeat(60000));
	maskText("[a www.x$y](z) ".repeat(20000));
	assert.ok(performance.now() - t0 < 2000, "URLs in link text stay linear");
}

// Round 19: a `%%` inside a bare URL in link text still opens a comment for linkScan.
{
	const words = (s) => s.split(/\s+/).filter(Boolean);
	const w = words(maskText("[see www.example.com/%% hidden ] %% label](target/$filter=bad) and $x$ clearly after"));
	assert.ok(!w.some((x) => x.includes("target")) && w.includes("and") && w.includes("clearly"), JSON.stringify(w));
	const t0 = performance.now();
	maskText("[www.a ".repeat(50000));
	assert.ok(performance.now() - t0 < 2000, "URL comment check stays linear");
}

// Round 22: character references are one rendered character, never a word; an escaped `!`
// before a reference link is a literal, not an image marker; a row without a pipe ends a table
// (Obsidian's reading view renders it, and what follows, as a paragraph).
{
	const refs = "A &amp; B, alpha &mdash; beta &#169; &#x2014;.";
	assert.equal(maskText(refs), refs.replace(/&[^;\s]+;/g, (r) => " ".repeat(r.length)));
	assert.equal(maskText("Tom & Jerry &notaref"), "Tom & Jerry &notaref", "a bare & is left alone");
	assert.ok(/quickly/.test(maskText("Look \\![quickly][id] now.\n\n[id]: https://example.com")), "escaped bang: visible link text");
	assert.ok(!/quickly/.test(maskText("Look ![quickly][id] now.\n\n[id]: https://example.com")), "a real image's alt text is hidden");
	assert.ok(/quickly/.test(maskText("Look \\![quickly] now.\n\n[quickly]: https://example.com")), "shortcut form too");
	assert.ok(!/logo/.test(maskText("See \\\\![the logo][logo] here.\n\n[logo]: https://x.y/logo.png")), "an escaped backslash, then a real image");
	assert.ok(!/logo/.test(maskText("See \\\\![the logo] here.\n\n[the logo]: https://x.y/logo.png")), "shortcut image after an escaped backslash");
	assert.equal(maskText("Caf&eacute; and don&rsquo;t"), "Caf&eacute; and don&rsquo;t", "references inside a word stay");
	// Glued punctuation and space references are blanked too: a space there splits no word.
	for (const glued of ["He paused&mdash;then left.", "It ran 1990&ndash;2000 and then&hellip; stopped.", "Mr.&nbsp;Smith ran 10&nbsp;km.", "She said &ldquo;hello&rdquo; to me.", "&nbsp;&nbsp;Indented text"]) {
		assert.equal(maskText(glued), glued.replace(/&[a-z]+;/g, (r) => " ".repeat(r.length)), glued);
	}
	const numeric = "Caf&#233; said &#73; and hello&#33; Then &#8212; done";
	assert.equal(maskText(numeric), numeric.replace("&#8212;", " ".repeat(7)), "numeric: letters and sentence marks stay, a dash is blanked");
	assert.equal(maskText("fish &chips; here"), "fish &chips; here", "an unknown name is shown as typed");
	const table = maskText("Name | Value\n--- | ---\nquickly\nnext | row");
	assert.ok(/quickly/.test(table) && /next/.test(table), "a pipe-less line ends the table, as Obsidian renders it");
}

console.log("mask-hardening: ok");
