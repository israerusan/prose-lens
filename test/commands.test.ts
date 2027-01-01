// Commands and the right-click "stop marking" entry, driven through registerCommands with a
// fake workspace — the real handlers run, only Obsidian is stubbed.
import assert from "node:assert";
import { MarkdownView, hiddenNotices, notices } from "obsidian";
import { registerCommands } from "../src/commands";
import { analyze } from "../src/core/ruleEngine.mjs";
import { ignorableMarkAt } from "../src/core/wordAtCursor.mjs";
import { DEFAULT_SETTINGS, type ProseLensSettings } from "../src/settings";
import type ProseLensPlugin from "../src/main";

interface Command {
	id: string;
	checkCallback?: (checking: boolean) => boolean;
}

function setup(
	text: string,
	cursorOffset: number,
	overrides: Partial<ProseLensSettings> = {},
	/** Simulated edits since the analysis: how far each analysis offset has moved. */
	drift = 0
) {
	const settings: ProseLensSettings = { ...DEFAULT_SETTINGS, ...overrides, ignoredWords: [] };
	const analysis = analyze(text, { isPro: settings.isPro, ignoredWords: settings.ignoredWords });
	const lines = text.split("\n");
	const posToOffset = (pos: { line: number; ch: number }) => {
		let offset = 0;
		for (let i = 0; i < pos.line; i++) offset += lines[i].length + 1;
		return offset + pos.ch;
	};
	const offsetToPos = (offset: number) => {
		let line = 0;
		while (line < lines.length - 1 && offset > lines[line].length) {
			offset -= lines[line].length + 1;
			line++;
		}
		return { line, ch: offset };
	};
	const editor = {
		getCursor: () => offsetToPos(cursorOffset),
		getLine: (line: number) => lines[line],
		posToOffset,
	};
	const view = new MarkdownView(null);
	(view as unknown as { editor: typeof editor }).editor = editor;

	const commands: Command[] = [];
	let menuHandler: ((menu: unknown, ed: unknown) => void) | null = null;
	const revealed: number[] = [];
	const ignored: string[] = [];
	const fake = {
		settings,
		app: {
			workspace: {
				getActiveViewOfType: () => view,
				on: (_name: string, handler: (menu: unknown, ed: unknown) => void) => {
					menuHandler = handler;
					return {};
				},
			},
		},
		addCommand: (command: Command) => commands.push(command),
		registerEvent: () => undefined,
		currentAnalysis: () => analysis,
		activeMarkdownView: () => view,
		offsetMapper: () => (offset: number) => offset + drift,
		revealOffset: (offset: number) => revealed.push(offset),
		ignoreWord: (word: string) => {
			ignored.push(word);
			return Promise.resolve();
		},
	};
	registerCommands(fake as unknown as ProseLensPlugin);

	const openMenu = (other = false) => {
		const items: Array<{ title: string; click: () => void }> = [];
		const menu = {
			addItem: (cb: (item: unknown) => void) => {
				const entry = { title: "", click: () => undefined as void };
				const item = {
					setTitle: (title: string) => ((entry.title = title), item),
					setIcon: () => item,
					onClick: (fn: () => void) => ((entry.click = fn), item),
				};
				cb(item);
				items.push(entry);
			},
		};
		assert.ok(menuHandler, "the editor-menu handler is registered");
		menuHandler(menu, other ? { ...editor } : editor);
		return items;
	};
	const command = (id: string) => {
		const found = commands.find((entry) => entry.id === id);
		assert.ok(found?.checkCallback, `command ${id} exists`);
		return found.checkCallback;
	};
	return { openMenu, command, revealed, ignored };
}

// --- right-click ignore on a PHRASE mark ---------------------------------------------------
// The menu required the mark's `word` to equal the single word under the cursor, so a phrase
// mark — the hedge "I think" the README uses as its example — could never be ignored.
{
	const text = "Honestly, I think the plan works.";
	const { openMenu, ignored } = setup(text, text.indexOf("think") + 2);
	const items = openMenu();
	assert.equal(items.length, 1, "a phrase mark offers the stop-marking entry");
	assert.match(items[0].title, /"i think"/);
	items[0].click();
	assert.deepEqual(ignored, ["i think"], "the phrase itself is what gets ignored");
	// And ignoring that phrase really silences it.
	assert.ok(
		!analyze(text, { ignoredWords: ["i think"] }).marks.some((mark) => mark.word === "i think")
	);
}

// A single-word mark still offers the word.
{
	const text = "This is clearly fine.";
	const { openMenu, ignored } = setup(text, text.indexOf("clearly") + 1);
	const items = openMenu();
	assert.equal(items.length, 1);
	items[0].click();
	assert.deepEqual(ignored, ["clearly"]);
}

// An unmarked word offers nothing.
{
	const text = "This is clearly fine.";
	const { openMenu } = setup(text, text.indexOf("fine") + 1);
	assert.equal(openMenu().length, 0);
}

// An already-ignored mark word is not offered again.
assert.equal(
	ignorableMarkAt(analyze("I think so.").marks, 3, ["i think"]),
	null,
	"an ignored phrase is not offered twice"
);

// --- next / previous mark respect "Show style marks" -----------------------------------------
// With marks switched off nothing is painted, yet the commands walked the hidden analysis and
// announced invisible highlights in a notice.
{
	const text = "This is clearly fine. That was obviously done.";
	const on = setup(text, 0);
	assert.equal(on.command("next-mark")(false), true);
	assert.equal(on.revealed.length, 1);

	const off = setup(text, 0, { marksEnabled: false });
	const before = notices.length;
	assert.equal(off.command("next-mark")(true), false, "unavailable while marks are hidden");
	assert.equal(off.command("previous-mark")(false), false);
	assert.equal(off.revealed.length, 0);
	assert.equal(notices.length, before);
}

// --- each jump gets a fresh toast, the last one hidden (setMessage kept the first timer) ---
{
	const walk = setup("This is clearly fine. That was obviously done.", 0);
	const shown = notices.length;
	const hidden = hiddenNotices.length;
	walk.command("next-mark")(false);
	walk.command("next-mark")(false);
	assert.equal(notices.length, shown + 2, "one new notice per jump");
	assert.ok(hiddenNotices.length >= hidden + 1, "the previous one is hidden, so toasts never stack");
}

// --- next/previous compare in CURRENT coordinates, not the stale analysis -----------------------
{
	// Two adverbs. Since the analysis, 20 characters were typed at the top of the note, so the
	// first adverb now sits 20 characters later than its recorded offset. With the cursor just
	// past the first adverb's OLD position but before its new one, "next" must land on the
	// first adverb — comparing stale offsets used to skip straight to the second.
	const text = "She ran quickly home. He spoke softly to them.";
	const first = text.indexOf("quickly");
	const moved = setup(text, first + 5, {}, 20);
	assert.equal(moved.command("next-mark")(false), true);
	assert.equal(moved.revealed[0], first, "next must target the mark the cursor has not passed yet");

	const still = setup(text, first + 5, {}, 0);
	still.command("next-mark")(false);
	assert.notEqual(still.revealed[0], first, "without drift the cursor is already past the first mark");
}

// --- 1.1.3: right-click maps stale mark offsets into the current document -----------------------
// Typing above a mark moves it, but the analysis is a debounce window old. The menu compared the
// CURRENT cursor with STALE offsets and offered to ignore whatever mark used to sit there.
{
	const text = "This is clearly fine and the plan works.";
	// Five characters were typed in front of everything since the analysis ran: the word under
	// the cursor at the OLD offset of "clearly" is now something else, and "clearly" is 5 later.
	const at = text.indexOf("clearly") + 1;
	const stale = setup(text, at, {}, 5);
	assert.equal(stale.openMenu().length, 0, "no mark sits under the cursor any more");
	const moved = setup(text, at + 5, {}, 5);
	assert.equal(moved.openMenu().length, 1, "the mark is found where it moved to");
}

// --- 1.1.3: the menu's article agrees with the rule name ("an adverb", never "a adverb") --------
{
	const text = "She walked slowly home.";
	const { openMenu } = setup(text, text.indexOf("slowly") + 2);
	const items = openMenu();
	assert.equal(items.length, 1);
	assert.match(items[0].title, /as an adverb\)$/);
	// 1.1.5: an ignore silences the word under every rule, and the label says so.
	assert.match(items[0].title, /^Ignore "slowly" everywhere/);
}

// --- right-click in an editor that is not the active note's (a Canvas card, a hover preview) ---
// The marks held are the active note's; matching another editor's cursor against them offered
// to ignore a word that editor never showed, everywhere.
{
	const text = "Honestly, I think the plan works.";
	const { openMenu } = setup(text, text.indexOf("think") + 2);
	assert.equal(openMenu(true).length, 0, "no ignore offered from a different editor");
	assert.equal(openMenu().length, 1, "and still offered in the note itself");
}
