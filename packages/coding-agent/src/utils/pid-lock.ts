/**
 * 基于 PID 文件的单实例锁。
 *
 * 会话写锁（writer-lock）与飞书网关单实例锁（gateway/feishu/lock）原本各写了一份
 * 「读 owner → process.kill(pid, 0) 探活 → 写入自身 PID → 释放时校验再删除」的逻辑，
 * 存活判断的 EPERM 特例也只在一处写对过。这里收敛成唯一实现。
 */

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface PidLock {
	release(): void;
}

/** 进程存活判定：ESRCH 视为已退出，EPERM 说明进程仍在但无权限发信号。 */
export function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** 拿不到锁（另一个存活进程持有）时返回 undefined。 */
export function acquirePidLock(lockPath: string): PidLock | undefined {
	if (existsSync(lockPath)) {
		try {
			const owner = Number(readFileSync(lockPath, "utf-8").trim());
			if (Number.isInteger(owner) && owner > 0 && isProcessAlive(owner)) return undefined;
		} catch {
			// 损坏的锁文件按过期处理。
		}
	}
	mkdirSync(dirname(lockPath), { recursive: true });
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
