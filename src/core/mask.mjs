/**
 * Offset-preserving Markdown mask.
 *
 * `maskText` returns a string of EXACTLY the same length as its input, where every
 * character that is not prose has been replaced by a space. Every downstream module
 * (segmentation, rules, readability) runs on the masked string, so an offset in the
 * masked text is the same offset in the real document — no coordinate mapping, and no
 * rule can ever fire inside a code fence, a URL, or a math block.
 *
 * This is the thing the existing plugins in this space get wrong: they lint the raw
 * Markdown, so `const passive_result = was_computed(x)` inside a code block gets flagged
 * as passive voice, and a long URL counts as a 40-word sentence.
 *
 * The delimiter scanners below are hand-rolled rather than regex-based, deliberately.
 * Code spans and fences have variable-length delimiters (CommonMark: a run of N
 * backticks is closed only by a run of N backticks), which a regex either gets wrong or
 * gets right at the cost of catastrophic backtracking — and every one of these runs on
 * arbitrary prose on every keystroke.
 *
 * What gets masked:
 *   - YAML frontmatter (only when it opens on line 1)
 *   - fenced code (``` / ~~~, any fence length, INCLUDING inside a blockquote or callout)
 *   - indented code blocks (4 spaces / a tab), when not a list continuation
 *   - inline code spans of any backtick-run length
 *   - math ($$...$$ block and $...$ inline — but not currency)
 *   - HTML comments and tags
 *   - wikilinks and embeds ([[...]], ![[...]]) in full
 *   - Markdown link/image URL parts — the visible [text] survives, the (url) does not
 *   - bare URLs
 *   - tags (#tag), footnote refs ([^1]), block ids (^abc123)
 *   - heading lines in full (a heading is not a prose sentence)
 *   - table rows in full
 *   - leading list/quote markers and emphasis punctuation (the words survive)
 *
 * Each pass only blanks characters; a later pass can never resurrect one. Fenced code is
 * masked FIRST so a `#tag` or a `$x$` inside a code block can never be re-read as prose.
 */

const SPACE = 32;
const NEWLINE = 10;

/** Replace [from,to) with spaces, preserving newlines so line structure survives. */
function blank(chars, from, to) {
	const end = Math.min(to, chars.length);
	for (let i = Math.max(0, from); i < end; i++) {
		if (chars[i] !== NEWLINE) chars[i] = SPACE;
	}
}

/**
 * The buffer as a string. Chunked `fromCharCode`, not `Array#join`: the buffer is UTF-16
 * code units, so this is exact (a lone surrogate survives as itself, which a TextDecoder
 * would replace), and at roughly a millisecond per 300k characters it is cheap enough to run
 * between passes. Joining an array of one-character strings cost ~11ms a time.
 */
function toText(chars) {
	let result = "";
	for (let i = 0; i < chars.length; i += 8192) {
		result += String.fromCharCode.apply(null, chars.subarray(i, i + 8192));
	}
	return result;
}

/**
 * @param {string} text
 * @returns {string} same-length text with every non-prose character blanked
 */
export function maskText(text) {
	if (typeof text !== "string" || text.length === 0) return "";
	// One UTF-16 code unit per slot — the same units JavaScript string offsets count — so the
	// 1:1 offset parity the whole design depends on holds for astral characters too.
	const out = new Uint16Array(text.length);
	for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);

	maskFrontmatter(text, out);
	// Where URLs are, once, from the raw note: both the block pass and the inline pass read a
	// `$` inside one as a character, never as the opening of math.
	const zones = urlZones(text);
	maskFencedCode(text, out, zones);
	maskLineKinds(text, out);

	// Every later pass scans what is LEFT, not the raw note. A `<!--`, a `$$` or a stray
	// backtick inside a code fence used to pair with a delimiter in the prose after it and
	// blank whole paragraphs; once a range is masked, nothing in it may open or close a span.
	// The backslashes that escape a backtick are prose, so they survive into the scan text.
	const passes = [
		maskInlineCode, // and %%comments%%, <!-- comments -->, $$math$$ and $math$: whichever opens first wins
		maskHtml,
		maskWikilinks,
		maskMarkdownLinks,
		maskBareUrls,
		maskTagsAndRefs,
		maskEmphasis,
	];
	for (const pass of passes) pass(toText(out), out, zones);

	return toText(out);
}

/** True when [from, to) of the buffer holds nothing but whitespace — the line is masked. */
function isBlankRange(chars, from, to) {
	for (let i = from; i < to; i++) {
		const code = chars[i];
		if (code !== SPACE && code !== NEWLINE && code !== 9 && code !== 13 && code !== 11 && code !== 12) {
			return false;
		}
	}
	return true;
}

/** Line start/end offsets, for the line-oriented passes. */
function lineRanges(text) {
	const lines = [];
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		if (text[i] === "\n") {
			lines.push({ from: start, to: i });
			start = i + 1;
		}
	}
	lines.push({ from: start, to: text.length });
	return lines;
}

/**
 * Where a line's real content starts, and how deeply it is quoted.
 *
 * Leading whitespace is consumed without a 3-space limit on purpose. CommonMark would
 * call a 4-space-indented ``` an indented code block rather than a fence — but indented
 * code is masked too, so the outcome is identical either way, while insisting on the
 * limit would fail to recognise a fence indented inside a list item, which is how
 * everyone actually writes them.
 *
 * `depth` is the number of blockquote markers. It matters: a fence opened inside a quote
 * must not be closed by an unquoted fence, and vice versa.
 */
function lineContext(raw) {
	let i = 0;
	let depth = 0;
	while (i < raw.length && (raw[i] === " " || raw[i] === "\t")) i++;
	while (raw[i] === ">") {
		depth++;
		i++;
		while (i < raw.length && (raw[i] === " " || raw[i] === "\t")) i++;
	}
	return { start: i, depth };
}

function maskFrontmatter(text, out) {
	if (!text.startsWith("---")) return;
	const firstBreak = text.indexOf("\n");
	if (firstBreak === -1) return;
	if (text.slice(0, firstBreak).trim() !== "---") return;
	const lines = lineRanges(text);
	for (let i = 1; i < lines.length; i++) {
		const line = text.slice(lines[i].from, lines[i].to).trim();
		if (line === "---" || line === "...") {
			blank(out, 0, lines[i].to);
			return;
		}
	}
	// Unterminated frontmatter: mask nothing rather than swallow the whole note.
}

/**
 * Fenced code, honouring the three CommonMark rules that matter here:
 *   - a fence may sit inside a blockquote or a callout (`> ```js`), or inside a list item
 *   - a fence of N markers is closed only by a run of AT LEAST N of the same marker, so a
 *     4-backtick fence is NOT closed by an inner ``` line
 *   - a fence lives inside its container. A ``` inside a blockquote does NOT close a fence
 *     opened outside it — that mistake let a quoted fence terminate an outer block, after
 *     which real prose was linted as code and the actual closer opened a phantom fence
 *     that blanked the rest of the note.
 */
function maskFencedCode(text, out, zones) {
	let open = null; // { char, length, depth, indent }
	/** Content column of the list item the current lines belong to, or -1 outside a list. */
	let itemContent = -1;
	let prevBlank = true;
	const comments = new CommentScanner(text, out, zones);
	const lines = lineRanges(text);

	for (let index = 0; index < lines.length; index++) {
		const { from, to } = lines[index];
		const raw = text.slice(from, to);
		const wasBlank = prevBlank;
		prevBlank = raw.trim() === "";
		const { start, depth } = lineContext(raw);
		let fence = fenceAt(raw, start);

		if (open !== null) {
			// The container that held the fence has ended (the quote stopped, or a list item's
			// indentation did). An unterminated fence must not swallow the remainder of the
			// note — and the line that ended it is re-read below, since it may open a fence.
			// Only the fence's OWN quote markers are stripped: a `>` inside the code is content,
			// and reading it as a quote made "  > literal" look unindented and end the fence.
			const ended =
				raw.trim() !== "" &&
				(depth < open.depth || leadingWidth(quoteBody(raw, open.depth)) < open.indent);
			if (!ended) {
				blank(out, from, to);
				// A closer must be the same marker, at least as long, at the same quote depth,
				// and bare — an info string is only allowed on the opener.
				if (
					fence &&
					fence.char === open.char &&
					fence.length >= open.length &&
					depth === open.depth &&
					raw.slice(start + fence.length).trim() === ""
				) {
					open = null;
				}
				continue;
			}
			open = null;
		}

		// A fence can open on the list item's own line: "- ```js". The marker sits between the
		// quote prefix and the fence, so it is stepped over here; the item's content column
		// becomes the indentation every line of the fence must keep.
		//
		// A task checkbox ("- [ ] ```js") is stepped over too, but it is CONTENT, so it does not
		// move the content column. And an indented opener with no marker ("  ```js" under a
		// list item) is bounded the same way by its own indentation: CommonMark ends a list
		// item's fence when the item ends, and treating it as a root fence let a fence the user
		// had not closed yet blank every paragraph after the list.
		//
		// Only when there IS a list item: a root fence indented with a tab or a few spaces keeps
		// CommonMark's rule — it ends at its closer, however its content lines are indented.
		const own = leadingWidth(quoteBody(raw, depth));
		let indent = fence && itemContent > 0 && own >= itemContent ? itemContent : 0;
		const item = /^(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+/.exec(raw.slice(start));
		if (!fence && item) {
			const task = /^\[[ xX]\][ \t]+/.exec(raw.slice(start + item[0].length));
			fence = fenceAt(raw, start + item[0].length + (task ? task[0].length : 0));
			if (fence) indent = own + item[0].length;
		}
		// Which list item, if any, the next lines belong to: an item sets its content column, and
		// an unindented line that is not an item ends the list.
		if (item) itemContent = own + item[0].length;
		else if (raw.trim() !== "" && own < 2) itemContent = -1;
		if (fence) {
			open = { ...fence, depth, indent };
			blank(out, from, to);
			continue;
		}
		// Not a fence: a comment opened on this line runs, in document order, to its closer, and
		// everything in between is comment text. A fence or a heading-shaped line inside it is not
		// syntax; resolved later, the fence pass opened a fence inside the comment that swallowed
		// the closer and the prose after it, and a heading-shaped closer line was blanked whole.
		// A line that is likely indented code (four columns after a blank, outside a list) is
		// left to the later passes, which know it is code.
		if (wasBlank && own >= 4 && itemContent < 0) continue;
		const end = comments.scan(from + start, to);
		if (end > to) {
			// The spanned lines are skipped, but the list they sit in is tracked through them: it
			// ends only if one of them is an unindented line, as anywhere else. (Resetting on every
			// spanned block made a later item fence a root fence that, still unclosed, hid every
			// paragraph after the list.)
			while (index + 1 < lines.length && lines[index + 1].from <= end) {
				index++;
				if (itemContent < 0) continue;
				const skipped = text.slice(lines[index].from, lines[index].to);
				const body = quoteBody(skipped, lineContext(skipped).depth);
				if (body.trim() !== "" && leadingWidth(body) < 2) itemContent = -1;
			}
			prevBlank = false;
		}
	}
}

/**
 * Finds `%% … %%` and `<!-- … -->` comments and `$$ … $$` math that span lines, for
 * maskFencedCode, and blanks them. A one-line one is stepped over and left to maskInlineCode,
 * which pairs it the same way. Code spans and inline `$…$` math on the line are skipped too:
 * inside them nothing opens (a `<!--` in `$x <!--$` is math, and opening a comment there hid
 * the prose after it), and a `$$` block's lines are never read as fences (a backtick line in
 * display math opened a fence that blanked the rest of the note). Whichever opens first wins,
 * as in maskInlineCode. Each kind's closer is found with one indexOf; once a kind has no closer
 * left, its later openers are literal, so the scan stays linear however many unclosed openers a
 * note holds.
 */
class CommentScanner {
	constructor(text, out, zones) {
		this.text = text;
		this.out = out;
		/** 1 where a link destination or bare URL sits (urlZones). */
		this.zones = zones;
		/** Per backtick-run length: the position from which no closing run of that length exists. */
		this.noCloser = new Map();
		this.dead = { "%%": false, "<!--": false, $$: false };
		/** The last inline-math closer search: {from, end, found}, reused while it still answers. */
		this.dollarMemo = null;
		/** The last paragraph end found: {from, end}, reused for later positions inside it. */
		this.paraMemo = null;
		/** The last blank-line paragraph end found: {from, end}. */
		this.blankMemo = null;
		/** Line starts that open a fence, ascending; found once, on first need. */
		this.fenceLines = null;
	}

	/** Scan [from, to); returns the offset just past the last comment closed (beyond `to` when one spanned lines). */
	scan(from, to) {
		const text = this.text;
		let end = to;
		let i = from;
		let reach = to;
		while (i < end) {
			const char = text[i];
			if (char === "`") {
				let length = 0;
				while (text[i + length] === "`") length++;
				let slashes = 0;
				while (text[i - 1 - slashes] === "\\") slashes++;
				i += length;
				if (slashes % 2 === 1) continue;
				// A code span may run on to later lines of its paragraph (maskInlineCode pairs it
				// there); read on this line only, the `$$` or `<!--` inside it opened math or a
				// comment that hid the prose after the span.
				const close = this.codeCloser(i, this.paragraphEnd(i), length);
				if (close === -1) continue;
				if (close > end) {
					const lineEnd = text.indexOf("\n", close);
					end = lineEnd === -1 ? text.length : lineEnd;
					reach = Math.max(reach, close, to + 1);
				}
				i = close;
				continue;
			}
			if (char === "$") {
				// The same tokens maskInlineCode reads: an escaped or already-masked `$` is text,
				// `$$` is display math, a lone `$` is inline math (currency rules included).
				if (this.out[i] === SPACE || isEscaped(text, i)) {
					i++;
					continue;
				}
				if (this.zones[i]) {
					// Inside a URL: a character, as in maskInlineCode.
					i += text[i + 1] === "$" ? 2 : 1;
					continue;
				}
				if (text[i + 1] === "$") {
					if (this.dead.$$) {
						i += 2;
						continue;
					}
					const at = this.displayCloser(i + 2);
					if (at === -1) {
						this.dead.$$ = true;
						i += 2;
						continue;
					}
					// A `$$` inside prose ("Dinner was $$") does not pair across a fence: the one
					// it found may be code (`echo $$`), and blanking to it swallowed the fence's
					// opener, so its closer opened a fence that hid the rest of the note. A `$$`
					// that starts its line opens a display block, which may hold a backtick line.
					if (at > this.nextFenceLine(i) && !startsLine(text, i)) {
						i += 2;
						continue;
					}
					const stop = at + 2;
					if (stop > end) {
						blank(this.out, i, stop);
						const lineEnd = text.indexOf("\n", stop);
						end = lineEnd === -1 ? text.length : lineEnd;
						reach = stop > to ? Math.max(stop, to + 1) : reach;
					}
					i = stop;
					continue;
				}
				const after = text[i + 1];
				if (after !== undefined && !/[\s\d]/.test(after)) {
					// maskInlineCode's rule: the first `$` that can close, on this line, within 500.
					const close = this.inlineCloser(i + 1, end);
					if (close !== -1 && close - i <= 500) {
						i = close + 1;
						continue;
					}
				}
				i++;
				continue;
			}
			const kind = char === "%" && text[i + 1] === "%" ? "%%" : char === "<" && text.startsWith("<!--", i) ? "<!--" : null;
			if (kind === null || this.dead[kind] || this.out[i] === SPACE) {
				i++;
				continue;
			}
			const closer = kind === "%%" ? "%%" : "-->";
			const at = text.indexOf(closer, i + kind.length);
			if (at === -1) {
				this.dead[kind] = true;
				i += kind.length;
				continue;
			}
			const stop = at + closer.length;
			if (stop > end) {
				// Spans lines: comment text to its closer, then keep scanning the closer's line.
				blank(this.out, i, stop);
				const lineEnd = text.indexOf("\n", stop);
				end = lineEnd === -1 ? text.length : lineEnd;
				reach = stop > to ? Math.max(stop, to + 1) : reach;
			}
			i = stop;
		}
		return reach;
	}

	/**
	 * Where the paragraph holding `from` ends: its next blank line, or a line opening a fence
	 * (a fence interrupts a paragraph, so a code span cannot pair with the fence's backticks),
	 * or the end of the text.
	 */
	paragraphEnd(from) {
		const text = this.text;
		if (this.paraMemo && from >= this.paraMemo.from && from < this.paraMemo.end) return this.paraMemo.end;
		// The blank-line end is memoised on its own: a note with fences but no blank lines has
		// many fence-bounded stretches inside one blank-bounded one, and re-finding it for each
		// was quadratic (7 s on 300k characters).
		if (!this.blankMemo || from < this.blankMemo.from || from >= this.blankMemo.end) {
			let at = text.indexOf("\n", from);
			while (at !== -1 && !isBlankLineBreak(text, at)) at = text.indexOf("\n", at + 1);
			this.blankMemo = { from, end: at === -1 ? text.length : at };
		}
		const end = Math.min(this.blankMemo.end, this.nextFenceLine(from));
		this.paraMemo = { from, end };
		return end;
	}

	/** The start of the first line after `from`'s line that opens a fence, or the text's length. */
	nextFenceLine(from) {
		if (this.fenceLines === null) {
			this.fenceLines = [];
			const text = this.text;
			for (let start = 0; start <= text.length; ) {
				if (opensFenceLine(text, start)) this.fenceLines.push(start);
				const next = text.indexOf("\n", start);
				if (next === -1) break;
				start = next + 1;
			}
		}
		const lines = this.fenceLines;
		let lo = 0;
		let hi = lines.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (lines[mid] <= from) lo = mid + 1;
			else hi = mid;
		}
		return lo < lines.length ? lines[lo] : this.text.length;
	}

	/** The next unescaped `$$` at or after `from`, or -1. */
	displayCloser(from) {
		const text = this.text;
		let at = text.indexOf("$$", from);
		while (at !== -1 && (isEscaped(text, at) || (this.out[at] === SPACE && text[at] !== " "))) {
			// `\$$`: the first `$` is literal, so the pair may start one later.
			at = text.indexOf("$$", at + 1);
		}
		return at;
	}

	/**
	 * The first lone `$` in [from, end) that can close inline math (not escaped, not half of a
	 * `$$`, after a non-space), or -1. `from` is always just past a lone `$`, a token boundary,
	 * so a search from a later opener in the same stretch has the same answer: the memo makes a
	 * line of `$a $b $c …` cost one walk, not one per opener.
	 */
	inlineCloser(from, end) {
		const memo = this.dollarMemo;
		if (memo && memo.end === end && from >= memo.from && (memo.found === -1 || from <= memo.found)) return memo.found;
		const text = this.text;
		let found = -1;
		for (let j = from; j < end; ) {
			if (text[j] !== "$" || (this.out[j] === SPACE && text[j] !== " ")) {
				j++;
				continue;
			}
			if (isEscaped(text, j)) {
				j++;
				continue;
			}
			if (text[j + 1] === "$") {
				j += 2;
				continue;
			}
			if (!/\s/.test(text[j - 1])) {
				found = j;
				break;
			}
			j++;
		}
		this.dollarMemo = { from, end, found };
		return found;
	}

	/** Position just past a run of exactly `length` backticks in [from, end), or -1. */
	codeCloser(from, end, length) {
		const failed = this.noCloser.get(length);
		if (failed !== undefined && from >= failed.from && end <= failed.end) return -1;
		const text = this.text;
		for (let i = from; i < end; ) {
			if (text[i] !== "`") {
				i++;
				continue;
			}
			let run = 0;
			while (text[i + run] === "`") run++;
			if (run === length) return i + run;
			i += run;
		}
		this.noCloser.set(length, { from, end });
		return -1;
	}
}

/**
 * The line with its blockquote prefix removed: each `>` takes at most one following space
 * with it (CommonMark), so the indentation left over is the indentation INSIDE the quote.
 */
function quoteBody(raw, maxDepth = Infinity) {
	let i = 0;
	while (raw[i] === " " || raw[i] === "\t") i++;
	if (raw[i] !== ">" || maxDepth <= 0) return raw;
	let depth = 0;
	while (raw[i] === ">" && depth++ < maxDepth) {
		i++;
		if (raw[i] === " ") i++;
		if (depth >= maxDepth) break;
		let k = i;
		while (raw[k] === " " || raw[k] === "\t") k++;
		if (raw[k] === ">") i = k;
	}
	return raw.slice(i);
}

/** Columns of leading whitespace, a tab counting as four. */
function leadingWidth(raw) {
	let width = 0;
	for (const char of raw) {
		if (char === " ") width++;
		else if (char === "\t") width += 4;
		else break;
	}
	return width;
}

/**
 * The cells of a table row: outer pipes optional, `\|` is an escaped literal pipe.
 */
function tableCells(body) {
	return splitRow(body).cells;
}

/** True when the row has at least one unescaped pipe — i.e. it can be a table row at all. */
function hasPipe(body) {
	return splitRow(body).pipes > 0;
}

/**
 * Split a row on unescaped pipes. A backslash escapes the NEXT character, whatever it is, so
 * `\|` is a literal pipe but `\\|` is a literal backslash followed by a real separator —
 * scanning in pairs gets the parity right without counting backslash runs.
 */
function splitRow(body) {
	const trimmed = body.trim();
	const cells = [];
	let cell = "";
	let pipes = 0;
	let leading = false;
	let trailing = false;
	for (let i = 0; i < trimmed.length; i++) {
		const char = trimmed[i];
		if (char === "\\" && i + 1 < trimmed.length) {
			cell += char + trimmed[i + 1];
			i++;
			continue;
		}
		if (char === "|") {
			pipes++;
			if (i === 0) leading = true;
			if (i === trimmed.length - 1) trailing = true;
			cells.push(cell);
			cell = "";
		} else {
			cell += char;
		}
	}
	cells.push(cell);
	if (leading) cells.shift();
	if (trailing && cells.length > 0) cells.pop();
	return { cells, pipes };
}

/**
 * True when `header` over `delimiter` opens a GFM table: the delimiter row is cells of
 * dashes with optional alignment colons, it has at least one unescaped pipe, and — as GFM
 * requires — it has exactly as many cells as the header. Without the count check, a line
 * of prose that merely contained a pipe was hidden whenever a dash row followed it.
 *
 * Tested per cell, not with one regex over the whole row, so trailing whitespace cannot set
 * two adjacent `[ \t]*` quantifiers backtracking.
 */
function opensTable(header, delimiter) {
	// Both rows need a real (unescaped) pipe; `a \| b` is one cell of prose.
	if (!hasPipe(header) || !hasPipe(delimiter) || !delimiter.includes("-")) return false;
	const delimiterCells = tableCells(delimiter);
	if (delimiterCells.length === 0) return false;
	if (!delimiterCells.every((cell) => /^[ \t]*:?-+:?[ \t]*$/.test(cell))) return false;
	return tableCells(header).length === delimiterCells.length;
}

/** The fence run beginning at `index`, or null. */
function fenceAt(raw, index) {
	const char = raw[index];
	if (char !== "`" && char !== "~") return null;
	let length = 0;
	while (raw[index + length] === char) length++;
	if (length < 3) return null;
	return { char, length };
}

/**
 * Whole-line masks that depend on what the line IS: headings, table rows, indented code.
 * Also blanks the leading marker of list items and blockquotes — the words on the line
 * survive, only the `- `, `> `, `1. ` prefix goes.
 */
function maskLineKinds(text, out) {
	// CommonMark: an indented code block cannot interrupt a paragraph (the indented line is a
	// lazy continuation of it), and inside a list an indented line after a blank is a
	// continuation paragraph of the item, not code. Masking either one blinded every rule to
	// real prose. `prevParagraph` is "the previous line was prose"; `inList` is "we are still
	// inside a list" — it survives blank lines and ends at an unindented non-list line.
	let prevParagraph = false;
	/** First line of the current paragraph, for a setext underline that turns it into a heading. */
	let paragraphStart = -1;
	let paragraphIsListItem = false;
	let paragraphDepth = 0;
	let inList = false;
	/** Content column of the most recent list item, and whether we are in its indented code. */
	let listContent = 2;
	let inListCode = false;
	let prevBlank = true;
	// GFM table rows. A table is recognised by its delimiter row (`--- | :---:`), and the
	// outer pipes are OPTIONAL — `Name | Result` is a valid header. Only checking for a
	// leading `|` let every unpiped table reach the rule engine as prose, cells and all.
	// Keyed on the delimiter row so a lone `|` in an ordinary sentence stays prose.
	let inTable = false;
	const lines = lineRanges(text);
	for (let index = 0; index < lines.length; index++) {
		const { from, to } = lines[index];
		const raw = text.slice(from, to);
		if (raw.trim() === "") {
			prevParagraph = false;
			prevBlank = true;
			inTable = false;
			continue;
		}
		const wasBlank = prevBlank;
		prevBlank = false;
		// Already fully masked (inside a fence)? Leave it.
		if (isBlankRange(out, from, to)) {
			prevParagraph = false;
			continue;
		}

		const context = lineContext(raw);
		const body = raw.slice(context.start);
		// A bare `>` is a blank line inside the quote: it ends the quoted paragraph, so what
		// follows is not a lazy continuation (indented code after it is code).
		if (context.depth > 0 && body.trim() === "") {
			blank(out, from, to);
			prevParagraph = false;
			inTable = false;
			continue;
		}
		const isListItem = /^[ \t]*(?:[-*+]|\d{1,9}[.)])\s/.test(raw);
		if (isListItem) {
			inList = true;
			const item = /^[ \t]*((?:[-*+]|\d{1,9}[.)])[ \t]*)/.exec(raw);
			listContent = leadingWidth(raw) + (item ? item[1].length : 2);
		} else if (wasBlank && !/^(\t| {2,})/.test(raw)) inList = false;

		// Indented code INSIDE a list item: four columns past the item's content, after a blank
		// line (or continuing one). The root rule below cannot apply inside a list — there an
		// indented line is a continuation paragraph — so `obviously(x)` in an indented code
		// block under "- Install it:" used to be marked as prose.
		const indentWidth = leadingWidth(raw);
		if (inList && !isListItem && context.depth === 0) {
			if ((inListCode || (wasBlank && !prevParagraph)) && indentWidth >= listContent + 4) {
				inListCode = true;
				blank(out, from, to);
				continue;
			}
		}
		inListCode = false;

		if (/^#{1,6}\s/.test(body)) {
			blank(out, from, to);
			prevParagraph = false;
			// A heading can never be a lazy list continuation, so an unindented one ends the list.
			if (context.start === 0) inList = false;
			continue;
		}
		if (/^(={2,}|-{3,}|\*{3,}|_{3,})\s*$/.test(body)) {
			blank(out, from, to);
			// Under a paragraph, `===` / `---` is a setext underline: the paragraph above IS the
			// heading, and a heading is not a prose sentence. Only a plain paragraph qualifies —
			// under a list item or across a quote boundary the same line is a thematic break.
			if (
				prevParagraph &&
				paragraphStart >= 0 &&
				!paragraphIsListItem &&
				paragraphDepth === context.depth &&
				/^[=-]/.test(body) &&
				leadingWidth(quoteBody(raw)) <= 3
			) {
				blank(out, lines[paragraphStart].from, from);
			}
			prevParagraph = false;
			continue;
		}
		// A row without a pipe ends the table, as Obsidian renders it (checked in 1.16 reading view:
		// "quickly" and the "next | row" after it are a paragraph), though GFM reads a one-cell row.
		if (inTable && hasPipe(body)) {
			blank(out, from, to);
			continue;
		}
		inTable = false;
		if (body.includes("|") && index + 1 < lines.length) {
			const next = text.slice(lines[index + 1].from, lines[index + 1].to);
			const nextContext = lineContext(next);
			if (nextContext.depth === context.depth && opensTable(body, next.slice(nextContext.start))) {
				inTable = true;
				blank(out, from, to);
				prevParagraph = false;
				continue;
			}
		}
		// A row shape with no delimiter yet — a table being typed, or a broken one — is still
		// cells, not sentences. But a line that merely STARTS with a pipe ("| The report was
		// …") is an ordinary GFM paragraph, and hiding it blinded every rule to real prose.
		if (body.startsWith("|") && splitRow(body).pipes >= 2) {
			blank(out, from, to);
			prevParagraph = false;
			continue;
		}
		// Indented code: 4+ spaces or a tab, and not a list item.
		//
		// The two tests are kept disjoint on purpose. The original wrote the second as
		// /^(\t| {4,})\s*(marker)/ — two greedy quantifiers competing for the SAME run of
		// spaces, which backtracks quadratically: 16,000 leading spaces took 147ms, on
		// every keystroke. `[ \t]+` consumes the run exactly once.
		if (!prevParagraph && !inList && /^(\t| {4,})\S/.test(raw) && !isListItem) {
			blank(out, from, to);
			continue;
		}
		// The same rule inside a blockquote, measured AFTER the quote markers (each `>` takes at
		// most one space with it): `>     quietly(code)` is indented code in the quote. Tested on
		// the raw line it never matched, since the line starts with `>`. A lazy continuation of a
		// paragraph at the same quote depth is still prose.
		if (context.depth > 0 && !(prevParagraph && paragraphDepth === context.depth)) {
			const inner = quoteBody(raw);
			if (leadingWidth(inner) >= 4 && inner.trim() !== "") {
				blank(out, from, to);
				prevParagraph = false;
				continue;
			}
		}
		// A list item, or a change of quote depth, starts a new block even with no blank line in
		// between. Without this, `---` under "Action items / - a / - b" reached back over the
		// bullets as one setext "paragraph" and blanked the lead-in and the whole list.
		const bodyIsItem = /^(?:[-*+]|\d{1,9}[.)])\s/.test(body);
		if (!prevParagraph || isListItem || bodyIsItem || context.depth !== paragraphDepth) {
			paragraphStart = index;
			// Tested on the body too: "> - item" is a list item inside a quote, and the raw-line
			// test above cannot see past the `>`. The surrounding list only counts for an unquoted
			// line: a quote that follows "- buy milk" is its own block, and its setext heading is
			// still a heading.
			paragraphIsListItem = isListItem || bodyIsItem || (inList && context.depth === 0);
			paragraphDepth = context.depth;
		}
		prevParagraph = true;

		const marker = /^\s{0,6}(>\s?|[-*+]\s+|\d{1,9}[.)]\s+|\[[ xX]\]\s+)+/.exec(raw);
		if (marker) blank(out, from, from + marker[0].length);

		// A callout's type marker — `> [!note]`, `> [!tip]-` — is syntax, not prose. Left in,
		// its "!" read as sentence-ending punctuation and split the title into a wordless
		// fragment that counted as a sentence in the grade. The title after it survives.
		if (context.depth > 0) {
			const callout = /^\[![^\]\n]{1,40}\][+-]?/.exec(body);
			if (callout) {
				const start = from + context.start;
				blank(out, start, start + callout[0].length);
			}
		}
	}
}

/**
 * Inline code spans. A run of N backticks opens a span that only a run of exactly N
 * backticks closes (CommonMark). The regex this replaced capped N at 3, so ````x````
 * leaked its contents straight into the rule engine.
 *
 * A span may not cross a blank line (CommonMark), and that is the ONLY bound. An earlier
 * version also capped a span at 1,000 characters, which made any longer valid span — a
 * pasted one-line command, a long regex — read as literal backticks with its contents
 * linted as prose. The cap existed to bound the cost of a paragraph full of unmatched
 * backticks; this version gets that bound structurally instead:
 *
 *   1. One pass collects every backtick run with its length and paragraph number.
 *   2. Runs are grouped by length. An opener's closer is the next run of the same length,
 *      found through a per-length cursor that only ever moves forward.
 *
 * Openers are visited in increasing position, so every cursor is monotonic and the whole
 * match is linear in the document — no input can make it quadratic. A stray backtick
 * ("Press the ` key.") still cannot pair across a paragraph break.
 *
 * Obsidian comments (`%%like this%%`), HTML comments (`<!-- -->`), display math (`$$ … $$`)
 * and inline math (`$x$`) go through the SAME scan, because whichever opens first wins: a
 * backtick or a `$` inside a comment is hidden text, a `%%` or `<!--` inside a code span is
 * code, and a backtick inside `$x ` y$` is math (it used to pair with a later backtick, hide
 * the prose between and expose the code).
 * Masked in separate passes, one always ran first and got the other wrong — "%%was `old%% is
 * `new`" blanked the visible "is" and exposed the comment, and a backtick inside `<!-- -->`
 * paired with one in the prose after it. These three pair in document order and may cross
 * blank lines (a comment or a math block is a block, not a span), with no length cap: the old
 * regexes stopped at 5,000 characters and a longer comment or formula was analysed as prose.
 * Unclosed, each is literal rather than allowed to swallow the rest of the note.
 *
 * Every token has a `key` (the list it is filed in, as a closer) and an opener looks its closer
 * up in `closes` (its own key unless set): a backtick run's length, -1 for `%%`, -3 for `$$`,
 * -5 for `$`. `<!--` is filed under -4, a list nothing looks in, and closes from -2, where
 * only the closer-only `-->` token lives: so a second `<!--` inside a comment is comment text,
 * never its end, and `-->` can never open anything.
 *
 * Inline math keeps the currency rule LaTeX itself uses: `$` opens only before a character
 * that is not whitespace or a digit (`$5` is money, `$x` is math), closes only after one that
 * is not whitespace, and the span stays on one line within 500 characters. "It cost $5 and
 * the report was written for $10" is prose throughout.
 */
function maskInlineCode(text, out, zones) {
	/** @type {Array<{start: number, length: number, paragraph: number, line: number, key: number, closes?: number, opens: boolean, canClose?: boolean, block?: boolean}>} */
	const runs = [];
	let paragraph = 0;
	let line = 0;
	for (let i = 0; i < text.length; ) {
		const char = text[i];
		if (char === "\n") {
			if (isBlankLineBreak(text, i)) paragraph++;
			line++;
			i++;
			continue;
		}
		if (char === "%" && text[i + 1] === "%") {
			runs.push({ start: i, length: 2, paragraph, key: -1, opens: true, block: true });
			i += 2;
			continue;
		}
		if (char === "$" && isEscaped(text, i)) {
			// `\$` is a literal dollar: it neither opens nor closes inline or display math.
			i += 1;
			continue;
		}
		if (char === "$" && text[i + 1] === "$") {
			// In a URL it cannot open display math, but it still closes an open block.
			runs.push({ start: i, length: 2, paragraph, line, key: -3, opens: !zones[i], block: true });
			i += 2;
			continue;
		}
		if (char === "$") {
			const after = text[i + 1];
			const before = text[i - 1];
			runs.push({
				start: i,
				length: 1,
				paragraph,
				line,
				key: -5,
				// In a URL (`?$select=`) a `$` is a character: as an opener it paired with the next
				// math on the line and hid the prose between. It may still close math.
				opens: !zones[i] && after !== undefined && !/[\s\d]/.test(after),
				canClose: before !== undefined && !/\s/.test(before),
			});
			i += 1;
			continue;
		}
		if (char === "<" && text.startsWith("<!--", i)) {
			runs.push({ start: i, length: 4, paragraph, line, key: -4, closes: -2, opens: true, block: true });
			i += 4;
			continue;
		}
		if (char === "-" && text.startsWith("-->", i)) {
			runs.push({ start: i, length: 3, paragraph, line, key: -2, opens: false, block: true });
			i += 3;
			continue;
		}
		if (char !== "`") {
			i++;
			continue;
		}
		let length = 0;
		while (text[i + length] === "`") length++;
		// `\`` is a literal backtick in prose, so an escaped run cannot OPEN a span. It can
		// still close one: backslashes are literal inside code, so `C:\` ends at its backtick.
		let slashes = 0;
		while (text[i - 1 - slashes] === "\\") slashes++;
		runs.push({ start: i, length, paragraph, line, key: length, opens: slashes % 2 === 0 });
		i += length;
	}
	if (runs.length < 2) return;

	/** @type {Map<number, number[]>} run indices, in document order, per key */
	const byKey = new Map();
	runs.forEach((run, index) => {
		const list = byKey.get(run.key);
		if (list) list.push(index);
		else byKey.set(run.key, [index]);
	});
	/** @type {Map<number, number>} next unexamined position in each byKey list */
	const cursor = new Map();
	// For inline math, the position (in the `$` list) of the next `$` that can close, computed
	// once from the end: an opener finds its candidate in O(1), so a line of `$a $b $c …` that
	// never closes costs one look per opener, not a walk over everything after it.
	const dollars = byKey.get(-5) ?? [];
	const nextClosing = new Int32Array(dollars.length + 1).fill(dollars.length);
	for (let j = dollars.length - 1; j >= 0; j--) nextClosing[j] = runs[dollars[j]].canClose ? j : nextClosing[j + 1];

	let consumedUntil = -1;
	for (let index = 0; index < runs.length; index++) {
		const opener = runs[index];
		if (opener.start < consumedUntil || !opener.opens) continue;
		const key = opener.closes ?? opener.key;
		const list = byKey.get(key) ?? [];
		let k = cursor.get(key) ?? 0;
		while (k < list.length && list[k] <= index) k++;
		cursor.set(key, k);
		if (k === list.length) continue;
		let closer = runs[list[k]];
		if (key === -5) {
			// Inline math: the first `$` that can close, on the same line, within 500 characters.
			const j = nextClosing[k];
			if (j === list.length) continue;
			closer = runs[list[j]];
			if (closer.line !== opener.line || closer.start - opener.start > 500) continue;
		}
		// No closer in this paragraph: the backticks are literal text. (A comment or a math
		// block may span paragraphs.)
		if (!opener.block && closer.paragraph !== opener.paragraph) continue;
		blank(out, opener.start, closer.start + closer.length);
		consumedUntil = closer.start + closer.length;
	}
}

/** True when the character at `index` follows an odd run of backslashes. */
function isEscaped(text, index) {
	let slashes = 0;
	while (text[index - 1 - slashes] === "\\") slashes++;
	return slashes % 2 === 1;
}

/**
 * Whether the line starting at `start` opens a fence, where the fence pass would see one: after
 * up to three spaces, blockquote markers, list markers and a task checkbox (`- [ ] ```js`).
 * A hand-written scan, one step per character: the regex it replaces backtracked exponentially
 * on a line of spaced list markers (`- - - - …`), freezing the editor for seconds per analysis.
 */
function opensFenceLine(text, start) {
	let k = start;
	const blank = () => {
		while (text[k] === " " || text[k] === "\t") k++;
	};
	blank();
	while (text[k] === ">") {
		k++;
		blank();
	}
	for (;;) {
		const c = text[k];
		let m = k;
		if (c === "-" || c === "*" || c === "+") m = k + 1;
		else if (c >= "0" && c <= "9") {
			while (m - k < 9 && text[m] >= "0" && text[m] <= "9") m++;
			m = text[m] === "." || text[m] === ")" ? m + 1 : k;
		}
		if (m === k || (text[m] !== " " && text[m] !== "\t")) break;
		k = m;
		blank();
	}
	if (text[k] === "[" && (text[k + 1] === " " || text[k + 1] === "x" || text[k + 1] === "X") && text[k + 2] === "]" && (text[k + 3] === " " || text[k + 3] === "\t")) {
		k += 3;
		blank();
	}
	return fenceAt(text, k) !== null;
}

/**
 * The link after `](`, from `start` (just after the `(`): where its destination ends, and
 * where the whole link ends (after its closing `)`), or -1 when it is no link. Called through
 * linkAt.
 */
function readLink(text, start) {
	const { end: destEnd, depth } = destinationEnd(text, start);
	// `[x](foo(bar "t")`: an unclosed `(` in the destination is no link, whatever follows.
	return { destEnd, end: depth === 0 ? linkTailEnd(text, destEnd) : -1 };
}

/**
 * Where the link destination starting at `start` ends, and the parenthesis depth there
 * (nonzero: an unbalanced `(`): `<…>` on one line, or a run with balanced parentheses at any
 * depth and backslash escapes that never cross a line, up to a space or an unbalanced `)`,
 * with no length cap (a pasted data-URI image is one destination). A backtick or `%%` also
 * ends it; `<` and `>` do not (`[a](?q=a>b)` is a link in Obsidian). Use readLink.
 */
function destinationEnd(text, start) {
	if (text[start] === "<") {
		for (let j = start + 1; j < text.length; j++) {
			const d = text[j];
			// A comment or code boundary ends it too: `%% ](<foo%% $x$ >` must not zone the math.
			if (d === "\n" || d === "<" || d === "`" || (d === "%" && text[j + 1] === "%")) return { end: start, depth: 0 };
			if (d === "\\" && text[j + 1] !== "\n") j++;
			else if (d === ">") return { end: j + 1, depth: 0 };
		}
		return { end: start, depth: 0 };
	}
	let depth = 0;
	let j = start;
	for (; j < text.length; j++) {
		const d = text[j];
		if (d === "\\" && text[j + 1] !== "\n") {
			j++;
			continue;
		}
		if (d === "\n" || d === "\r" || d === " " || d === "\t" || d === "`") break;
		if (d === "%" && text[j + 1] === "%") break;
		if (d === "(") depth++;
		else if (d === ")") {
			if (depth === 0) break;
			depth--;
		}
	}
	return { end: Math.min(j, text.length), depth };
}

/**
 * Where an optional link title and the closing `)` end, from `at` (just after the
 * destination), or -1 when there is no `)` there: spaces, then `"…"`, `'…'` or `(…)` on one
 * line, then spaces and `)`.
 */
function linkTailEnd(text, at) {
	let j = at;
	while (text[j] === " " || text[j] === "\t") j++;
	const open = text[j];
	if (j > at && (open === '"' || open === "'" || open === "(")) {
		const close = open === "(" ? ")" : open;
		let k = j + 1;
		for (; k < text.length && k - j <= 300; k++) {
			const d = text[k];
			if (d === "\n") return -1;
			if (d === "\\" && text[k + 1] !== "\n") k++;
			else if (d === close) break;
		}
		if (text[k] !== close) return -1;
		j = k + 1;
		while (text[j] === " " || text[j] === "\t") j++;
	}
	return text[j] === ")" ? j + 1 : -1;
}

/**
 * A link starting at the `[` at `open`: null when the `[` is escaped, has no closing `]` (see
 * linkScan) or no `(` after it; otherwise the closing `]`, where the destination ends, and where
 * the link ends (after its `)`), or -1 when what follows is no link (readLink).
 */
function linkAt(text, open, close) {
	if (isEscaped(text, open)) return null; // `\[label](x)` is literal text
	const at = close[open];
	if (at === -1 || text[at + 1] !== "(") return null;
	const link = readLink(text, at + 2);
	return { close: at, destEnd: link.destEnd, end: link.end };
}

/**
 * Every link in `text`, in order, as both urlZones and maskMarkdownLinks read them, so the two
 * cannot drift: `onLink(open, link, image)` for each (linkAt's reading; `image` when a `!`
 * precedes it). The walk goes into a link's label, for the links and images inside it (a badge
 * `[![b](i)](u)`), but never into its destination or title: a `[` there is part of a URL, and
 * walking it re-read the rest of the note from every `[x](` nested in one (27 s for 192k
 * characters). An image is stepped over whole, and a failed link past the destination it read.
 */
function walkLinks(text, onLink) {
	const close = linkScan(text);
	// Links whose label the walk is inside: leaving one's label skips its tail.
	const inside = [];
	let i = 0;
	for (;;) {
		let next = text.indexOf("[", i);
		while (inside.length > 0 && (next === -1 || next > inside[inside.length - 1].close)) {
			const outer = inside.pop();
			if (next !== -1 && next < outer.end) next = text.indexOf("[", outer.end);
		}
		if (next === -1) return;
		const link = linkAt(text, next, close);
		if (link === null) {
			i = next + 1;
			continue;
		}
		if (link.end === -1) {
			i = Math.max(next + 1, link.destEnd);
			continue;
		}
		const image = text[next - 1] === "!" && !isEscaped(text, next - 1);
		onLink(next, link, image);
		if (image) {
			i = link.end;
			continue;
		}
		inside.push(link);
		i = next + 1;
	}
}

/**
 * For every `[`, its matching `]` (or -1), paired once by a stack in one linear pass: brackets
 * nest (`[the [v2] spec](…)`, as CommonMark allows, and `[![icon](i.png) Download](guide.pdf)`
 * or a badge `[![b](i)](u)`, whatever the length of the image's URL), escaped ones are text,
 * and a blank line (`\r` counts as blank, as in isBlankLineBreak) closes nothing across it.
 * Link text may wrap across soft line breaks, as Obsidian renders it. Pairing per `[` with a
 * forward scan cost up to a second on a run of brackets.
 */
function linkScan(text) {
	const close = new Int32Array(text.length).fill(-1);
	// Paragraph number of every offset: a code span or comment closes only in its own paragraph.
	const para = new Int32Array(text.length);
	// And line number, for inline math (one line only).
	const line = new Int32Array(text.length);
	for (let i = 0, n = 0, l = 0; i < text.length; i++) {
		para[i] = n;
		line[i] = l;
		if (text[i] === "\n") l++;
		if (text[i] === "\n" && isBlankLineBreak(text, i)) n++;
	}
	const spans = spanCloser(text);
	// The next `$` at or after `from` that can close inline math, or -1; remembered, as every
	// opener before it has the same answer (a run of `$a` costs one search).
	let mathMemo = { from: Infinity, at: -1 };
	const mathCloser = (from) => {
		if (from >= mathMemo.from && (mathMemo.at === -1 || from <= mathMemo.at)) return mathMemo.at;
		let at = -1;
		for (let j = text.indexOf("$", from); j !== -1; j = text.indexOf("$", j + 1)) {
			if (isEscaped(text, j)) continue;
			if (text[j + 1] === "$") {
				j++;
				continue;
			}
			if (!/\s/.test(text[j - 1])) {
				at = j;
				break;
			}
		}
		mathMemo = { from, at };
		return at;
	};
	const open = [];
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		// An escape is never of a line break: `[first\` before a blank line must still end there.
		if (c === "\\" && text[i + 1] !== "\n") {
			i++;
			continue;
		}
		if (c === "\n" && isBlankLineBreak(text, i)) {
			open.length = 0;
			continue;
		}
		// Brackets inside inline code or a comment are text: `[see \`]\` here](…)` is one link.
		if (c === "`" || (c === "%" && text[i + 1] === "%") || (c === "<" && text.startsWith("<!--", i))) {
			const end = spans(i);
			if (end !== -1 && para[end - 1] === para[i]) {
				i = end - 1;
				continue;
			}
			if (c === "`") while (text[i + 1] === "`") i++; // a literal run, whole
			continue;
		}
		// A bare URL in link text, as urlZones reads one (no bracket can be in it): its `$`
		// (`www.example.com/$foo`) is a character, not math that skipped the label's `]`.
		if ((c === "h" || c === "H" || c === "w" || c === "W") && (i === 0 || !/[A-Za-z0-9$]/.test(text[i - 1]))) {
			const head = text.slice(i, i + 8).toLowerCase();
			if (head.startsWith("http://") || head.startsWith("https://") || head.startsWith("www.")) {
				// Not past a `%%` in it: that opens a comment (with its own brackets) whatever precedes
				// it. (bareUrlEnd already stops at `<` and a backtick.)
				const end = bareUrlEnd(text, i);
				const comment = text.slice(i, end).indexOf("%%"); // within the URL only: linear
				i = (comment !== -1 ? i + comment : end) - 1;
				continue;
			}
		}
		// Inline math inside link text is text too: `[range $x \in (0, 1]$ details](…)`. Only
		// there (a `$` outside a label is the math pass's business), by the math pass's rules
		// (maskInlineCode): an opener not before a space or digit, the first closer after it (not
		// after a space), on the same line and within 500 characters.
		if (c === "$" && open.length > 0 && text[i + 1] !== "$" && !/[\s\d]/.test(text[i + 1] ?? " ")) {
			const end = mathCloser(i + 1);
			if (end !== -1 && end - i <= 500 && line[end] === line[i]) {
				i = end;
				continue;
			}
		}
		if (c === "[") open.push(i);
		else if (c === "]" && open.length > 0) {
			close[open.pop()] = i;
			// A link's destination and title are never link text (walkLinks skips them too): a
			// `]` in an image's URL (`[![c](image].png) read](…)`) closed the outer label there.
			// Past a failed destination too, as the walk goes, which also keeps this linear.
			if (text[i + 1] === "(") {
				const { destEnd, end } = readLink(text, i + 2);
				const past = end !== -1 ? end : destEnd;
				if (past > i + 2) i = past - 1;
			}
		}
	}
	return close;
}

/**
 * For linkScan: where the code span (a run of N backticks to the next run of exactly N), the
 * `%%` comment or the `<!-- -->` comment opening at `i` ends, or -1. Each kind remembers its
 * last answer, so a run of openers with one far closer (or none) costs one search, not one each.
 */
function spanCloser(text) {
	const found = new Map();
	const lookup = (key, from, search) => {
		const memo = found.get(key);
		if (memo && from >= memo.from && (memo.at === -1 || from <= memo.at)) return memo.at;
		const at = search(from);
		found.set(key, { from, at });
		return at;
	};
	return (i) => {
		if (text[i] === "%") {
			const at = lookup("%%", i + 2, (from) => text.indexOf("%%", from));
			return at === -1 ? -1 : at + 2;
		}
		if (text[i] === "<") {
			const at = lookup("-->", i + 4, (from) => text.indexOf("-->", from));
			return at === -1 ? -1 : at + 3;
		}
		let n = 0;
		while (text[i + n] === "`") n++;
		const ticks = "`".repeat(n);
		const at = lookup(n, i + n, (from) => {
			let k = text.indexOf(ticks, from);
			while (k !== -1) {
				let start = k;
				while (start > from && text[start - 1] === "`") start--;
				let end = k;
				while (text[end] === "`") end++;
				if (end - start === n) return start;
				k = text.indexOf(ticks, end);
			}
			return -1;
		});
		return at === -1 ? -1 : at + n;
	};
}

/**
 * 1 at every offset inside a parsed link's tail (destination and title, as linkAt reads it)
 * or a bare URL (`http://`, `https://`, `www.`, as bareUrlEnd reads it). Only `$` consults
 * it: every other delimiter inside a URL keeps its meaning, so a comment or formula around one
 * still closes. A link-shaped candidate that is no link (`<!-- ](foo-->`, an unclosed `(`, no
 * label) zones nothing, so a `$` after it keeps its meaning.
 */
export function urlZones(text) {
	const zones = new Uint8Array(text.length);
	// The whole tail, the title too: a `$` in `"About $PATH"` is no math either.
	walkLinks(text, (open, link) => zones.fill(1, link.close + 2, link.end));
	for (let i = 0; i < text.length; i++) {
		if (zones[i]) continue; // a link's tail: done
		const c = text[i];
		// After `_` too: `_https://…_` is an emphasised URL.
		if ((c === "h" || c === "H" || c === "w" || c === "W") && (i === 0 || !/[A-Za-z0-9$]/.test(text[i - 1]))) {
			const head = text.slice(i, i + 8).toLowerCase();
			if (head.startsWith("http://") || head.startsWith("https://") || head.startsWith("www.")) {
				const j = bareUrlEnd(text, i);
				zones.fill(1, i, j);
				i = j - 1;
			}
		}
	}
	return zones;
}

/** Whether only indentation or blockquote markers precede `index` on its line. */
function startsLine(text, index) {
	for (let k = index - 1; k >= 0; k--) {
		const c = text[k];
		if (c === "\n") return true;
		if (c !== " " && c !== "\t" && c !== ">") return false;
	}
	return true;
}

/** True when the newline at `index` is followed by a line that is blank. */
function isBlankLineBreak(text, index) {
	let k = index + 1;
	while (k < text.length && (text[k] === " " || text[k] === "\t" || text[k] === "\r")) k++;
	return k >= text.length || text[k] === "\n";
}

function maskHtml(text, out) {
	// `<!-- … -->` comments are paired in maskInlineCode (document order, no length cap).
	let m;
	// Quoted attribute values are consumed whole, so a `>` inside one (`title="a > b"`) does
	// not end the tag and leak the rest of the attribute into the rule engine as prose. The
	// three alternatives start with disjoint characters, so each position can be matched
	// exactly one way and a tag that never closes fails in linear time. A quoted value may
	// run to 100,000 characters: `<img src="data:image/png;base64,…">` is ordinary in a note,
	// and the old 500-character cap left every such tag, base64 and all, to the rules.
	const tag = /<\/?[A-Za-z][A-Za-z0-9-]{0,40}(\s(?:[^<>"'\n]|"[^"\n]{0,100000}"|'[^'\n]{0,100000}'){0,500})?\/?>/g;
	while ((m = tag.exec(text)) !== null) {
		blank(out, m.index, m.index + m[0].length);
	}
	// Character references that render as punctuation or a space are blanked, never read as a
	// word: counted, "amp", "mdash" and "nbsp" went into the word count and the grade. Glued ones
	// too ("paused&mdash;then", "1990&ndash;2000", "Mr.&nbsp;Smith", "&ldquo;hi&rdquo;"): a space
	// there splits nothing. Kept as typed: an apostrophe inside a word (`don&rsquo;t`, which
	// blanked would be two words), a numeric reference to a letter or digit (`Caf&#233;`) or to
	// sentence punctuation (the mask can only keep or blank a character, and a blanked `&#33;`
	// would hide a sentence end), and letters and unknown names (`&eacute;`, `&chips;`).
	const reference = /&(?:(amp|nbsp|ensp|emsp|thinsp|mdash|ndash|hellip|middot|bull|lt|gt|quot|copy|reg|trade|deg|sect|para|ldquo|rdquo|laquo|raquo)|(apos|lsquo|rsquo)|#([0-9]{1,7})|#[xX]([0-9A-Fa-f]{1,6}));/g;
	const letter = /[\p{L}\p{N}]/u;
	while ((m = reference.exec(text)) !== null) {
		const end = m.index + m[0].length;
		if (m[2] && letter.test(text[m.index - 1] ?? "") && letter.test(text[end] ?? "")) continue;
		if (m[3] !== undefined || m[4] !== undefined) {
			const code = m[3] !== undefined ? Number(m[3]) : parseInt(m[4], 16);
			const char = code <= 0x10ffff ? String.fromCodePoint(code) : "";
			if (letter.test(char) || /[.!?]/.test(char)) continue;
		}
		blank(out, m.index, end);
	}
}

/**
 * [[Note]] and ![[embed]] are masked in full. [[Note|alias]] keeps its ALIAS, exactly as
 * [text](url) keeps its text: the alias is what Live Preview and reading view show, inside
 * the sentence, so masking it hid real words from every rule and from the grade.
 */
function maskWikilinks(text, out) {
	const re = /(!?)\[\[([^\]\n]{0,300})\]\]/g;
	let m;
	while ((m = re.exec(text)) !== null) {
		const start = m.index;
		const end = start + m[0].length;
		const pipe = m[2].indexOf("|");
		if (m[1] === "!" || pipe === -1 || m[2].slice(pipe + 1).trim() === "") {
			blank(out, start, end);
			continue;
		}
		const aliasStart = start + 2 + pipe + 1;
		blank(out, start, aliasStart);
		blank(out, end - 2, end);
	}
}

/**
 * `[text](url)` keeps `text` and masks the brackets and the whole `(url "title")`; an image
 * `![alt](url)` is masked whole, its alt text included. Links are read by linkAt, the same
 * reading urlZones uses, with no length cap on a destination (a pasted data-URI image is one
 * destination, not one 200-syllable word). The walk goes into a link's label, so a badge
 * `[![b](i)](u)` masks its image too, and resumes past a failed destination: re-reading it
 * from every `[a](` inside made a run of them quadratic (43 s for 300k characters).
 */
function maskMarkdownLinks(text, out) {
	walkLinks(text, (open, link, image) => {
		if (image) {
			blank(out, open - 1, link.end); // alt text is not prose the reader reads
			return;
		}
		blank(out, open, open + 1);
		blank(out, link.close, link.end);
	});
	maskReferenceLinks(text, out);
}

/** A reference label as CommonMark matches it: case-insensitive, runs of whitespace as one. */
function normalizeLabel(label) {
	return label.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Reference-style links. A definition line (`[id]: https://… "Title"`) is not prose at all and
 * is masked whole; left in, its label counted as words and the line as an extra sentence. In
 * the text, `[text][id]`, `[id][]` and `[id]` keep only the visible text, as `[text](url)`
 * does. A reference only counts when its label is defined: an undefined `[like this]` is
 * literal text the reader sees, brackets and all. Footnotes (`[^1]`) are not references.
 *
 * A definition cannot interrupt a paragraph (CommonMark): "Prose before" followed directly by
 * "[id]: https://…" is one paragraph, both lines visible, and `id` defines nothing. So a
 * definition counts only at the start of the note or under a line that is blank by now: a
 * blank line, a heading, a fence, a table or frontmatter (all masked by earlier passes), or
 * another definition (masked just above, as the scan runs top to bottom).
 */
function maskReferenceLinks(text, out) {
	const labels = new Set();
	// One destination token (or <…>), then at most a quoted or parenthesised title, then the end
	// of the line: `[Update]: the server was moved` is a line of prose, not a definition.
	// CommonMark lets the destination follow on the next line (`[id]:` then `  https://…`), and
	// the title follow the destination's line; either spelled out here, one line break each.
	const definition = /^[ ]{0,3}\[([^\]\n^][^\]\n]{0,299})\]:[ \t]*(?:\n[ \t]*)?(?:<[^>\n]*>|\S+)(?:(?:[ \t]+|[ \t]*\n[ \t]*)(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*$/gm;
	let m;
	while ((m = definition.exec(text)) !== null) {
		if (m.index > 0) {
			const prevEnd = m.index - 1; // the newline ending the line above
			const prevStart = text.lastIndexOf("\n", prevEnd - 1) + 1;
			if (!isBlankRange(out, prevStart, prevEnd)) continue;
		}
		labels.add(normalizeLabel(m[1]));
		blank(out, m.index, m.index + m[0].length);
	}
	if (labels.size === 0) return;

	// Full `[text][id]` and collapsed `[id][]`.
	const full = /(!?)\[([^\]\n]{1,300})\]\[([^\]\n]{0,300})\]/g;
	while ((m = full.exec(text)) !== null) {
		const label = normalizeLabel(m[3] === "" ? m[2] : m[3]);
		if (!labels.has(label)) continue;
		// `\![text][id]`: the `!` is escaped, so a literal one before an ordinary link.
		const literalBang = m[1] === "!" && isEscaped(text, m.index);
		const start = literalBang ? m.index + 1 : m.index;
		const end = m.index + m[0].length;
		if (m[1] === "!" && !literalBang) {
			blank(out, start, end); // an image's alt text is not prose the reader reads
			continue;
		}
		const textStart = start + 1;
		blank(out, start, textStart);
		blank(out, textStart + m[2].length, end);
	}

	// Shortcut `[id]`: not followed by `[`, `(` or `:` (the forms above, inline links and
	// definitions), and not a footnote.
	const shortcut = /(!?)\[([^\]\n^[][^\]\n[]{0,299})\](?![[(:])/g;
	while ((m = shortcut.exec(text)) !== null) {
		if (!labels.has(normalizeLabel(m[2]))) continue;
		const literalBang = m[1] === "!" && isEscaped(text, m.index);
		const start = literalBang ? m.index + 1 : m.index;
		const end = m.index + m[0].length;
		if (m[1] === "!" && !literalBang) {
			blank(out, start, end);
			continue;
		}
		blank(out, start, start + 1);
		blank(out, end - 1, end);
	}
}

function maskBareUrls(text, out) {
	// After `_` too, as in urlZones: `_https://…_` is an emphasised URL.
	const re = /(?<![A-Za-z0-9$])(?:https?:\/\/|www\.)/gi;
	let m;
	while ((m = re.exec(text)) !== null) {
		const end = bareUrlEnd(text, m.index);
		blank(out, m.index, end);
		re.lastIndex = Math.max(end, m.index + 1);
	}
}

/**
 * Where the bare URL at `start` ends, as a GFM autolink does: at a space or `<`/`>`, and at
 * a `)` only when it is not balanced inside the URL (`…/wiki/Mercury_(planet)` is one link),
 * then without trailing punctuation: "Read https://example.com/docs. This was…" otherwise lost
 * its full stop and two sentences merged into one. The one extent rule for the mask and urlZones.
 */
function bareUrlEnd(text, start) {
	let depth = 0;
	let j = start;
	for (; j < text.length; j++) {
		const c = text[j];
		if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "<" || c === ">" || c === "[" || c === "]" || c === "`") break;
		if (c === "(") depth++;
		else if (c === ")") {
			if (depth === 0) break;
			depth--;
		}
	}
	while (j > start + 1 && /[.,:;!?'"*_~]/.test(text[j - 1])) j--;
	return j;
}

function maskTagsAndRefs(text, out) {
	// #tag / #nested/tag — must start at a boundary so "C#" and "issue #3" don't match.
	const tag = /(^|[\s([{])#[A-Za-zÀ-ɏ][\wÀ-ɏ/-]{0,80}/g;
	let m;
	while ((m = tag.exec(text)) !== null) {
		blank(out, m.index + m[1].length, m.index + m[0].length);
	}
	const footnote = /\[\^[^\]\n]{0,60}\]/g;
	while ((m = footnote.exec(text)) !== null) {
		blank(out, m.index, m.index + m[0].length);
	}
	const blockId = /\s\^[A-Za-z0-9-]{1,40}\s*$/gm;
	while ((m = blockId.exec(text)) !== null) {
		blank(out, m.index, m.index + m[0].length);
	}
}

/**
 * Emphasis and highlight punctuation only — the words inside survive. Without this,
 * "**obviously**" tokenizes as "obviously" glued to asterisks and never matches a list.
 */
function maskEmphasis(text, out) {
	const re = /(\*{1,3}|_{1,3}|={2}|~{2})/g;
	let m;
	while ((m = re.exec(text)) !== null) {
		// Don't blank an underscore inside a word (snake_case).
		const before = text[m.index - 1] ?? " ";
		const after = text[m.index + m[0].length] ?? " ";
		if (m[0][0] === "_" && /\w/.test(before) && /\w/.test(after)) continue;
		blank(out, m.index, m.index + m[0].length);
	}
}
