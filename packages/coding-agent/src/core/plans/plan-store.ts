/**
 * 任务计划存储：`.pi/plans/<sessionId>.json`。
 *
 * 长任务的关键不是“模型记得”，而是有一个可持久化、可被重新注入的结构化计划。
 * 计划在每次请求/压缩时都能回到上下文，避免被压缩或跨轮次丢失。
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME } from "../../config.ts";
import { atomicWriteFileSync } from "../../utils/atomic-write.ts";
import { withFileLockSync } from "../../utils/file-lock.ts";

export type PlanStatus = "pending" | "in_progress" | "completed";

export interface PlanItem {
	content: string;
	status: PlanStatus;
}

interface PlanFile {
	version: 1;
	sessionId: string;
	updatedAt: number;
	items: PlanItem[];
}

function sanitizeId(sessionId: string): string {
	return sessionId.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120) || "default";
}

export function planPath(sessionId: string, cwd = process.cwd()): string {
	return join(cwd, CONFIG_DIR_NAME, "plans", `${sanitizeId(sessionId)}.json`);
}

export function readPlan(sessionId: string, cwd = process.cwd()): PlanItem[] {
	const file = planPath(sessionId, cwd);
	if (!existsSync(file)) return [];
	try {
		const parsed = JSON.parse(readFileSync(file, "utf-8")) as Partial<PlanFile> | null;
		if (!parsed || !Array.isArray(parsed.items)) return [];
		return parsed.items
			.filter(
				(item): item is PlanItem =>
					typeof item === "object" &&
					item !== null &&
					typeof (item as PlanItem).content === "string" &&
					["pending", "in_progress", "completed"].includes((item as PlanItem).status),
			)
			.map((item) => ({ content: item.content, status: item.status }));
	} catch {
		return [];
	}
}

/** 覆盖式更新计划，返回写入后的列表。 */
export function updatePlan(sessionId: string, items: readonly PlanItem[], cwd = process.cwd()): PlanItem[] {
	const normalized = items
		.map((item) => ({ content: item.content.trim(), status: item.status }))
		.filter((item) => item.content.length > 0);
	const file = planPath(sessionId, cwd);
	withFileLockSync(file, () => {
		const payload: PlanFile = { version: 1, sessionId, updatedAt: Date.now(), items: normalized };
		atomicWriteFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
	});
	return normalized;
}

/** 给模型看的清单。 */
export function formatPlan(items: readonly PlanItem[]): string {
	if (items.length === 0) return "(计划为空)";
	const mark = (status: PlanStatus): string =>
		status === "completed" ? "[x]" : status === "in_progress" ? "[~]" : "[ ]";
	return items.map((item) => `- ${mark(item.status)} ${item.content}`).join("\n");
}

/** 注入系统提示/压缩摘要时使用的带说明版本。 */
export function formatPlanForPrompt(items: readonly PlanItem[]): string {
	if (items.length === 0) return "";
	const done = items.filter((item) => item.status === "completed").length;
	return [
		`当前任务计划（${done}/${items.length} 完成）：`,
		formatPlan(items),
		"规则：开始一项前标记 in_progress；验证通过后再标记 completed；未完成前不要声称任务完成。",
	].join("\n");
}
