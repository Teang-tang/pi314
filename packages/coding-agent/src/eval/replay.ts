/**
 * L2 轨迹回放：不调用模型，只校验会话 JSONL 的结构不变量。
 *
 * 检查项：
 * - 有且只有一个 session 头
 * - entry id 唯一、parentId 都能解析（树不断链）
 * - 每个 toolResult 都能找到对应的 toolCall
 * - compaction 的 firstKeptEntryId 存在
 *
 * 这些不变量一旦被破坏，说明 loop、压缩或持久化有 bug——比“日志看起来对”可靠。
 */

import { readFileSync } from "node:fs";
import { errorMessage } from "@earendil-works/pi-ai";
import { type FileEntry, parseSessionEntries, type SessionEntry } from "../core/session-manager.ts";

export interface ReplayFinding {
	ok: boolean;
	errors: string[];
}

function isMessageEntry(entry: SessionEntry): entry is SessionEntry & { type: "message" } {
	return entry.type === "message";
}

/** 校验已解析的会话条目（不含头部）。 */
export function validateSessionEntries(entries: readonly SessionEntry[]): ReplayFinding {
	const errors: string[] = [];
	const ids = new Set<string>();

	for (const entry of entries) {
		if (!entry.id) {
			errors.push(`存在缺少 id 的条目（type=${entry.type}）`);
			continue;
		}
		if (ids.has(entry.id)) errors.push(`重复的 entry id：${entry.id}`);
		ids.add(entry.id);
	}

	const toolCallIds = new Set<string>();
	for (const entry of entries) {
		if (!isMessageEntry(entry)) continue;
		const message = entry.message;
		if (message.role !== "assistant") continue;
		for (const block of message.content) {
			if (block.type === "toolCall") toolCallIds.add(block.id);
		}
	}

	for (const entry of entries) {
		if (entry.parentId !== null && !ids.has(entry.parentId)) {
			errors.push(`悬空的 parentId：${entry.id} -> ${entry.parentId}`);
		}
		if (isMessageEntry(entry) && entry.message.role === "toolResult") {
			if (!toolCallIds.has(entry.message.toolCallId)) {
				errors.push(`toolResult 找不到对应 toolCall：${entry.message.toolCallId}`);
			}
		}
		if (entry.type === "compaction" && !ids.has(entry.firstKeptEntryId)) {
			errors.push(`compaction 的 firstKeptEntryId 不存在：${entry.firstKeptEntryId}`);
		}
	}

	return { ok: errors.length === 0, errors };
}

/** 校验一个会话文件；返回值直接用于 CLI 退出码。 */
export function validateSessionFile(file: string): ReplayFinding {
	let entries: FileEntry[];
	try {
		entries = parseSessionEntries(readFileSync(file, "utf-8"));
	} catch (error) {
		return { ok: false, errors: [`读取失败：${errorMessage(error)}`] };
	}
	if (entries.length === 0) return { ok: false, errors: ["会话文件为空"] };

	const header = entries[0];
	const errors: string[] = [];
	if (header.type !== "session") errors.push("第一条不是 session 头");

	const body: SessionEntry[] = [];
	for (const entry of entries) {
		if (entry.type === "session") continue;
		body.push(entry);
	}
	const finding = validateSessionEntries(body);
	return { ok: errors.length === 0 && finding.ok, errors: [...errors, ...finding.errors] };
}
