/**
 * Single-instance lock for the Feishu gateway. Two processes would both hold a
 * long connection to the same app and could answer the same message twice.
 */

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface GatewayLock {
	release(): void;
}

/** Take the lock, or return undefined when another live process holds it. */
export function acquireGatewayLock(file: string): GatewayLock | undefined {
	try {
		if (existsSync(file)) {
			const owner = Number(readFileSync(file, "utf-8").trim());
			if (Number.isInteger(owner) && owner > 0 && isAlive(owner)) return undefined;
		}
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, String(process.pid), "utf-8");
		return {
			release() {
				try {
					if (readFileSync(file, "utf-8").trim() === String(process.pid)) unlinkSync(file);
				} catch {
					// Already gone.
				}
			},
		};
	} catch {
		return undefined;
	}
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}
