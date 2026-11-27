/**
 * 原子写：先写同目录临时文件并 fsync，再 rename 覆盖目标。
 *
 * 进程在写入中途被杀死时，目标文件保持旧内容，不会截断或变空。
 * 适用于所有「整文件重写」的 JSON / Markdown 状态文件；不适用于 append-only 的会话日志。
 */

import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { dirname } from "node:path";

export interface AtomicWriteOptions {
	/** 文件权限，例如 auth.json 用 0o600。Windows 上会被忽略。 */
	mode?: number;
}

/** 原子地把 `data` 写入 `file`。失败时清理临时文件并抛出原错误。 */
export function atomicWriteFileSync(file: string, data: string, options: AtomicWriteOptions = {}): void {
	mkdirSync(dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
	let fd: number | undefined;
	try {
		fd = openSync(temp, "w", options.mode ?? 0o644);
		writeSync(fd, data);
		fsyncSync(fd);
		closeSync(fd);
		fd = undefined;
		// 同一目录内的 rename 是原子的；Windows 上也会覆盖已存在的目标。
		renameSync(temp, file);
	} catch (error) {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {
				// 已关闭或不可用。
			}
		}
		try {
			unlinkSync(temp);
		} catch {
			// 临时文件不存在或已被清理。
		}
		throw error;
	}
}
