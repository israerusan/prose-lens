// Reading and writing data.json without Obsidian's loadData / saveData.
//
// Both hide failures. Vault.readJson catches every read AND parse error, logs
// it and resolves undefined, which looks exactly like a fresh install; and
// Vault.writeJson wraps the write in an empty catch. So a data.json truncated
// by a crash or a sync conflict loaded as "no settings", and the next save of
// anything (a slider, a license check) wrote defaults over the ignore list,
// the per-note mutes, the revision baselines and the license key. A write that
// failed (full disk, read-only vault, a sync client holding the file) was
// reported to no one.
//
// Pure: the plugin hands in the adapter calls, so this runs under plain Node.

/**
 * @param {{ exists(p: string): Promise<boolean>, read(p: string): Promise<string>, write(p: string, d: string): Promise<void> }} io
 * @param {string} dir the plugin folder (manifest.dir)
 * @param {number} now names the backup
 */
export async function loadSettingsFile(io, dir, now) {
	const path = `${dir}/data.json`;
	let text;
	try {
		if (!(await io.exists(path))) return { kind: "ok", data: null };
		text = await io.read(path);
	} catch (error) {
		return { kind: "unreadable", error };
	}
	// An empty file is what a crash mid-write leaves; it is not settings.
	try {
		if (text.trim() === "") throw new SyntaxError("data.json is empty");
		return { kind: "ok", data: JSON.parse(text) };
	} catch (error) {
		const backupPath = `${dir}/data.unreadable-${now}.json`;
		try {
			await io.write(backupPath, text);
		} catch {
			return { kind: "unreadable", error };
		}
		return { kind: "recovered", backupPath, error };
	}
}

/**
 * data.json after a change made elsewhere (sync, another device): the settings object, or null to
 * keep what is in memory. Null when the file already says what memory says (our own write, which
 * Obsidian reports too), and for a file that is not a JSON object. A half-synced file is the usual
 * case mid-session, and unlike at load the settings in memory are good: "damaged, use defaults"
 * would replace them, and the next save would write the defaults over the file.
 *
 * Compared with memory, not with our last write: another device putting the file back to the
 * text we last wrote is a real change when memory has moved on since.
 */
export function parseExternalSettings(raw, inMemory) {
	if (raw === inMemory) return null;
	try {
		const parsed = JSON.parse(raw);
		return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

/**
 * Serializes writes to one file. Each write runs after the previous one
 * settles and takes its snapshot AT ITS TURN, so a slow earlier write can
 * never land last with an older copy. A failed write rejects to its own caller
 * only; the writes queued behind it still run.
 */
export class SerialWriter {
	/** @param {(data: string) => Promise<void>} writeFn */
	constructor(writeFn) {
		this.writeFn = writeFn;
		this.tail = Promise.resolve();
		this.queued = 0;
	}

	/** True while a write is queued or running: the file is about to say what memory says. */
	get pending() {
		return this.queued > 0;
	}

	/** @param {() => string} snapshot */
	write(snapshot) {
		this.queued++;
		const next = this.tail.then(() => this.writeFn(snapshot()));
		const done = () => {
			this.queued--;
		};
		next.then(done, done);
		this.tail = next.catch(() => undefined);
		return next;
	}
}
