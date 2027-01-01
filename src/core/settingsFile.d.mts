/** The slice of Obsidian's DataAdapter this module uses. */
export interface SettingsIO {
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
	write(path: string, data: string): Promise<void>;
}

export type LoadOutcome =
	/** The file parsed (or does not exist yet: `data` is null). */
	| { kind: "ok"; data: unknown }
	/** It did not parse; its bytes were copied to `backupPath` first. */
	| { kind: "recovered"; backupPath: string; error: unknown }
	/** It could not be read, or its copy could not be written: hold every write this session. */
	| { kind: "unreadable"; error: unknown };

export function loadSettingsFile(io: SettingsIO, dir: string, now: number): Promise<LoadOutcome>;

export function parseExternalSettings(raw: string, inMemory: string | null): Record<string, unknown> | null;

export class SerialWriter {
	constructor(writeFn: (data: string) => Promise<void>);
	write(snapshot: () => string): Promise<void>;
	/** True while a write is queued or running. */
	readonly pending: boolean;
}
