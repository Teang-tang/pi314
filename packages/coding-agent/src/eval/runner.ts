/**
 * L3 端到端评测：在临时工作区里让 agent 完成真实任务，跑判定脚本并汇总指标。
 *
 * 指标：pass@1（可重复多次取 pass^k）、平均 token、平均成本、平均轮数、实际用到的工具。
 * 评测本身也计入每日账本，因为它是真实的模型调用。
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Model, Usage } from "@earendil-works/pi-ai";
import { getAgentDir } from "../config.ts";
import { readDailyUsage } from "../core/cost/usage-ledger.ts";
import type { ModelRuntime } from "../core/model-runtime.ts";
import { DefaultResourceLoader } from "../core/resource-loader.ts";
import { createAgentSession } from "../core/sdk.ts";
import { getDefaultSessionDir, SessionManager } from "../core/session-manager.ts";
import { SettingsManager } from "../core/settings-manager.ts";
import type { EvalResult, EvalSummary, EvalTask, EvalUsage } from "./types.ts";

/** 评测只开放基础编码工具，避免 MCP/扩展引入外部状态。 */
const EVAL_TOOLS = ["read", "write", "edit", "bash", "grep", "find", "ls", "plan", "plan_execute"];
const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_MAX_TURNS = 20;
const DEFAULT_REPEAT = 1;

export interface RunEvalOptions {
	tasks: readonly EvalTask[];
	model: Model<any>;
	modelRuntime: ModelRuntime;
	/** 每个任务重复次数，用于观察稳定性（pass^k）。 */
	repeat?: number;
	keepWorkspaces?: boolean;
	timeoutMs?: number;
	maxTurns?: number;
	signal?: AbortSignal;
}

function writeFiles(workspace: string, files: Record<string, string>): void {
	for (const [relativePath, content] of Object.entries(files)) {
		const target = join(workspace, relativePath);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content, "utf-8");
	}
}

function addUsage(total: EvalUsage, usage: Usage): void {
	total.input += usage.input;
	total.output += usage.output;
	total.totalTokens += usage.totalTokens;
	total.cost += usage.cost.total;
}

function measure(messages: readonly AgentMessage[]): {
	turns: number;
	toolCalls: number;
	toolNames: string[];
	usedDelegate: boolean;
	usage: EvalUsage;
} {
	const usage: EvalUsage = { input: 0, output: 0, totalTokens: 0, cost: 0 };
	const toolNames = new Set<string>();
	let turns = 0;
	let toolCalls = 0;
	for (const message of messages) {
		if (message.role === "assistant") {
			turns++;
			addUsage(usage, message.usage);
			for (const block of message.content) {
				if (block.type === "toolCall") {
					toolCalls++;
					toolNames.add(block.name);
				}
			}
		}
	}
	return { turns, toolCalls, toolNames: [...toolNames].sort(), usedDelegate: toolNames.has("delegate"), usage };
}

async function runTask(task: EvalTask, runIndex: number, options: RunEvalOptions): Promise<EvalResult> {
	const workspace = mkdtempSync(join(tmpdir(), `pi-eval-${task.id}-`));
	const modelId = `${options.model.provider}/${options.model.id}`;
	const startedAt = performance.now();
	let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
	let error: string | undefined;
	// 用量以工作区账本增量为准：子代理与 plan_execute 的消耗也记在同一个 cwd 下。
	const beforeUsage = readDailyUsage(workspace);

	try {
		writeFiles(workspace, task.files);

		const settingsManager = SettingsManager.create(workspace, undefined, { projectTrusted: true });
		const resourceLoader = new DefaultResourceLoader({
			cwd: workspace,
			agentDir: getAgentDir(),
			settingsManager,
		});
		await resourceLoader.reload();
		const sessionManager = SessionManager.create(workspace, getDefaultSessionDir(workspace));
		const created = await createAgentSession({
			cwd: workspace,
			modelRuntime: options.modelRuntime,
			settingsManager,
			resourceLoader,
			sessionManager,
			model: options.model,
			tools: EVAL_TOOLS,
		});
		session = created.session;
		session.agent.maxTurns = task.budget?.maxTurns ?? options.maxTurns ?? DEFAULT_MAX_TURNS;

		const timeout = setTimeout(() => void session?.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
		try {
			await session.prompt(task.prompt, { expandPromptTemplates: false });
		} finally {
			clearTimeout(timeout);
		}
	} catch (caught) {
		error = caught instanceof Error ? caught.message : String(caught);
	}

	const messages = session?.messages ?? [];
	const { turns, toolCalls, toolNames, usedDelegate, usage: messageUsage } = measure(messages);
	const afterUsage = readDailyUsage(workspace);
	const usage: EvalUsage = {
		input: Math.max(0, afterUsage.input - beforeUsage.input),
		output: Math.max(0, afterUsage.output - beforeUsage.output),
		totalTokens: Math.max(0, afterUsage.totalTokens - beforeUsage.totalTokens),
		cost: Math.max(0, afterUsage.cost - beforeUsage.cost),
	};
	const effectiveUsage = usage.totalTokens > 0 ? usage : messageUsage;
	let judge = { pass: false, reason: error ? `agent 执行失败：${error}` : "未执行" };
	if (!error) {
		try {
			judge = await task.judge(workspace);
		} catch (caught) {
			judge = { pass: false, reason: `判定脚本失败：${caught instanceof Error ? caught.message : String(caught)}` };
		}
	}

	const transcriptPath = session?.sessionFile;
	session?.dispose();
	if (!options.keepWorkspaces) rmSync(workspace, { recursive: true, force: true });

	return {
		taskId: task.id,
		suite: task.suite,
		description: task.description,
		model: modelId,
		pass: judge.pass,
		reason: judge.reason,
		turns,
		toolCalls,
		toolNames,
		usedDelegate,
		usage: effectiveUsage,
		durationMs: Math.round(performance.now() - startedAt),
		runIndex,
		...(options.keepWorkspaces ? { workspace } : {}),
		...(transcriptPath ? { transcriptPath } : {}),
		...(error ? { error } : {}),
	};
}

/** 顺序执行任务；repeat 控制每个任务的重复次数。 */
export async function runEval(options: RunEvalOptions): Promise<EvalResult[]> {
	const repeat = Math.max(1, options.repeat ?? DEFAULT_REPEAT);
	const results: EvalResult[] = [];
	for (let runIndex = 0; runIndex < repeat; runIndex++) {
		for (const task of options.tasks) {
			if (options.signal?.aborted) return results;
			results.push(await runTask(task, runIndex, options));
		}
	}
	return results;
}

export function summarize(results: readonly EvalResult[]): EvalSummary {
	const runs = results.length;
	const passed = results.filter((result) => result.pass).length;
	const perTask: Record<string, { runs: number; passed: number }> = {};
	const totals = results.reduce(
		(acc, result) => {
			acc.tokens += result.usage.totalTokens;
			acc.cost += result.usage.cost;
			acc.turns += result.turns;
			let entry = perTask[result.taskId];
			if (!entry) {
				entry = { runs: 0, passed: 0 };
				perTask[result.taskId] = entry;
			}
			entry.runs++;
			if (result.pass) entry.passed++;
			return acc;
		},
		{ tokens: 0, cost: 0, turns: 0 },
	);
	return {
		runs,
		passed,
		passRate: runs === 0 ? 0 : passed / runs,
		avgTokens: runs === 0 ? 0 : Math.round(totals.tokens / runs),
		avgCost: runs === 0 ? 0 : totals.cost / runs,
		avgTurns: runs === 0 ? 0 : totals.turns / runs,
		totalCost: totals.cost,
		perTask,
	};
}

/** 终端可读的结果表：按任务聚合（重复运行时显示 x/y）。 */
export function formatReport(results: readonly EvalResult[]): string {
	const byTask = new Map<string, EvalResult[]>();
	for (const result of results) {
		const list = byTask.get(result.taskId) ?? [];
		list.push(result);
		byTask.set(result.taskId, list);
	}

	const rows = [...byTask.entries()].map(([taskId, runs]) => {
		const passed = runs.filter((run) => run.pass).length;
		const avg = runs.reduce(
			(acc, run) => {
				acc.tokens += run.usage.totalTokens;
				acc.cost += run.usage.cost;
				acc.turns += run.turns;
				acc.tools += run.toolCalls;
				acc.ms += run.durationMs;
				return acc;
			},
			{ tokens: 0, cost: 0, turns: 0, tools: 0, ms: 0 },
		);
		const count = runs.length;
		const tools = [...new Set(runs.flatMap((run) => run.toolNames))].join(",") || "-";
		return [
			passed === count ? "PASS" : passed === 0 ? "FAIL" : "MIX",
			taskId,
			runs[0].suite,
			`${passed}/${count}`,
			(avg.turns / count).toFixed(1),
			tools,
			String(Math.round(avg.tokens / count)),
			`$${(avg.cost / count).toFixed(4)}`,
			`${(avg.ms / count / 1000).toFixed(1)}s`,
		];
	});
	const header = ["结果", "任务", "套件", "通过", "轮数", "工具", "tokens", "成本", "耗时"];
	const widths = header.map((title, index) => Math.max(title.length, ...rows.map((row) => row[index].length)));
	const formatRow = (row: readonly string[]): string =>
		row.map((cell, index) => cell.padEnd(widths[index])).join("  ");

	const summary = summarize(results);
	const lines = [formatRow(header), widths.map((width) => "-".repeat(width)).join("  ")];
	for (const row of rows) lines.push(formatRow(row));
	lines.push("");
	lines.push(
		`pass@1：${summary.passed}/${summary.runs}（${(summary.passRate * 100).toFixed(1)}%）；平均 ${summary.avgTokens} tokens / ${summary.avgTurns.toFixed(1)} 轮 / $${summary.avgCost.toFixed(4)}；总成本 $${summary.totalCost.toFixed(4)}`,
	);
	for (const result of results.filter((entry) => !entry.pass)) {
		lines.push(`- ${result.taskId}#${result.runIndex} 未通过：${result.reason.split("\n").join(" ")}`);
	}
	return lines.join("\n");
}

interface PreviousRunFile {
	model?: string;
	results?: Array<{ taskId?: string; pass?: boolean; usage?: { totalTokens?: number; cost?: number } }>;
}

/** 与上一次结果对比：每个任务的通过率与平均 token/成本变化。 */
export function compareRuns(previous: PreviousRunFile, current: readonly EvalResult[]): string[] {
	const previousByTask = new Map<string, { runs: number; passed: number; tokens: number; cost: number }>();
	for (const result of previous.results ?? []) {
		if (!result.taskId) continue;
		const entry = previousByTask.get(result.taskId) ?? { runs: 0, passed: 0, tokens: 0, cost: 0 };
		entry.runs++;
		if (result.pass) entry.passed++;
		entry.tokens += result.usage?.totalTokens ?? 0;
		entry.cost += result.usage?.cost ?? 0;
		previousByTask.set(result.taskId, entry);
	}
	const currentByTask = new Map<string, { runs: number; passed: number; tokens: number; cost: number }>();
	for (const result of current) {
		const entry = currentByTask.get(result.taskId) ?? { runs: 0, passed: 0, tokens: 0, cost: 0 };
		entry.runs++;
		if (result.pass) entry.passed++;
		entry.tokens += result.usage.totalTokens;
		entry.cost += result.usage.cost;
		currentByTask.set(result.taskId, entry);
	}

	const lines = ["与上次结果对比（通过率 / 平均 tokens / 平均成本）："];
	for (const [taskId, now] of currentByTask) {
		const before = previousByTask.get(taskId);
		const nowRate = now.runs === 0 ? 0 : now.passed / now.runs;
		const nowTokens = now.runs === 0 ? 0 : now.tokens / now.runs;
		const nowCost = now.runs === 0 ? 0 : now.cost / now.runs;
		if (!before || before.runs === 0) {
			lines.push(`- ${taskId}：新任务，${now.passed}/${now.runs}`);
			continue;
		}
		const beforeRate = before.passed / before.runs;
		const beforeTokens = before.tokens / before.runs;
		const beforeCost = before.cost / before.runs;
		const rate = `${(beforeRate * 100).toFixed(0)}% -> ${(nowRate * 100).toFixed(0)}%`;
		const tokens = `${Math.round(beforeTokens)} -> ${Math.round(nowTokens)}`;
		const cost = `$${beforeCost.toFixed(4)} -> $${nowCost.toFixed(4)}`;
		lines.push(`- ${taskId}：${rate}，tokens ${tokens}，成本 ${cost}`);
	}
	return lines;
}
