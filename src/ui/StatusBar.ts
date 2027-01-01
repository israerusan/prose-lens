import type { Analysis } from "../core/types.d.mts";
import { easeLabel } from "../core/readability.mjs";
import type { SkipReason } from "../editor/proseLensExtension";

/**
 * The reading grade in the status bar. Owns its own element and its own emptiness rules, so
 * main.ts does not have to know them: a disabled grade hides the item, a note with nothing to
 * grade shows "Prose" (it is still the way to the panel), a paused or oversized note says so.
 *
 * Note for anyone reading this on mobile: Obsidian has no status bar there
 * (`addStatusBarItem` is documented "Not available on mobile"), so none of this renders and
 * the panel is the only home for the grade.
 */
export class StatusBar {
	constructor(private el: HTMLElement) {
		this.el.addClass("pl-status");
	}

	/** The status-bar element, so the plugin can register its click handler on it. */
	get element(): HTMLElement {
		return this.el;
	}

	render(analysis: Analysis | null, enabled: boolean, skipped: SkipReason | null = null): void {
		this.el.empty();
		this.el.removeAttribute("aria-label");
		// Turned off means gone, not a blank padded slot that still shows a tooltip on hover.
		this.el.toggle(enabled);
		if (!enabled) return;

		// Saying nothing is what made a skipped note look like a broken plugin. It costs one
		// short string to say the plugin is working and chose not to run.
		if (skipped) {
			// One word per state, the command's own: "paused" is what the user did, "too long" is
			// what the size limit did. The size case used to say "paused" too, so "resume" muted it.
			this.el.setText(skipped.reason === "muted" ? "Prose paused" : "Note too long");
			// aria-label only: Obsidian draws its tooltip from it, and a native title on top
			// showed the same text twice.
			this.el.removeAttribute("title");
			this.el.setAttr("aria-label", `${describeSkip(skipped)} Click to open the prose panel.`);
			return;
		}
		if (!analysis || analysis.stats.words === 0) {
			// Still the one mouse-discoverable route to the panel, so never an empty, invisible
			// click target: a short word, with the same tooltip as everywhere else.
			this.el.setText("Prose");
			this.el.setAttr("aria-label", "Prose Lens: no prose to grade in this note yet. Click to open the prose panel.");
			return;
		}

		const { grade, flesch, words } = analysis.stats;
		this.el.setText(`Grade ${grade.toFixed(1)} · ${easeLabel(flesch)}`);
		// "Grade 7.7" is a number with no scale, no direction and no target to anyone who has
		// not met Flesch–Kincaid. One sentence turns it into something actionable.
		const explained =
			`${words.toLocaleString()} words · Flesch–Kincaid grade ${grade.toFixed(1)} — ` +
			`the US school grade needed to read this note; most web writing lands 6–9. ` +
			`Reading ease ${flesch.toFixed(0)} (${easeLabel(flesch)}).`;
		this.el.removeAttribute("title");
		this.el.setAttr("aria-label", `${explained} Click to open the prose panel.`);
	}
}

/** One plain sentence explaining why a note has no marks. Shared by the panel. */
export function describeSkip(skipped: SkipReason): string {
	if (skipped.reason === "muted") {
		return "Analysis is paused for this note: no marks, grade or focus mode. Run “Pause or resume analysis in this note” to resume.";
	}
	return (
		`This note is too large for live analysis ` +
		`(${skipped.chars.toLocaleString()} characters, limit ${skipped.limit.toLocaleString()}). ` +
		`Raise the limit in settings, under Performance.`
	);
}
