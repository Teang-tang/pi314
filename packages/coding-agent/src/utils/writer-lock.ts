/**
 * 单写者锁：同一个会话文件同时只允许一个进程持有写权。
 *
 * 会话是 append-only JSONL，但两个进程同时追加会各自维护 leafId，产生分叉与丢更新。
 * 实现刻意保持简单：PID 文件 + 存活探测，不做心跳；
 * 进程崩溃后下一次打开会根据 PID 是否存活自动接管。
 */

import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";

export interface WriterLock {
	release(): void;
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** 拿不到锁（另一个存活进程持有）时返回 undefined。 */
export function acquireWriterLock(file: string): WriterLock | undefined {
	const lockPath = `${file}.writer`;
	if (existsSync(lockPath)) {
		try {
			const owner = Number(readFileSync(lockPath, "utf-8").trim());
			if (Number.isInteger(owner) && owner > 0 && isAlive(owner)) return undefined;
		} catch {
			// 损坏的锁文件按过期处理。
		}
	}
	writeFileSync(lockPath, String(process.pid), "utf-8");
	return {
		release(): void {
			try {
				if (readFileSync(lockPath, "utf-8").trim() === String(process.pid)) unlinkSync(lockPath);
			} catch {
				// 已被清理或不可读。
			}
		},
	};
}
