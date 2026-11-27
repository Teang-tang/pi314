/**
 * Persistent dedupe of Feishu message ids. Feishu re-pushes an event when the
 * client does not acknowledge it in time, and may replay events after a
 * reconnect or restart; the set survives restarts so nothing is answered twice.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { atomicWriteFileSync } from "../../utils/atomic-write.ts";

const MAX_IDS = 1000;

export class SeenMessageIds {
	private readonly file: string;
	private readonly ids: string[];
	private readonly set: Set<string>;

	constructor(file: string) {
		this.file = file;
		this.ids = load(file);
		this.set = new Set(this.ids);
	}

	/** True when the id is new; records it. False for a repeat. */
	claim(id: string): boolean {
		if (this.set.has(id)) return false;
		this.set.add(id);
		this.ids.push(id);
		while (this.ids.length > MAX_IDS) {
			const dropped = this.ids.shift();
			if (dropped) this.set.delete(dropped);
		}
		save(this.file, this.ids);
		return true;
	}
}

function load(file: string): string[] {
	try {
		if (!existsSync(file)) return [];
		const parsed: unknown = JSON.parse(readFileSync(file, "utf-8"));
		return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
	} catch {
		return [];
	}
}

function save(file: string, ids: string[]): void {
	try {
		mkdirSync(dirname(file), { recursive: true });
		atomicWriteFileSync(file, JSON.stringify(ids));
	} catch {
		// Dedupe is best-effort; a write failure only risks a repeated reply.
	}
}
