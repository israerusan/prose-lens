import { MarkdownView, Plugin, TFile, type WorkspaceLeaf } from "obsidian";
import { EditorView } from "@codemirror/view";
import type { Analysis } from "./core/types.d.mts";
import type { Snapshot } from "./core/delta.d.mts";
import { resolveLicenseTransition } from "./core/licenseTransition.mjs";
import { snapshot } from "./core/delta.mjs";
import { LicenseManager } from "./license/LicenseManager";
import { PRODUCT_NAME } from "./product";
import {
	DEFAULT_SETTINGS,
	analysisOptions,
	analysisSignature,
	editorSignature,
	normalizeSettings,
	isUnder,
	remapPath,
	renamePaths,
	type ProseLensSettings,
} from "./settings";
import { analyze } from "./core/ruleEngine.mjs";
import { ProseLensSettingTab } from "./ui/SettingsTab";
import { proseLensExtension, type EditorHost } from "./editor/proseLensExtension";
import { analysisDriftField, analysisField } from "./editor/state";
import { ProsePanelView, VIEW_TYPE_PROSE_PANEL } from "./ui/ProsePanelView";
import { StatusBar } from "./ui/StatusBar";
import { noticeFocus, noticeMarks, noticeMuted, registerCommands } from "./commands";
import { Notice } from "obsidian";
import { loadSettingsFile, parseExternalSettings, SerialWriter } from "./core/settingsFile.mjs";
import type { SkipReason } from "./editor/proseLensExtension";

/**
 * The note a leaf holds, whether or not that leaf is currently loaded.
 *
 * Since Obsidian 1.7 a backgrounded tab is DEFERRED: its `view` is a `DeferredView`, not a
 * `MarkdownView`. An `instanceof MarkdownView` check therefore reports every background tab
 * as closed — so any `layout-change` (resizing a pane, toggling a sidebar, opening the prose
 * panel) evicted the delta baseline of every note the user was not looking at, and "Since
 * you opened this note" quietly came to mean "since you last came back to it".
 *
 * The view state carries the path either way, and it works on older releases too, which
 * `leaf.isDeferred` does not.
 */
function pathForLeaf(leaf: WorkspaceLeaf): string | null {
	const view = leaf.view;
	if (view instanceof MarkdownView && view.file) return view.file.path;
	const file = leaf.getViewState().state?.file;
	return typeof file === "string" ? file : null;
}

/**
 * Re-key one path-keyed cache across a rename. A renamed folder moves every note under it,
 * matched by prefix the same way `renamePaths` handles muted paths.
 */
function renameKeys<T>(map: Map<string, T>, oldPath: string, newPath: string): void {
	for (const [path, value] of [...map]) {
		const next = remapPath(path, oldPath, newPath);
		if (next === null) continue;
		map.delete(path);
		map.set(next, value);
	}
}

/**
 * A note as it stood when it was opened, for "since you opened this note".
 *
 * The TEXT is kept, not just its numbers. A snapshot alone is only comparable with analyses
 * made under the same settings: unlocking Pro (de-slop marks appear), switching a rule off,
 * or ignoring a word moved the live counts while the baseline stayed put, and the delta
 * reported edits the writer never made. With the text, the baseline is simply re-scored
 * under the new settings the next time it is read.
 */
interface Baseline {
	text: string;
	signature: string;
	snapshot: Snapshot;
}

/** How long a burst of continuous setting changes is coalesced before a write. */
const SAVE_DEBOUNCE_MS = 400;

export default class ProseLensPlugin extends Plugin implements EditorHost {
	settings: ProseLensSettings = { ...DEFAULT_SETTINGS };

	/** Bumped when a save changes anything an editor renders; the editor extension re-runs then. */
	settingsEpoch = 0;
	/** {@link editorSignature} as of the last epoch bump. */
	private editorSignature = "";

	private statusBar: StatusBar | null = null;
	/** The analysis of the editor the user is actually looking at. */
	private activeAnalysis: Analysis | null = null;
	/**
	 * The last analysis of each open note. Switching tabs must not blank the status bar for a
	 * note that has already been analyzed — the new editor may never fire an update, so there
	 * would be nothing to re-publish. Evicted when the note is no longer open anywhere.
	 */
	private analyses = new Map<string, Analysis>();
	/** Why each open note has no analysis, for the notes that have none. */
	private skips = new Map<string, SkipReason>();
	private activeSkip: SkipReason | null = null;
	/** Opening state per note, for the Pro revision delta. Session-scoped, never persisted. */
	private baselines = new Map<string, Baseline>();
	/**
	 * An opening read in flight, per note. The token is checked when it lands, so a read that
	 * outlives its note (deleted, renamed, closed) can't plant a dead baseline, and the first
	 * analysis leaves the baseline to it rather than taking the already-edited editor text.
	 */
	private openingReads = new Map<string, symbol>();
	private saveTimer: number | null = null;
	/** False after a load that fell back to defaults: no first-run welcome on top of that notice. */
	private loadedCleanly = true;
	/** Every data.json write, one at a time, each with the settings as they are at its turn. */
	private writer = new SerialWriter((data) => this.app.vault.adapter.write(this.dataPath(), data));
	/**
	 * data.json exists but could not be read (or backed up): nothing is written this session,
	 * so the only copy of the ignore list, the mutes and the license key is never overwritten.
	 */
	private settingsHeld = false;
	/** The held file became readable but doesn't parse: said once, not per change event. */
	private warnedHeldDamaged = false;
	/** Why the stored key didn't verify, for the settings tab; null when it did or is empty. */
	licenseError: string | null = null;
	/** One notice per session for a failed write, not one per slider step. */
	private warnedWriteFailure = false;
	private settingTab: ProseLensSettingTab | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();
		await this.refreshLicense();

		// The plugin IS the editor host. An object literal would snapshot `settingsEpoch` as a
		// primitive at construction, and the extension would never see a settings change again.
		this.registerEditorExtension(proseLensExtension(this));
		this.registerView(VIEW_TYPE_PROSE_PANEL, (leaf) => new ProsePanelView(leaf, this));

		// The panel is half the product and had no visible entry point at all: no ribbon icon,
		// and a status bar that opened it without ever saying so. On mobile it was worse —
		// Obsidian has no status bar there, so the command palette was the only route.
		this.addRibbonIcon("pilcrow", `${PRODUCT_NAME} — open the prose panel`, () => {
			void this.activatePanel();
		});

		this.statusBar = new StatusBar(this.addStatusBarItem());
		this.registerDomEvent(this.statusBar.element, "click", () => {
			void this.activatePanel();
		});
		this.statusBar.render(null, this.settings.showStatusBar);

		registerCommands(this);

		this.registerEvent(
			this.app.workspace.on("file-open", (file) => {
				// Re-publish the note's own analysis rather than blanking. An already-open tab may
				// never fire an editor update on the way back to it, so blanking here left the
				// status bar empty and the panel showing the PREVIOUS note's numbers.
				const path = file?.path ?? null;
				if (file) this.captureOpeningText(file);
				this.activeAnalysis = path ? (this.analyses.get(path) ?? null) : null;
				this.activeSkip = path ? (this.skips.get(path) ?? null) : null;
				this.statusBar?.render(
					this.activeAnalysis,
					this.settings.showStatusBar,
					this.activeSkip
				);
				this.refreshPanels();
			})
		);

		// Eviction belongs on layout-change, NOT file-open: file-open fires after the leaf
		// already holds the file, so a note being reopened is always still "open" and its stale
		// baseline would survive the very eviction meant to clear it.
		this.registerEvent(this.app.workspace.on("layout-change", () => this.evictClosedNotes()));

		// A muted note must stay muted when it is renamed or moved, and "since you opened this
		// note" must survive a rename too — both are keyed by path.
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				// All three per-note caches move, not just the baseline. Leaving `analyses`
				// behind meant a renamed note re-published nothing on the next tab switch — the
				// status bar and panel blanked until the user typed — and layout-change then
				// evicted the orphaned entry.
				renameKeys(this.baselines, oldPath, file.path);
				// A pending opening read names the old path: restart it under the new one. Dropped,
				// the first analysis had already been refused the baseline, so the panel said "No
				// baseline yet" and the next analysis took already-edited text as the starting point.
				for (const path of [...this.openingReads.keys()]) {
					if (!isUnder(path, oldPath)) continue;
					this.openingReads.delete(path);
					const next = remapPath(path, oldPath, file.path);
					const moved = next === null ? null : this.app.vault.getAbstractFileByPath(next);
					if (moved instanceof TFile) this.captureOpeningText(moved);
				}
				renameKeys(this.analyses, oldPath, file.path);
				renameKeys(this.skips, oldPath, file.path);
				const muted = renamePaths(this.settings.mutedPaths, oldPath, file.path);
				if (muted) {
					this.settings.mutedPaths = muted;
					void this.saveSettings();
				}
			})
		);

		// A deleted note must not leave its mute behind: a new note created later at the same
		// path would silently start out muted, with nothing in it to explain why.
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				// The per-note caches go too. A sync that deletes and recreates a note at the
				// same path otherwise handed the new note the old one's analysis and, worse, its
				// delta baseline — "since you opened this note" measured against a dead file.
				for (const cache of [this.analyses, this.skips, this.baselines, this.openingReads]) {
					for (const path of [...cache.keys()]) {
						if (isUnder(path, file.path)) cache.delete(path);
					}
				}
				const kept = this.settings.mutedPaths.filter(
					(path) => !isUnder(path, file.path)
				);
				if (kept.length !== this.settings.mutedPaths.length) {
					this.settings.mutedPaths = kept;
					void this.saveSettings();
				}
			})
		);

		// The panel skips renders while it is hidden (a background sidebar tab, a collapsed
		// drawer); these are the moments it can become visible again.
		this.registerEvent(this.app.workspace.on("layout-change", () => this.refreshPanels(true)));
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.refreshPanels(true)));

		this.settingTab = new ProseLensSettingTab(this);
		this.addSettingTab(this.settingTab);

		// Inside onLayoutReady, never in onload: opening a leaf while the workspace is still
		// assembling fights Obsidian for the layout, and it is one of the things plugin review
		// looks for.
		this.app.workspace.onLayoutReady(() => {
			void this.revealPanelOnce();
		});
	}

	/**
	 * Show the panel the first time the plugin ever loads, and never again.
	 *
	 * Installing used to do nothing observable whatsoever. Marks appeared in whatever note was
	 * open, in seven colours explained nowhere, and the panel that explains them was reachable
	 * only from the command palette. This is the smallest thing that fixes it: one reveal, one
	 * sentence, no modal, no tour, no second occurrence.
	 *
	 * The flag is written BEFORE the panel opens, so a failure to open cannot turn this into
	 * something that greets the user on every launch.
	 */
	private async revealPanelOnce(): Promise<void> {
		// After a load that fell back to defaults, hasSeenWelcome is false only because it was
		// lost; a welcome on top of the "settings were damaged" notice reads as a reinstall.
		if (this.settings.hasSeenWelcome || !this.loadedCleanly) return;
		this.settings.hasSeenWelcome = true;
		await this.saveSettings();
		await this.activatePanel();
		new Notice(
			`${PRODUCT_NAME} is marking your prose. The panel lists what each colour means — and nothing is ever written to your notes.`,
			8000
		);
	}

	onunload(): void {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
			// FLUSH, don't drop. Dragging a slider and then quitting inside the debounce window
			// used to discard the write silently. onunload is synchronous, so this is
			// fire-and-forget by necessity — but issuing the write beats dropping it.
			void this.writeSettings().catch(() => undefined);
		}
		this.baselines.clear();
		this.openingReads.clear();
		this.analyses.clear();
		this.skips.clear();
	}

	// --- settings -------------------------------------------------------------

	async loadSettings(): Promise<void> {
		// Every coercion lives in normalizeSettings, where a test can reach it without an app.
		let stored: unknown = null;
		try {
			stored = await this.readSettingsFile();
		} catch {
			// Unreadable: writes are held and the user was told; defaults for this session. Thrown
			// out of onload, it failed the whole plugin instead.
		}
		this.settings = normalizeSettings(stored);
		this.editorSignature = editorSignature(this.settings);
	}

	private pluginDir(): string {
		return this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
	}

	private dataPath(): string {
		return `${this.pluginDir()}/data.json`;
	}

	/**
	 * data.json at startup, read directly (loadData hides a corrupt file as "no settings"). A file
	 * that doesn't parse is copied aside byte for byte and defaults are used; one that can't be
	 * read at all holds every write until a later read succeeds (onExternalSettingsChange).
	 */
	private async readSettingsFile(): Promise<unknown> {
		const outcome = await loadSettingsFile(this.app.vault.adapter, this.pluginDir(), Date.now());
		if (outcome.kind === "ok") return outcome.data;
		this.loadedCleanly = false;
		console.error(`[${PRODUCT_NAME}] data.json could not be read`, outcome.error);
		if (outcome.kind === "recovered") {
			new Notice(
				`${PRODUCT_NAME}: its settings file was damaged, so defaults are in use. A copy was kept as ${outcome.backupPath.split("/").pop() ?? "a backup"} in the plugin folder.`,
				15000
			);
			return null;
		}
		this.settingsHeld = true;
		new Notice(
			`${PRODUCT_NAME}: its settings file couldn't be read, so defaults are in use and nothing will be saved until it can be read again (or Obsidian restarts).`,
			15000
		);
		throw outcome.error;
	}

	/**
	 * data.json was unreadable at startup (a sync client holding it, say) and has changed since.
	 * Read it now, WITHOUT the load path's backup: if it parses, it replaces the session's
	 * defaults and writes resume. Otherwise a paying user stayed on Free, with no ignore list,
	 * until a restart. A file that is readable but does not parse is left held, said once.
	 */
	private async retryHeldLoad(): Promise<void> {
		let raw: string;
		try {
			raw = await this.app.vault.adapter.read(this.dataPath());
		} catch {
			return; // still unreadable
		}
		const stored = parseExternalSettings(raw, null);
		if (!this.settingsHeld) return;
		if (stored === null) {
			if (!this.warnedHeldDamaged) {
				this.warnedHeldDamaged = true;
				new Notice(`${PRODUCT_NAME}: its settings file can be read now but is damaged, so it was left as it is and nothing is being saved. Restore it, or restart Obsidian to start from defaults.`, 15000);
			}
			return;
		}
		this.settingsHeld = false;
		this.loadedCleanly = true;
		this.settings = normalizeSettings(stored);
		await this.refreshLicense();
		this.applySettings();
		if (this.settingTab?.containerEl.isConnected) this.settingTab.display();
		new Notice(`${PRODUCT_NAME}: its settings file can be read again, so your settings are back. Changes made while it couldn't be read were not kept.`);
	}

	/**
	 * data.json as it is now, for a change made elsewhere (sync, another device); null when it
	 * says what memory says, is unreadable, or does not parse. A half-synced file is the common
	 * case here, and unlike at load the settings in memory are good: treating it as "damaged, use
	 * defaults" replaced them, and the next save wrote the defaults over the file.
	 */
	private async readExternalChange(): Promise<unknown> {
		let raw: string;
		try {
			raw = await this.app.vault.adapter.read(this.dataPath());
		} catch {
			return null;
		}
		// Obsidian reports every change to data.json, ours included (only saveData marks a write
		// as the plugin's own). The file saying exactly what memory says is nothing to apply; it
		// used to re-read and rebuild the settings tab under the user's keyboard focus per toggle.
		return parseExternalSettings(raw, this.serializeSettings());
	}

	private serializeSettings(): string {
		return JSON.stringify(this.settings, null, 2);
	}

	/** Write data.json now; rejects if the write fails (saveData would have hidden it). */
	private async writeSettings(): Promise<void> {
		if (this.settingsHeld) return;
		try {
			await this.writer.write(() => this.serializeSettings());
		} catch (error) {
			console.error(`[${PRODUCT_NAME}] settings could not be saved`, error);
			if (!this.warnedWriteFailure) {
				this.warnedWriteFailure = true;
				new Notice(`${PRODUCT_NAME}: settings couldn't be saved (is the vault read-only or the disk full?).`, 10000);
			}
			throw error;
		}
	}

	async saveSettings(): Promise<void> {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		// Applied either way: the change is live for this session even if it couldn't be saved.
		// Not rethrown: writeSettings already told the user, and callers fire and forget.
		try {
			await this.writeSettings();
		} catch {
			// reported
		}
		this.applySettings();
	}

	/**
	 * Obsidian calls this when `data.json` changed on disk underneath the plugin — Sync, or
	 * another device. Without it the stale in-memory copy was written back on the next save
	 * (any toggle, or renaming a muted note) and silently dropped the other device's license
	 * key, ignore list or mutes. A local edit still waiting on its debounce is newer than what
	 * arrived, so it wins. (Obsidian 1.5.7+; older versions never call it.)
	 */
	async onExternalSettingsChange(): Promise<void> {
		// A save is scheduled or being written: the event is (almost always) an earlier write of
		// ours, and applying it would roll the newer change back. Ours lands last either way.
		if (this.saveTimer !== null || this.writer.pending) return;
		if (this.settingsHeld) {
			await this.retryHeldLoad();
			return;
		}
		const stored = await this.readExternalChange();
		if (stored === null) return; // our own write, half-synced or unreadable: keep what is in memory
		const loaded = normalizeSettings(stored);
		// Re-checked after the read: an edit made (scheduled or already writing) while it was in
		// flight is newer still, and the file it read predates it.
		if (this.saveTimer !== null || this.writer.pending) return;
		this.settings = loaded;
		await this.refreshLicense();
		this.applySettings();
		// An open settings tab still showed the old values, and one nudge of a control would
		// have saved them back over what just arrived. (A pending save returned above, so no
		// input is mid-keystroke here.)
		if (this.settingTab?.containerEl.isConnected) this.settingTab.display();
	}

	/** Push the current settings to the editors, the status bar and the panels. */
	private applySettings(): void {
		// Only a change an editor can see re-runs the editors. Toggling the status bar, hiding
		// the Pro sections, the welcome flag and every keystroke of a not-yet-valid license key
		// used to make every open note re-analyse itself in full.
		const signature = editorSignature(this.settings);
		if (signature !== this.editorSignature) {
			this.editorSignature = signature;
			this.settingsEpoch++;
			// Public API for "re-apply editor extensions" — every open editor re-runs its
			// analysis without this plugin ever reaching into a CodeMirror instance.
			this.app.workspace.updateOptions();
		}
		// The status bar used to be redrawn only by the re-analysis above; it is drawn here so
		// its own toggle works without one.
		this.statusBar?.render(this.activeAnalysis, this.settings.showStatusBar, this.activeSkip);
		this.refreshPanels();
	}

	/**
	 * Coalesced save, for controls that fire continuously. A slider fires an onChange per step
	 * and the license field one per keystroke; each save bumps the epoch, and each epoch bump
	 * makes every open editor re-analyse its whole note.
	 */
	queueSave(): void {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.saveSettings();
		}, SAVE_DEBOUNCE_MS);
	}

	/** Flush a queued save immediately — the settings tab calls this when it closes. */
	async flushPendingSave(): Promise<void> {
		if (this.saveTimer === null) return;
		await this.saveSettings();
	}

	/**
	 * Re-verify the stored key and apply the resulting entitlement.
	 *
	 * @param persistUnchanged save even when nothing moved (so a key being typed survives a restart)
	 * @param coalesce queue the save instead of writing immediately
	 * @returns true when Pro actually flipped — the caller re-renders on that, and only that
	 */
	async refreshLicense(persistUnchanged = false, coalesce = false): Promise<boolean> {
		// A paste of only spaces or line breaks is no key, not a key that failed to verify.
		const verified = this.settings.licenseKey.trim()
			? LicenseManager.verify(this.settings.licenseKey)
			: null;
		const transition = resolveLicenseTransition(
			{ isPro: this.settings.isPro, email: this.settings.licenseEmail },
			this.settings.licenseKey,
			verified,
			persistUnchanged
		);
		this.settings.isPro = transition.isPro;
		this.settings.licenseEmail = transition.email;
		// Kept for the settings tab: a key for another product, or one cut short by an email
		// client, used to read as plain "Free tier active" beside a buy button.
		this.licenseError = verified && !verified.valid ? (verified.error ?? "This key could not be verified.") : null;
		if (transition.persist) {
			// A Pro flip is a real state change and must land now; a keystroke in the key field
			// that changed nothing else can wait.
			if (coalesce && !transition.flipped) this.queueSave();
			else await this.saveSettings();
		}
		return transition.flipped;
	}

	// --- state changes (called by commands.ts) --------------------------------

	async setMarksEnabled(enabled: boolean): Promise<void> {
		this.settings.marksEnabled = enabled;
		await this.saveSettings();
		noticeMarks(enabled);
	}

	async setFocusMode(enabled: boolean): Promise<void> {
		this.settings.focusMode = enabled;
		await this.saveSettings();
		noticeFocus(enabled, this.activeSkip);
	}

	async toggleMuted(path: string): Promise<void> {
		const muted = this.settings.mutedPaths.includes(path);
		this.settings.mutedPaths = muted
			? this.settings.mutedPaths.filter((entry) => entry !== path)
			: [...this.settings.mutedPaths, path];
		await this.saveSettings();
		noticeMuted(!muted);
	}

	async ignoreWord(word: string): Promise<void> {
		if (this.settings.ignoredWords.includes(word)) return;
		this.settings.ignoredWords = [...this.settings.ignoredWords, word].sort();
		await this.saveSettings();
		new Notice(`${PRODUCT_NAME} will stop marking "${word}".`);
	}

	// --- analysis plumbing ----------------------------------------------------

	/** EditorHost. Called by the editor extension after each analysis. */
	onAnalysis(view: EditorView, analysis: Analysis | null, skipped: SkipReason | null): void {
		const path = this.pathFor(view);
		if (path) {
			if (analysis) this.analyses.set(path, analysis);
			else this.analyses.delete(path);
			if (skipped) this.skips.set(path, skipped);
			else this.skips.delete(path);
			// The delta baseline comes from reading the file at open (captureOpeningText); this is
			// the fallback when that read failed or was discarded, or the note was already open when
			// the plugin loaded. Dropped when the note closes: "since you opened this note".
			if (analysis && !this.baselines.has(path) && !this.openingReads.has(path)) {
				// The analysis was published synchronously from this exact document state, so the
				// text read here is the text it describes.
				this.baselines.set(path, {
					text: view.state.doc.toString(),
					signature: analysisSignature(this.settings),
					snapshot: snapshot(analysis.stats),
				});
			}
		}
		if (!this.isActiveEditor(view)) return;
		this.activeAnalysis = analysis;
		this.activeSkip = skipped;
		this.statusBar?.render(analysis, this.settings.showStatusBar, skipped);
		this.refreshPanels();
	}

	/** Why the active note has no analysis, when it has none. */
	currentSkip(): SkipReason | null {
		return this.activeSkip;
	}

	/** EditorHost. True when the user has muted marks for the note in this editor. */
	isMuted(view: EditorView): boolean {
		const path = this.pathFor(view);
		return path !== null && this.settings.mutedPaths.includes(path);
	}

	/** The note the panel describes — the most recent active file, even while the panel has focus. */
	currentNotePath(): string | null {
		return this.app.workspace.getActiveFile()?.path ?? null;
	}

	currentAnalysis(): Analysis | null {
		return this.activeAnalysis;
	}

	/**
	 * "Since you opened this note" starts HERE, not at the first analysis: that one waits for a
	 * pause in typing, so edits made straight after opening were folded into the baseline and
	 * the delta showed no change for them. The text comes from the file, not the editor: at
	 * file-open the editor has not loaded the note yet (it read as empty, so the whole note
	 * counted as "added"), while the file holds exactly what was opened. The empty signature
	 * has it scored lazily, under whatever the settings are when the panel asks.
	 */
	private captureOpeningText(file: TFile): void {
		const path = file.path;
		if (file.extension !== "md" || this.baselines.has(path) || this.openingReads.has(path)) return;
		const token = Symbol(path);
		this.openingReads.set(path, token);
		const mine = (): boolean => this.openingReads.get(path) === token;
		void this.app.vault.cachedRead(file).then(
			(text) => {
				if (!mine()) return; // the note was deleted, renamed or closed meanwhile
				this.openingReads.delete(path);
				// The read owns the opening baseline: analyses skip it while this is pending.
				this.baselines.set(path, { text, signature: "", snapshot: snapshot(null) });
				// A read slower than the first analysis: that render said "No baseline yet".
				this.refreshPanels();
			},
			() => {
				// Unreadable: the next analysis takes the baseline from the editor, as before.
				if (mine()) this.openingReads.delete(path);
			}
		);
	}

	currentBaseline(): Snapshot | null {
		const path = this.activeMarkdownView()?.file?.path;
		if (!path) return null;
		const baseline = this.baselines.get(path);
		// No live analysis (paused, or over the size limit): nothing to compare, and scoring the
		// opening text would run the very analysis the size limit exists to prevent.
		if (!baseline || !this.analyses.has(path)) return null;
		// A note opened over the limit and cut down since: the live text is analysable, the
		// opening text still is not.
		if (baseline.text.length > this.settings.maxNoteChars) return null;
		const signature = analysisSignature(this.settings);
		if (baseline.signature !== signature) {
			// Settings moved since the note was opened: re-score the opening text under them, once.
			baseline.snapshot = snapshot(analyze(baseline.text, analysisOptions(this.settings)).stats);
			baseline.signature = signature;
		}
		return baseline.snapshot;
	}

	/**
	 * The note the user is working in — which is NOT the same as the active view.
	 *
	 * Clicking a row in the prose panel makes the SIDEBAR leaf active, so
	 * getActiveViewOfType(MarkdownView) returns null at exactly the moment the click is
	 * handled. Every clickable row in the panel silently did nothing because of that, and the
	 * delta section reported "No baseline yet." the first time it was opened.
	 * getMostRecentLeaf exists for this case: the API doc describes it as being for
	 * "interacting with the leaf in the root split while a sidebar leaf might be active".
	 */
	activeMarkdownView(): MarkdownView | null {
		const recent = this.app.workspace.getMostRecentLeaf()?.view;
		if (recent instanceof MarkdownView) return recent;
		return this.app.workspace.getActiveViewOfType(MarkdownView);
	}

	/** Jump the editor to a document offset — the panel's rows are clickable. */
	revealOffset(offset: number): void {
		const active = this.activeMarkdownView();
		if (!active || typeof offset !== "number" || offset < 0) return;
		const editor = active.editor;
		const mapped = this.offsetMapper(active)(offset);
		// Clamp against the CodeMirror doc length when we have it; getValue() would
		// materialise the whole note into a string on every click just to read its length.
		const length = this.cmViewFor(active)?.state.doc.length ?? editor.getValue().length;
		const position = editor.offsetToPos(Math.min(mapped, length));
		// Reading view: the source editor is hidden, so moving its cursor showed nothing. Scroll
		// the rendered note to the line instead (Obsidian's own "go to line" for a preview).
		if (typeof active.getMode === "function" && active.getMode() === "preview") {
			active.setEphemeralState({ line: position.line });
			return;
		}
		editor.setCursor(position);
		editor.scrollIntoView({ from: position, to: position }, true);
		editor.focus();
	}

	/**
	 * The CodeMirror view behind a MarkdownView, through CodeMirror's own public lookup
	 * rather than Obsidian's private `editor.cm`. The first `.cm-editor` in document order is
	 * the note's own; editors embedded in Live Preview are nested inside it.
	 */
	private cmViewFor(view: MarkdownView): EditorView | null {
		const dom = view.containerEl.querySelector<HTMLElement>(".cm-editor");
		return dom ? EditorView.findFromDOM(dom) : null;
	}

	/**
	 * Map an offset from the published analysis into the document as it stands NOW.
	 *
	 * Analysis is debounced, so for up to 250ms after a keystroke — longer for a steady
	 * typist — every offset in it is stale. The marks in the editor are mapped through the
	 * edits (decorationField), but the panel rows and the next/previous-mark commands read
	 * raw offsets, so a click right after typing above a mark jumped to the wrong place.
	 * Only maps when that editor's analysis IS the one the offset came from.
	 */
	offsetMapper(view: MarkdownView): (offset: number) => number {
		const identity = (offset: number) => offset;
		const cm = this.cmViewFor(view);
		if (!cm || cm.state.field(analysisField, false) !== this.activeAnalysis) return identity;
		const drift = cm.state.field(analysisDriftField, false);
		if (!drift || drift.empty) return identity;
		return (offset) => (offset > drift.length ? offset : drift.mapPos(offset, 1));
	}

	async activatePanel(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_PROSE_PANEL)[0];
		const leaf: WorkspaceLeaf | null = existing ?? this.app.workspace.getRightLeaf(false);
		if (!leaf) return;
		if (!existing) await leaf.setViewState({ type: VIEW_TYPE_PROSE_PANEL, active: true });
		void this.app.workspace.revealLeaf(leaf);
	}

	/**
	 * Re-render every prose panel. A hidden panel is only marked stale, and `onlyStale` renders
	 * just the ones that were — the rhythm map is one element per sentence, so rebuilding a
	 * panel nobody can see on every typing pause was pure main-thread cost on a long note.
	 */
	private refreshPanels(onlyStale = false): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_PROSE_PANEL)) {
			const view = leaf.view;
			if (view instanceof ProsePanelView) view.requestRender(onlyStale);
		}
	}

	/**
	 * Drop cached state for notes no longer open in any leaf. Both maps are keyed by path and
	 * would otherwise grow for the whole session — and a stale baseline would make "since you
	 * opened this note" quietly mean "since the first time you ever opened it".
	 */
	private evictClosedNotes(): void {
		const open = new Set<string>();
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const path = pathForLeaf(leaf);
			if (path) open.add(path);
		}
		for (const path of [...this.analyses.keys()]) {
			if (!open.has(path)) this.analyses.delete(path);
		}
		for (const path of [...this.baselines.keys()]) {
			if (!open.has(path)) this.baselines.delete(path);
		}
		for (const path of [...this.openingReads.keys()]) {
			if (!open.has(path)) this.openingReads.delete(path);
		}
		for (const path of [...this.skips.keys()]) {
			if (!open.has(path)) this.skips.delete(path);
		}
		// The published state can outlive its note: closing the note's last tab (or deleting
		// it) while a non-note view takes focus fires no file-open, so the status bar and panel
		// kept showing the dead note's grade. Clear it once its note is open nowhere.
		const activePath = this.app.workspace.getActiveFile()?.path ?? null;
		if (
			(this.activeAnalysis !== null || this.activeSkip !== null) &&
			(activePath === null || !open.has(activePath))
		) {
			this.activeAnalysis = null;
			this.activeSkip = null;
			this.statusBar?.render(null, this.settings.showStatusBar, null);
			this.refreshPanels();
		}
	}

	/**
	 * The note a CodeMirror view belongs to. Obsidian's public API has no view->file lookup, so
	 * match on DOM containment — public, stable, and cheaper than reaching into the private
	 * `editor.cm` handle most plugins use here.
	 */
	private markdownViewFor(view: EditorView): MarkdownView | null {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const candidate = leaf.view;
			if (candidate instanceof MarkdownView && candidate.containerEl.contains(view.dom)) {
				return candidate;
			}
		}
		return null;
	}

	private pathFor(view: EditorView): string | null {
		return this.markdownViewFor(view)?.file?.path ?? null;
	}



	private isActiveEditor(view: EditorView): boolean {
		// Same reason as activeMarkdownView: with the prose panel focused, the active view is
		// the sidebar, and the status bar would blank itself for the note being analyzed.
		const active = this.activeMarkdownView();
		return active !== null && active.containerEl.contains(view.dom);
	}
}
