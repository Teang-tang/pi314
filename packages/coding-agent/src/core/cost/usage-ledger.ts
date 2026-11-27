/**
 * 每日用量账本与预算检查。
 *
 * - 账本：`.pi/usage/YYYY-MM-DD.json`，按本地日期分文件，读改写加锁、原子替换
 * - 预算：`PI_DAILY_TOKEN_BUDGET` / `PI_DAILY_COST_BUDGET`（美元），0 或未设置表示不限制
 * - 检查发生在每次用户请求开始前与每轮工具循环结束时，超限就停，不靠模型自觉
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import { CONFIG_DIR_NAME } from "../../config.ts";
import { atomicWriteFileSync } from "../../utils/atomic-write.ts";
import { withFileLockSync } from "../../utils/file-lock.ts";

export interface DailyUsage {
	date: string;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	cost: number;
	updatedAt: number;
}

export interface BudgetLimits {
	tokens?: number;
	cost?: number;
}

export interface BudgetStatus {
	date: string;
	used: DailyUsage;
	limits: BudgetLimits;
	exceeded?: "tokens" | "cost";
	remainingTokens?: number;
	remainingCost?: number;
}

function localDate(now = new Date()): string {
	const month = String(now.getMonth() + 1).padStart(2, "0");
	const day = String(now.getDate()).padStart(2, "0");
	return `${now.getFullYear()}-${month}-${day}`;
}

function usagePath(cwd: string, date: string): string {
	return join(cwd, CONFIG_DIR_NAME, "usage", `${date}.json`);
}

function emptyUsage(date: string): DailyUsage {
	return {
		date,
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: 0,
		updatedAt: 0,
	};
}

/** 读取某天的用量；文件不存在或损坏时返回空账本。 */
export function readDailyUsage(cwd = process.cwd(), date = localDate()): DailyUsage {
	const file = usagePath(cwd, date);
	if (!existsSync(file)) return emptyUsage(date);
	try {
		const parsed = JSON.parse(readFileSync(file, "utf-8")) as Partial<DailyUsage> | null;
		if (!parsed || typeof parsed !== "object") return emptyUsage(date);
		return {
			date,
			input: Number(parsed.input ?? 0),
			output: Number(parsed.output ?? 0),
			cacheRead: Number(parsed.cacheRead ?? 0),
			cacheWrite: Number(parsed.cacheWrite ?? 0),
			totalTokens: Number(parsed.totalTokens ?? 0),
			cost: Number(parsed.cost ?? 0),
			updatedAt: Number(parsed.updatedAt ?? 0),
		};
	} catch {
		return emptyUsage(date);
	}
}

/** 记录一次模型调用的用量。 */
export function recordUsage(usage: Usage, cwd = process.cwd()): DailyUsage {
	const date = localDate();
	const file = usagePath(cwd, date);
	return withFileLockSync(file, () => {
		const current = readDailyUsage(cwd, date);
		const next: DailyUsage = {
			...current,
			input: current.input + usage.input,
			output: current.output + usage.output,
			cacheRead: current.cacheRead + usage.cacheRead,
			cacheWrite: current.cacheWrite + usage.cacheWrite,
			totalTokens: current.totalTokens + usage.totalTokens,
			cost: current.cost + usage.cost.total,
			updatedAt: Date.now(),
		};
		atomicWriteFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
		return next;
	});
}

function readLimit(name: string): number | undefined {
	const parsed = Number(process.env[name] ?? 0);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export function readBudgetLimits(): BudgetLimits {
	const tokens = readLimit("PI_DAILY_TOKEN_BUDGET");
	const cost = readLimit("PI_DAILY_COST_BUDGET");
	return { ...(tokens ? { tokens } : {}), ...(cost ? { cost } : {}) };
}

/** 当前日期、已用量、上限与剩余额度。 */
export function checkBudget(cwd = process.cwd(), date = localDate()): BudgetStatus {
	const used = readDailyUsage(cwd, date);
	const limits = readBudgetLimits();
	const tokenExceeded = limits.tokens !== undefined && used.totalTokens >= limits.tokens;
	const costExceeded = limits.cost !== undefined && used.cost >= limits.cost;
	return {
		date,
		used,
		limits,
		...(tokenExceeded ? { exceeded: "tokens" as const } : costExceeded ? { exceeded: "cost" as const } : {}),
		...(limits.tokens !== undefined ? { remainingTokens: Math.max(0, limits.tokens - used.totalTokens) } : {}),
		...(limits.cost !== undefined ? { remainingCost: Math.max(0, limits.cost - used.cost) } : {}),
	};
}

/** 给用户看的简短用量说明。 */
export function formatBudgetStatus(status: BudgetStatus): string {
	const tokens = status.used.totalTokens.toLocaleString("en-US");
	const cost = `$${status.used.cost.toFixed(4)}`;
	if (status.limits.tokens === undefined && status.limits.cost === undefined) {
		return `今日用量（${status.date}）：${tokens} tokens，${cost}。未设置预算上限。`;
	}
	const lines = [`今日用量（${status.date}）`];
	lines.push(
		status.limits.tokens !== undefined
			? `tokens：${tokens} / ${status.limits.tokens.toLocaleString("en-US")}`
			: `tokens：${tokens}（不限）`,
	);
	lines.push(
		status.limits.cost !== undefined ? `成本：${cost} / $${status.limits.cost.toFixed(2)}` : `成本：${cost}（不限）`,
	);
	if (status.exceeded) lines.push(status.exceeded === "tokens" ? "已超出 token 预算。" : "已超出成本预算。");
	return lines.join("\n");
}
