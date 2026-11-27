/**
 * 跨进程文件锁：把「读 → 改 → 写」包在一次锁内，避免终端与网关同时写同一份状态文件时丢更新。
 *
 * 锁的是目标文件所在目录、锁文件为 `${file}.lock`，因此目标文件不存在时也能加锁。
 * 与 trust-manager / settings-manager / auth-storage 的做法保持一致（proper-lockfile）。
 */

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import lockfile from "proper-lockfile";

const MAX_ATTEMPTS = 10;
const RETRY_DELAY_MS = 20;

/** 在文件锁内同步执行 `fn`；拿不到锁时最多重试 10 次，仍失败则抛出。 */
export function withFileLockSync<T>(file: string, fn: () => T): T {
	const dir = dirname(file);
	mkdirSync(dir, { recursive: true });

	let release: (() => void) | undefined;
	let lastError: unknown;
	for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
		try {
			release = lockfile.lockSync(dir, { realpath: false, lockfilePath: `${file}.lock` });
			break;
		} catch (error) {
			const code =
				typeof error === "object" && error !== null && "code" in error
					? String((error as { code?: unknown }).code)
					: undefined;
			if (code !== "ELOCKED" || attempt === MAX_ATTEMPTS) throw error;
			lastError = error;
			const start = Date.now();
			while (Date.now() - start < RETRY_DELAY_MS) {
				// 同步等待：调用方是同步 API，不能改成异步。
			}
		}
	}

	if (!release) {
		throw lastError instanceof Error ? lastError : new Error(`无法获取文件锁：${file}`);
	}
	try {
		return fn();
	} finally {
		release();
	}
}
