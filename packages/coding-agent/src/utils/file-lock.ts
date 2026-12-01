/**
 * 跨进程文件锁：把「读 → 改 → 写」包在一次锁内，避免终端与网关同时写同一份状态文件时丢更新。
 *
 * settings-manager / auth-storage / trust-manager 原本各自复制了一份
 * 「proper-lockfile + 10 次重试 + 同步自旋等待」的实现，且重试错误码还不一致
 * （只有 auth-storage 处理了 Windows 下的 EPERM）。这里收敛为唯一实现。
 */

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import lockfile from "proper-lockfile";

const MAX_ATTEMPTS = 10;
const RETRY_DELAY_MS = 20;

export interface FileLockOptions {
	/** 解析符号链接后再加锁；默认与 proper-lockfile 一致（true）。 */
	realpath?: boolean;
	/** 自定义锁文件路径；不传时 proper-lockfile 默认使用 `${target}.lock`。 */
	lockfilePath?: string;
	/** 加锁前是否创建目录；默认 true。设为 false 可避免只读场景创建目录。 */
	createParentDir?: boolean;
}

/** Windows 上刚删除的锁目录可能处于 delete pending，mkdir 会短暂返回 EPERM。 */
function isRetryableLockError(error: unknown): boolean {
	const code =
		typeof error === "object" && error !== null && "code" in error
			? String((error as { code?: unknown }).code)
			: undefined;
	return code === "ELOCKED" || (code === "EPERM" && process.platform === "win32");
}

/** 获取锁并返回释放函数；拿不到锁时最多重试 10 次，仍失败则抛出。 */
export function acquireFileLockSync(target: string, options: FileLockOptions = {}): () => void {
	const { realpath = true, lockfilePath, createParentDir = true } = options;
	if (createParentDir) mkdirSync(dirname(target), { recursive: true });

	const lockOptions: { realpath: boolean; lockfilePath?: string } = { realpath };
	if (lockfilePath) lockOptions.lockfilePath = lockfilePath;

	let lastError: unknown;
	for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
		try {
			return lockfile.lockSync(target, lockOptions);
		} catch (error) {
			if (!isRetryableLockError(error) || attempt === MAX_ATTEMPTS) throw error;
			lastError = error;
			const start = Date.now();
			while (Date.now() - start < RETRY_DELAY_MS) {
				// 同步等待：调用方是同步 API，不能改成异步。
			}
		}
	}

	throw lastError instanceof Error ? lastError : new Error(`无法获取文件锁：${target}`);
}

/** 在文件锁内同步执行 `fn`；锁的是目标文件所在目录，目标文件不存在时也能加锁。 */
export function withFileLockSync<T>(file: string, fn: () => T): T {
	const dir = dirname(file);
	mkdirSync(dir, { recursive: true });
	const release = acquireFileLockSync(dir, {
		realpath: false,
		lockfilePath: `${file}.lock`,
		createParentDir: false,
	});
	try {
		return fn();
	} finally {
		release();
	}
}
