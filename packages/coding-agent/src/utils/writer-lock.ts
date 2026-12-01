/**
 * 单写者锁：同一个会话文件同时只允许一个进程持有写权。
 *
 * 会话是 append-only JSONL，但两个进程同时追加会各自维护 leafId，产生分叉与丢更新。
 * PID 细节统一在 `pid-lock.ts`，这里只负责把锁文件定位到 `${sessionFile}.writer`。
 */

import { acquirePidLock, type PidLock } from "./pid-lock.ts";

export type WriterLock = PidLock;

/** 拿不到锁（另一个存活进程持有）时返回 undefined。 */
export function acquireWriterLock(file: string): WriterLock | undefined {
	return acquirePidLock(`${file}.writer`);
}
