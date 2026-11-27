/**
 * L3 端到端评测：在临时工作区里让 agent 完成真实任务，跑判定脚本并汇总指标。
 *
 * 指标：pass@1、平均 token、平均成本、平均轮数。评测本身也计入每日账本，
 * 因为它是真实的模型调用；跑评测前请确认预算或临时调高上限。
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Model, Usage } from "@earendil-works/pi-ai";
import { getAgentDir } from "../config.ts";
import type { ModelRuntime } from "../core/model-runtime.ts";
import { DefaultResourceLoader } from "../core/resource-loader.ts";
import { createAgentSession } from "../core/sdk.ts";
import { getDefaultSessionDir, SessionManager } from "../core/session-manager.ts";
import { SettingsManager } from "../core/settings-manager.ts";
import type { EvalResult, EvalSummary, EvalTask, EvalUsage } from "./types.ts";

/** 评测只开放基础编码工具，避免 MCP/扩展引入外部状态。 */
const EVAL_TOOLS = ["read", "write", "edit", "bash", "grep", "find", "ls"];
const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_MAX_TURNS = 20;

export interface RunEvalOptions {
	tasks: readonly EvalTask[];
	model: Model<any>;
	modelRuntime: ModelRuntime;
	/** 保留临时工作区，便于排查失败。 */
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

function measure(messages: readonly AgentMessage[]): { turns: number; toolCalls: number; usage: EvalUsage } {
	const usage: EvalUsage = { input: 0, output: 0, totalTokens: 0, cost: 0 };
	let turns = 0;
	let toolCalls = 0;
	for (const message of messages) {
		if (message.role === "assistant") {
			turns++;
			addUsage(usage, message.usage);
		} else if (message.role === "toolResult") {
			toolCalls++;
		}
	}
	return { turns, toolCalls, usage };
}

async function runTask(task: EvalTask, options: RunEvalOptions): Promise<EvalResult> {
	const workspace = mkdtempSync(join(tmpdir(), `pi-eval-${task.id}-`));
	const modelId = `${options.model.provider}/${options.model.id}`;
	const startedAt = performance.now();
	let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
	let error: string | undefined;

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
		session.agent.maxTurns = options.maxTurns ?? DEFAULT_MAX_TURNS;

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
	const { turns, toolCalls, usage } = measure(messages);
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
		description: task.description,
		model: modelId,
		pass: judge.pass,
		reason: judge.reason,
		turns,
		toolCalls,
		usage,
		durationMs: Math.round(performance.now() - startedAt),
		...(options.keepWorkspaces ? { workspace } : {}),
		...(transcriptPath ? { transcriptPath } : {}),
		...(error ? { error } : {}),
	};
}

/** 顺序执行任务，返回每个任务的结果。 */
export async function runEval(options: RunEvalOptions): Promise<EvalResult[]> {
	const results: EvalResult[] = [];
	for (const task of options.tasks) {
		if (options.signal?.aborted) break;
		results.push(await runTask(task, options));
	}
	return results;
}

export function summarize(results: readonly EvalResult[]): EvalSummary {
	const total = results.length;
	const passed = results.filter((result) => result.pass).length;
	const sum = results.reduce(
		(acc, result) => {
			acc.tokens += result.usage.totalTokens;
			acc.cost += result.usage.cost;
			acc.turns += result.turns;
			return acc;
		},
		{ tokens: 0, cost: 0, turns: 0 },
	);
	return {
		total,
		passed,
		passRate: total === 0 ? 0 : passed / total,
		avgTokens: total === 0 ? 0 : Math.round(sum.tokens / total),
		avgCost: total === 0 ? 0 : sum.cost / total,
		avgTurns: total === 0 ? 0 : sum.turns / total,
		totalCost: sum.cost,
	};
}

/** 终端可读的结果表。 */
export function formatReport(results: readonly EvalResult[]): string {
	const rows = results.map((result) => [
		result.pass ? "PASS" : "FAIL",
		result.taskId,
		String(result.turns),
		String(result.toolCalls),
		String(result.usage.totalTokens),
		`$${result.usage.cost.toFixed(4)}`,
		`${(result.durationMs / 1000).toFixed(1)}s`,
	]);
	const header = ["结果", "任务", "轮数", "工具", "tokens", "成本", "耗时"];
	const widths = header.map((title, index) => Math.max(title.length, ...rows.map((row) => row[index].length)));
	const formatRow = (row: readonly string[]): string =>
		row.map((cell, index) => cell.padEnd(widths[index])).join("  ");

	const summary = summarize(results);
	const lines = [formatRow(header), widths.map((width) => "-".repeat(width)).join("  ")];
	for (const row of rows) lines.push(formatRow(row));
	lines.push("");
	lines.push(
		`pass@1：${summary.passed}/${summary.total}（${(summary.passRate * 100).toFixed(1)}%）；平均 ${summary.avgTokens} tokens / ${summary.avgTurns.toFixed(1)} 轮 / $${summary.avgCost.toFixed(4)}；总成本 $${summary.totalCost.toFixed(4)}`,
	);
	for (const result of results.filter((entry) => !entry.pass)) {
		lines.push(`- ${result.taskId} 未通过：${result.reason.split("\n").join(" ")}`);
	}
	return lines.join("\n");
}
