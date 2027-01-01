// data.json is read and written directly (Obsidian's loadData/saveData hide
// both read and write failures): see src/core/settingsFile.mjs.
import assert from "node:assert/strict";
import { loadSettingsFile, parseExternalSettings, SerialWriter } from "../src/core/settingsFile.mjs";

// A change arriving mid-session: a half-synced file must keep what is in memory (null), never
// fall back to defaults, and our own last write must not be re-read as someone else's.
{
	const good = JSON.stringify({ licenseKey: "PL-abc", ignoredWords: ["real"] });
	assert.deepEqual(parseExternalSettings(good, null), { licenseKey: "PL-abc", ignoredWords: ["real"] });
	assert.equal(parseExternalSettings('{"licenseKey":"PL-abc","ignoredWords":["real', null), null, "truncated by a sync client");
	assert.equal(parseExternalSettings("", null), null, "emptied mid-write");
	assert.equal(parseExternalSettings("[]", null), null, "not a settings object");
	assert.equal(parseExternalSettings("null", null), null);
	assert.equal(parseExternalSettings(good, good), null, "the file says what memory says");
	// Another device putting the file back to text we wrote earlier is still a change, when
	// memory has moved on since (round 3: that revert used to be ignored, then overwritten).
	const moved = JSON.stringify({ licenseKey: "PL-abc", ignoredWords: ["real", "new"] });
	assert.deepEqual(parseExternalSettings(good, moved), { licenseKey: "PL-abc", ignoredWords: ["real"] });
}

// pending is true from the moment a write is queued until it settles, failed or not.
{
	let release;
	const writer = new SerialWriter(() => new Promise((resolve) => (release = resolve)));
	assert.equal(writer.pending, false);
	const first = writer.write(() => "a");
	assert.equal(writer.pending, true);
	await Promise.resolve();
	release();
	await first;
	await Promise.resolve();
	assert.equal(writer.pending, false);
	const failing = new SerialWriter(async () => {
		throw new Error("disk full");
	});
	await failing.write(() => "x").catch(() => undefined);
	await Promise.resolve();
	assert.equal(failing.pending, false, "a failed write is no longer pending");
}

function memIO(files = {}, { failRead = false, failWrite = false } = {}) {
	return {
		files,
		async exists(p) {
			return p in files;
		},
		async read(p) {
			if (failRead) throw new Error("EBUSY");
			return files[p];
		},
		async write(p, d) {
			if (failWrite) throw new Error("EROFS");
			files[p] = d;
		},
	};
}

const dir = ".obsidian/plugins/prose-lens";

// Missing: a first run.
assert.deepEqual(await loadSettingsFile(memIO(), dir, 1), { kind: "ok", data: null });

// Valid JSON.
const ok = await loadSettingsFile(memIO({ [`${dir}/data.json`]: '{"a":1}' }), dir, 1);
assert.deepEqual(ok, { kind: "ok", data: { a: 1 } });

// Truncated: an exact copy is kept before anything can overwrite it.
const io = memIO({ [`${dir}/data.json`]: '{"licenseKey":"abc' });
const bad = await loadSettingsFile(io, dir, 42);
assert.equal(bad.kind, "recovered");
assert.equal(bad.backupPath, `${dir}/data.unreadable-42.json`);
assert.equal(io.files[bad.backupPath], '{"licenseKey":"abc', "byte-exact copy");

// Empty (a crash mid-write) is not "no settings" either.
const empty = memIO({ [`${dir}/data.json`]: "" });
assert.equal((await loadSettingsFile(empty, dir, 7)).kind, "recovered");

// Unreadable, or the copy can't be written: the caller must hold every write.
assert.equal((await loadSettingsFile(memIO({ [`${dir}/data.json`]: "{}" }, { failRead: true }), dir, 1)).kind, "unreadable");
assert.equal(
	(await loadSettingsFile(memIO({ [`${dir}/data.json`]: "{" }, { failWrite: true }), dir, 1)).kind,
	"unreadable"
);

// SerialWriter: writes run in order, snapshot taken at their turn, failures isolated.
{
	const log = [];
	let state = 1;
	let release;
	const gate = new Promise((r) => (release = r));
	let first = true;
	const w = new SerialWriter(async (d) => {
		if (first) {
			first = false;
			await gate;
		}
		if (d === "boom") throw new Error("disk full");
		log.push(d);
	});
	const a = w.write(() => String(state));
	state = 2;
	const b = w.write(() => "boom");
	const c = w.write(() => String(state));
	state = 3;
	release();
	await a;
	await assert.rejects(b, /disk full/);
	await c;
	assert.deepEqual(log, ["3", "3"], "in order; each write carries the state current at its turn, never an older one");
}

console.log("settings-file: ok");
