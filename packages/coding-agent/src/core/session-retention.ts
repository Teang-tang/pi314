/**
 * 会话保留策略：按“条数 + 年龄”双阈值清理历史会话，避免磁盘单调增长。
 *
 * 规则：保留最近 N 个会话文件；超出 N 且修改时间早于 maxAgeDays 的才删除。
 * 两个条件同时满足才删，避免误删最近的重要会话。
 * 环境变量：PI_SESSION_KEEP（默认 200）、PI_SESSION_MAX_AGE_DAYS（默认 30）；
 * PI_SESSION_RETENTION=0 关闭。
 */

import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

export interface SessionRetentionOptions {
	keep: number;
	maxAgeDays: number;
	/** 永不删除的文件（通常是当前会话）。 */
	protectedPaths?: readonly string[];
	now?: number;
}

export interface SessionRetentionSettings {
	enabled: boolean;
	keep: number;
	maxAgeDays: number;
}

export function readSessionRetentionSettings(): SessionRetentionSettings {
	if (process.env.PI_SESSION_RETENTION === "0") return { enabled: false, keep: 0, maxAgeDays: 0 };
	const keep = Number(process.env.PI_SESSION_KEEP ?? 200);
	const maxAgeDays = Number(process.env.PI_SESSION_MAX_AGE_DAYS ?? 30);
	return {
		enabled: true,
		keep: Number.isFinite(keep) && keep >= 1 ? Math.floor(keep) : 200,
		maxAgeDays: Number.isFinite(maxAgeDays) && maxAgeDays >= 1 ? maxAgeDays : 30,
	};
}

/** 删除满足保留策略的会话文件，返回被删除的路径。 */
export function pruneSessions(sessionDir: string, options: SessionRetentionOptions): string[] {
	const now = options.now ?? Date.now();
	const protectedPaths = new Set(options.protectedPaths ?? []);
	let files: Array<{ path: string; mtimeMs: number }>;
	try {
		files = readdirSync(sessionDir)
			.filter((name) => name.endsWith(".jsonl"))
			.map((name) => {
				const path = join(sessionDir, name);
				return { path, mtimeMs: statSync(path).mtimeMs };
			});
	} catch {
		return [];
	}

	files.sort((a, b) => b.mtimeMs - a.mtimeMs);
	const maxAgeMs = options.maxAgeDays * 24 * 60 * 60 * 1000;
	const deleted: string[] = [];
	for (let index = options.keep; index < files.length; index++) {
		const file = files[index];
		if (protectedPaths.has(file.path)) continue;
		if (now - file.mtimeMs < maxAgeMs) continue;
		try {
			unlinkSync(file.path);
			deleted.push(file.path);
		} catch {
			// 文件被占用或已删除，跳过。
		}
	}
	return deleted;
}
