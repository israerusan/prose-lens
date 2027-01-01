/**
 * Sentence and word segmentation over MASKED text (see mask.mjs). Every offset
 * returned is an absolute offset into the original document.
 *
 * Blocks come first, and they matter more than they look. Obsidian users write in
 * two incompatible styles: one long line per paragraph, or hard-wrapped prose. If
 * you split sentences on every newline, hard-wrapped prose shatters into fragments
 * and the grade is nonsense. If you never split on newlines, a bullet list with no
 * terminal punctuation merges into one 200-word "sentence". So: consecutive plain
 * lines are joined into one block (soft wrap), while a list item, a quote, a table
 * row, or a heading is always its own block.
 */

import { countSyllables } from "./syllables.mjs";

/** A word is a run of letters that may contain apostrophes/hyphens inside it. */
const WORD_RE = /[A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’’-][A-Za-zÀ-ÖØ-öø-ÿ]+)*/g;

/** Lines that always stand alone rather than joining the paragraph above them. */
const STANDALONE_LINE = /^\s{0,6}(?:[-*+]\s|\d{1,9}[.)]\s|>|#{1,6}\s|\||\[[ xX]\]\s)/;

/**
 * A list item (or bare task box): it opens a block its continuation lines may join. Any
 * indent: a nested item four or eight spaces deep is still its own item, and capping the
 * indent let it join the item above it as one unpunctuated "sentence". (`[ \t]*` then a
 * literal marker cannot backtrack more than once per line, so this stays linear.)
 */
const LIST_ITEM_LINE = /^[ \t]*(?:[-*+][ \t]|\d{1,9}[.)][ \t]|\[[ xX]\][ \t])/;

/** Blockquote depth of a line and what follows its markers. */
function quoteOf(raw) {
	let i = 0;
	while (i < raw.length && (raw[i] === " " || raw[i] === "\t") && i < 6) i++;
	let depth = 0;
	while (raw[i] === ">") {
		depth++;
		i++;
		while (raw[i] === " " || raw[i] === "\t") i++;
	}
	return { depth, body: depth > 0 ? raw.slice(i) : raw };
}

/**
 * Prose blocks in the document. A block never spans a blank line, and never merges
 * a list item with the line above it.
 *
 * @param {string} text original document
 * @param {string} masked same-length masked text
 * @returns {Array<{from: number, to: number}>}
 */
export function splitBlocks(text, masked) {
	const blocks = [];
	let start = -1;
	let lineFrom = 0;

	const flush = (end) => {
		if (start !== -1 && end > start && masked.slice(start, end).trim() !== "") {
			blocks.push({ from: start, to: end });
		}
		start = -1;
	};

	/** Quote depth of the open block, or -1 when it is not a quote. */
	let blockQuote = -1;

	for (let i = 0; i <= text.length; i++) {
		const atEnd = i === text.length;
		if (!atEnd && text[i] !== "\n") continue;

		const raw = text.slice(lineFrom, i);
		const maskedLine = masked.slice(lineFrom, i);
		const blank = maskedLine.trim() === "";
		const previousEnd = lineFrom > 0 ? lineFrom - 1 : lineFrom;
		const quote = quoteOf(raw);

		if (blank) {
			flush(previousEnd);
		} else if (quote.depth > 0 && /^\[![^\]\n]{1,40}\]/.test(quote.body)) {
			// A callout's first line is its TITLE, a heading: it never joins the body below it.
			flush(previousEnd);
			blocks.push({ from: lineFrom, to: i });
			blockQuote = -1;
		} else if (quote.depth > 0) {
			// Quote lines at one depth are one paragraph: pressing Enter inside a callout used to
			// split every wrapped line into its own "sentence", which shrank the average and hid
			// long sentences. A quoted list item or heading still starts its own block.
			if (start === -1 || blockQuote !== quote.depth || STANDALONE_LINE.test(quote.body)) {
				flush(previousEnd);
				start = lineFrom;
			}
			blockQuote = quote.depth;
		} else if (LIST_ITEM_LINE.test(raw)) {
			// A list item starts a block that its own wrapped lines (indented or lazy) join. Two
			// items never merge: the next item starts the next block.
			flush(previousEnd);
			start = lineFrom;
			blockQuote = -1;
		} else if (STANDALONE_LINE.test(raw)) {
			flush(previousEnd);
			blocks.push({ from: lineFrom, to: i });
		} else if (start === -1) {
			start = lineFrom;
			blockQuote = -1;
		}

		if (atEnd) {
			flush(i);
			break;
		}
		lineFrom = i + 1;
	}
	flush(text.length);

	// A standalone line pushed mid-stream can land out of order relative to a flush.
	blocks.sort((a, b) => a.from - b.from);
	return blocks;
}

/**
 * One ICU segmenter for the whole module, built once.
 *
 * `new Intl.Segmenter()` is an ICU constructor call, and the first version built a fresh
 * one for EVERY block of EVERY analysis — so a 200-paragraph note paid 200 ICU
 * constructions per keystroke. It is stateless; one instance is enough.
 *
 * `undefined` means "not built yet", `null` means "this runtime has no Segmenter, use the
 * regex path" — so a runtime without it is probed once rather than on every block.
 */
let segmenter;

function getSegmenter() {
	if (segmenter !== undefined) return segmenter;
	try {
		segmenter =
			typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
				? new Intl.Segmenter("en", { granularity: "sentence" })
				: null;
	} catch {
		segmenter = null;
	}
	return segmenter;
}

/** Intl.Segmenter when the runtime has it (Obsidian desktop + mobile do), else regex. */
function sentenceSpans(chunk) {
	const seg = getSegmenter();
	if (seg) {
		const spans = [];
		for (const part of seg.segment(chunk)) {
			spans.push({ from: part.index, to: part.index + part.segment.length });
		}
		return joinAbbreviations(chunk, spans);
	}
	return joinAbbreviations(chunk, regexSentenceSpans(chunk));
}

/**
 * Titles before a name, in their title-cased form only: "Mr. Kelly", "Dr. Alvarez". Matched
 * exactly, so "40 ms.", "one more rep." or "I have MS." still end their sentence.
 */
const TITLES = new Set([
	"Mr", "Mrs", "Ms", "Mx", "Dr", "Prof", "Rev", "Hon", "Gen", "Col", "Capt", "Lt", "Sgt", "Gov",
	"Sen", "Rep", "Pres",
]);

/** Lowercase abbreviations that are always followed by more of the sentence. */
const INLINE = new Set(["e.g", "i.e", "vs", "cf", "approx"]);

/** Only before a number: "Fig. 3", "No. 5", "Vol. 2"; "I said no." ends a sentence. */
const NUMBERED = new Set(["Fig", "Figs", "fig", "figs", "No", "Nos", "no", "nos", "Vol", "vol", "Ch", "ch"]);

/**
 * ICU (and the regex fallback) end a sentence at every period before a capital: "Then Mr." /
 * "Kelly walked …", "J." / "R." / "R." / "Tolkien". The grade, sentence lengths, long-sentence
 * marks, focus mode and the rhythm map all counted those pieces as sentences. A span is joined
 * to the next only when its ending is surely no sentence end (see endsInAbbreviation); anything
 * ambiguous keeps ICU's split, since a false join hides a whole sentence boundary (and the
 * adverb rule then reads the next sentence's "Finally" as a name).
 *
 * Only the joined sentence's last characters are checked: the whole of it, re-read per join,
 * made a paragraph of "J. J. J. …" quadratic (44 s for 160k characters).
 */
function joinAbbreviations(chunk, spans) {
	const joined = [];
	for (const span of spans) {
		const last = joined[joined.length - 1];
		if (last && endsInAbbreviation(chunk.slice(Math.max(last.from, last.to - 80), last.to), chunk.slice(span.from, Math.min(span.to, span.from + 40)))) {
			last.to = span.to;
		} else joined.push({ ...span });
	}
	return joined;
}

/**
 * Whether `sentence` ends in a period that is surely not a sentence end, given the start of
 * the `next` one. Joined: a title ("Mr."), an inline abbreviation ("e.g."), "Fig."/"No." before
 * a number, "St."/"Mt."/"Ft." before a capitalised name and not after one ("at St. Paul's", not
 * "Elm St. The house"), and an initial that starts its sentence, follows a capitalised word, or
 * comes before another initial ("J. R. R. Tolkien", "George R. R. Martin", "met J. R. R. …").
 * Left split, as accepted misses: "The U.S. Army", "Old St. Paul", "I met J. Tolkien", and
 * "Type A. Then" (joined).
 */
function endsInAbbreviation(sentence, next) {
	const m = /(?:^|[\s(["'“‘])([A-Za-z]+(?:\.[A-Za-z]+)*)\.\s*$/.exec(sentence);
	if (!m) return false;
	const word = m[1];
	const before = sentence.slice(0, m.index + m[0].indexOf(word)).trimEnd();
	const prev = /(\S+)$/.exec(before)?.[1];
	const nextWord = /^\s*(\S+)/.exec(next)?.[1] ?? "";
	if (word.length === 1) {
		if (word < "A" || word > "Z") return false;
		if (prev === undefined || /^[A-Z]/.test(prev)) return true;
		return /^[A-Z]\.$/.test(nextWord);
	}
	if (TITLES.has(word) || INLINE.has(word)) return true;
	if (NUMBERED.has(word)) return /^\d/.test(nextWord);
	if (word === "St" || word === "Mt" || word === "Ft") {
		return (prev === undefined || !/^[A-Z]/.test(prev)) && /^[A-Z]/.test(nextWord);
	}
	return false;
}

/** Fallback splitter: terminal punctuation followed by whitespace. */
function regexSentenceSpans(chunk) {
	const spans = [];
	let from = 0;
	const re = /[.!?]+(?=\s|$)/g;
	let m;
	while ((m = re.exec(chunk)) !== null) {
		const to = m.index + m[0].length;
		spans.push({ from, to });
		from = to;
	}
	if (from < chunk.length) spans.push({ from, to: chunk.length });
	return spans;
}

/**
 * Every prose sentence in the document, with absolute offsets and word/syllable
 * counts. Whitespace-only sentences (all-masked regions) are dropped.
 *
 * @param {string} text
 * @param {string} masked
 * @returns {Array<{from: number, to: number, text: string, words: number, syllables: number}>}
 */
export function segmentSentences(text, masked) {
	const sentences = [];
	for (const block of splitBlocks(text, masked)) {
		// Newlines become spaces INSIDE a block before segmenting. Intl.Segmenter follows
		// UAX #29, where a hard line break terminates a sentence — which would shatter every
		// hard-wrapped paragraph into one "sentence" per line and make the grade meaningless
		// for anyone who wraps at 80 columns. Blocks already guarantee we never merge across
		// a blank line or a list item, so within a block a newline is just a space. Same
		// length, so every offset still lands exactly where it did.
		const chunk = masked.slice(block.from, block.to).replace(/\n/g, " ");
		for (const span of sentenceSpans(chunk)) {
			const absFrom = block.from + span.from;
			const absTo = block.from + span.to;
			const slice = masked.slice(absFrom, absTo);
			if (slice.trim() === "") continue;

			// Tighten to the first/last non-space so a sentence never starts on padding
			// left behind by a masked span.
			let from = absFrom;
			let to = absTo;
			while (from < to && /\s/.test(masked[from])) from++;
			while (to > from && /\s/.test(masked[to - 1])) to--;
			if (to <= from) continue;

			const tightened = masked.slice(from, to);
			const wordList = words(masked, from, to);
			// A wordless fragment ("2024.", a stray "!", leftover punctuation) is not a sentence
			// a reader reads. Counting it dragged the average sentence length — and with it the
			// grade — down, and drew a zero-length bar in the rhythm map.
			if (wordList.length === 0) continue;
			let syllables = 0;
			for (const word of wordList) syllables += countSyllables(word.text);
			sentences.push({ from, to, text: tightened, words: wordList.length, syllables });
		}
	}
	return sentences;
}

/**
 * Words inside [from, to) of the masked text, with absolute offsets.
 *
 * @param {string} masked
 * @param {number} from
 * @param {number} to
 * @returns {Array<{from: number, to: number, text: string}>}
 */
export function words(masked, from, to) {
	const slice = masked.slice(from, to);
	const found = [];
	WORD_RE.lastIndex = 0;
	let m;
	while ((m = WORD_RE.exec(slice)) !== null) {
		found.push({ from: from + m.index, to: from + m.index + m[0].length, text: m[0] });
	}
	return found;
}
