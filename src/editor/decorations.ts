import { Decoration, type DecorationSet } from "@codemirror/view";
import { urlZones } from "../core/mask.mjs";
import type { Analysis, Mark } from "../core/types.d.mts";
import { rhythm } from "../core/rhythm.mjs";
import type { ProseLensSettings } from "../settings";

/**
 * One CSS class per rule, so a theme can restyle any single mark type.
 *
 * Exported because the panel's legend paints its sample with the very same class. A legend
 * that derives its own colours is a legend that can quietly stop matching the editor.
 */
export const RULE_CLASS: Record<string, string> = {
	adverb: "pl-mark pl-adverb",
	passive: "pl-mark pl-passive",
	hedge: "pl-mark pl-hedge",
	weasel: "pl-mark pl-weasel",
	doubled: "pl-mark pl-doubled",
	cliche: "pl-mark pl-cliche",
	deslop: "pl-mark pl-deslop",
	longSentence: "pl-mark pl-long",
};

const HEAT_CLASS: Record<string, string> = {
	short: "pl-heat pl-heat-short",
	medium: "pl-heat pl-heat-medium",
	long: "pl-heat pl-heat-long",
	veryLong: "pl-heat pl-heat-verylong",
};

function markClass(mark: Mark): string {
	const base = RULE_CLASS[mark.rule] ?? "pl-mark";
	if (mark.rule === "longSentence" && mark.severity === "strong") return `${base} pl-verylong`;
	// A quiet mark is a real mark that has been told to sit down: the modal passive that is
	// everywhere in instructions and checklists. Same information, a fraction of the shout.
	if (mark.severity === "info" && mark.rule === "passive") return `${base} pl-quiet`;
	return base;
}

/** Space, tab, line feed, carriage return: the whitespace the mask keeps as it is. */
function isSpace(code: number): boolean {
	return code === 32 || code === 9 || code === 10 || code === 13;
}

/** The `>` closing the HTML tag at `k`, stepping over quoted attribute values (`title="a > b"`), or -1. */
function tagEnd(source: string, k: number, limit: number): number {
	let quote = 0;
	for (let j = k + 1; j < limit; j++) {
		const c = source.charCodeAt(j);
		if (quote !== 0) {
			if (c === quote) quote = 0;
		} else if (c === 34 || c === 39) quote = c;
		else if (c === 62) return j;
	}
	return -1;
}

/**
 * Whether source[k] starts an embed the paint must split around: a code span, math, or a
 * comment (`%%`, `<!--`). A lone `%` (a URL's `%20`) or `<` (an `<em>` tag) is markup
 * inside the sentence, and splitting there gave it a second "starts here" bar.
 */
function opensEmbed(source: string, k: number): boolean {
	const code = source.charCodeAt(k);
	if (code === 96 || code === 36) return true;
	if (code === 37) return source.charCodeAt(k + 1) === 37;
	return code === 60 && source.startsWith("<!--", k);
}

/**
 * The parts of [from, to) that are prose, for a paint that spans a whole sentence: split around
 * each inline code span, math and inline comment inside it, and nowhere else. Bold, italics,
 * links and tags are masked too, but they are part of the sentence; splitting at them gave one
 * sentence a "starts here" bar before every emphasised word. One logical sentence, one count,
 * several painted pieces. Linear in the range.
 */
/** urlZones for the analysed text, computed once per text: proseSegments runs per sentence. */
let zoneCache: { source: string; zones: Uint8Array } | null = null;
function zonesFor(source: string): Uint8Array {
	if (zoneCache?.source !== source) zoneCache = { source, zones: urlZones(source) };
	return zoneCache.zones;
}

export function proseSegments(analysis: Pick<Analysis, "masked" | "source">, from: number, to: number): Array<[number, number]> {
	const { masked, source } = analysis;
	const zones = zonesFor(source);
	const hidden = (i: number): boolean => masked.charCodeAt(i) === 32 && !isSpace(source.charCodeAt(i));
	const out: Array<[number, number]> = [];
	let start = from;
	let i = from;
	while (i < to) {
		if (!hidden(i)) {
			i++;
			continue;
		}
		let end = i;
		while (end < to && (hidden(end) || (isSpace(source.charCodeAt(end)) && end + 1 < to && hidden(end + 1)))) end++;
		// Anywhere in the run, not just its first character: **`code`** starts with the bold.
		let embed = false;
		for (let k = i; k < end && !embed; k++) {
			// A URL (the mask's own zones: link destinations and bare URLs) and an HTML tag are
			// markup, whatever they hold: a `$` in `?$select=` or a backtick in a title is not an embed.
			if (zones[k]) continue;
			const skipTo = source.charCodeAt(k) === 60 && !source.startsWith("<!--", k) ? tagEnd(source, k, end) : -1;
			if (skipTo !== -1 && skipTo < end) {
				k = skipTo;
				continue;
			}
			embed = opensEmbed(source, k);
		}
		if (embed) {
			let a = start;
			let b = i;
			while (b > a && isSpace(source.charCodeAt(b - 1))) b--;
			while (a < b && isSpace(source.charCodeAt(a))) a++;
			if (b > a) out.push([a, b]);
			start = end;
		}
		i = end;
	}
	let a = start;
	while (a < to && isSpace(source.charCodeAt(a))) a++;
	if (to > a) out.push([a, to]);
	return out;
}

/**
 * Build the full decoration set for a document.
 *
 * These are built for the WHOLE document, not just the viewport. That is a deliberate
 * call: the expensive step is `analyze()`, which we already run whole-document (the
 * status bar needs a grade for the note, not for the visible slice) and which is
 * debounced and size-capped. A RangeSet of a few thousand marks costs far less to
 * build than the analysis that produced it, and building it once per analysis rather
 * than once per scroll frame keeps scrolling completely free.
 */

export function buildDecorations(analysis: Analysis, settings: ProseLensSettings): DecorationSet {
	const ranges: Array<{ from: number; to: number; value: Decoration }> = [];

	if (settings.sentenceHeat) {
		const bands = rhythm(analysis.sentences, {
			longMin: settings.longSentenceWords,
			veryLongMin: settings.veryLongSentenceWords,
		}).bands;
		analysis.sentences.forEach((sentence, index) => {
			const cls = HEAT_CLASS[bands[index]];
			if (!cls || sentence.to <= sentence.from) return;
			const value = Decoration.mark({ class: cls });
			for (const [from, to] of proseSegments(analysis, sentence.from, sentence.to)) {
				ranges.push({ from, to, value });
			}
		});
	}

	if (settings.marksEnabled) {
		for (const mark of analysis.marks) {
			if (mark.to <= mark.from) continue;
			const value = Decoration.mark({
				class: markClass(mark),
				attributes: { title: mark.message },
			});
			// A long sentence spans whatever sits inside it; its tint must not paint the inline
			// code or math it contains. Word and phrase marks never contain masked text.
			const segments = mark.rule === "longSentence" ? proseSegments(analysis, mark.from, mark.to) : [[mark.from, mark.to]];
			for (const [from, to] of segments) ranges.push({ from, to, value });
		}
	}

	// `true` = let CodeMirror sort. Marks legitimately overlap (an adverb sits inside a
	// long sentence, which sits inside a heat band), and a hand-sorted RangeSetBuilder
	// throws on the first out-of-order insert.
	return Decoration.set(
		ranges.map((range) => range.value.range(range.from, range.to)),
		true
	);
}
