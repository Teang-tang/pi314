/**
 * plan_execute：真正的 Plan-and-Execute 编排，而不是“在 ReAct 里记个笔记”。
 *
 * 流程：
 *   1. 规划器（无工具的独立子代理）把任务拆成 3–8 步，每步带可运行验收命令
 *   2. 执行器（独立上下文子代理）只做当前步骤，结束时输出 VERIFY: PASS / FAIL
 *   3. PASS → 标记完成；FAIL → 带着失败证据重新规划剩余步骤（有上限）
 *   4. 全部完成或预算耗尽后返回结构化结果
 *
 * 计划持久化在 .pi/plans/，与 plan 工具共用；主会话只拿到摘要，中间过程不进主上下文。
 * 执行器的写操作/命令继承主会话的 beforeToolCall 审批门，不绕过确认。
 */

import {
	type AfterToolCallContext,
	type AfterToolCallResult,
	type AgentTool,
	type BeforeToolCallContext,
	type BeforeToolCallResult,
	runSubagent,
	type StreamFn,
} from "@earendil-works/pi-agent-core";
import type { Model, Usage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { recordUsage } from "../cost/usage-ledger.ts";
import type { ToolDefinition } from "../extensions/types.ts";
import { type PlanItem, updatePlan } from "../plans/plan-store.ts";

export interface PlanStep {
	title: string;
	detail: string;
	/** 可运行的验收命令；空字符串表示靠执行器自检。 */
	acceptance: string;
}

const PLANNER_SYSTEM = `你是任务规划器。把用户任务拆成 3–8 个可独立执行、可验证的步骤。
每一步：目标是单一动作，验收是能运行的命令（例如 node test.js），不要写"检查一下"这类不可执行的验收。
只输出严格 JSON，不要解释，不要代码围栏：
{"steps":[{"title":"...","detail":"...","acceptance":"..."}]}`;

const EXECUTOR_SYSTEM = `你是步骤执行器。只完成当前步骤，不要扩大范围。
- 先用 read/grep/find 了解现状，再修改
- 如果有验收命令，必须运行它并确认通过
- 最后一行必须输出：VERIFY: PASS 或 VERIFY: FAIL
- 只有验收通过（或没有验收命令且你确认完成）才能写 PASS`;

const MAX_STEPS_LIMIT = 8;
const DEFAULT_MAX_STEPS = 6;
const DEFAULT_MAX_TURNS_PER_STEP = 12;
const DEFAULT_STEP_TIMEOUT_MS = 150_000;
const DEFAULT_MAX_REPLANS = 2;
const PLANNER_TIMEOUT_MS = 60_000;

export interface PlanExecuteOptions {
	cwd: string;
	parentModel: () => Model<any>;
	resolveModel: (spec: string) => Model<any> | undefined;
	streamFn: StreamFn;
	/** 按工具名构造执行器可用的工具；不应包含 plan_execute / delegate 自身。 */
	buildTools: (names: string[]) => AgentTool<any>[];
	getSessionId: () => string;
	beforeToolCall?: (context: BeforeToolCallContext, signal?: AbortSignal) => Promise<BeforeToolCallResult | undefined>;
	afterToolCall?: (context: AfterToolCallContext, signal?: AbortSignal) => Promise<AfterToolCallResult | undefined>;
	maxSteps?: number;
	maxTurnsPerStep?: number;
	stepTimeoutMs?: number;
	maxReplans?: number;
}

const planExecuteSchema = Type.Object({
	task: Type.String({ description: "要完成的完整任务，自包含：目标、约束、验收标准。" }),
	model: Type.Optional(
		Type.String({ description: "覆盖规划与执行所用模型，格式 provider/model；机械任务可用便宜模型。" }),
	),
});

export interface PlanExecuteDetails {
	completed: number;
	total: number;
	replans: number;
	steps: Array<{ title: string; status: "completed" | "failed"; note: string }>;
	usage: Usage;
}

const EMPTY_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function addUsage(total: Usage, usage: Usage): void {
	total.input += usage.input;
	total.output += usage.output;
	total.cacheRead += usage.cacheRead;
	total.cacheWrite += usage.cacheWrite;
	total.totalTokens += usage.totalTokens;
	total.cost.input += usage.cost.input;
	total.cost.output += usage.cost.output;
	total.cost.cacheRead += usage.cost.cacheRead;
	total.cost.cacheWrite += usage.cost.cacheWrite;
	total.cost.total += usage.cost.total;
}

/** 从规划器输出里抽出 JSON 计划；非法输出返回 undefined。 */
export function parsePlanResponse(text: string): PlanStep[] | undefined {
	const match = /\{[\s\S]*\}/.exec(text);
	if (!match) return undefined;
	try {
		const parsed = JSON.parse(match[0]) as { steps?: unknown };
		if (!Array.isArray(parsed.steps)) return undefined;
		const steps: PlanStep[] = [];
		for (const raw of parsed.steps) {
			if (typeof raw !== "object" || raw === null) continue;
			const step = raw as { title?: unknown; detail?: unknown; acceptance?: unknown };
			if (typeof step.title !== "string" || step.title.trim().length === 0) continue;
			steps.push({
				title: step.title.trim(),
				detail: typeof step.detail === "string" ? step.detail.trim() : step.title.trim(),
				acceptance: typeof step.acceptance === "string" ? step.acceptance.trim() : "",
			});
			if (steps.length >= MAX_STEPS_LIMIT) break;
		}
		return steps.length > 0 ? steps : undefined;
	} catch {
		return undefined;
	}
}

/** 读取执行器最后一条 VERIFY 标记；没有标记视为失败（防止模型“自我感觉完成”）。 */
export function parseVerify(summary: string): "PASS" | "FAIL" {
	const matches = summary.match(/VERIFY:\s*(PASS|FAIL)/gi);
	const last = matches?.at(-1);
	return last?.toUpperCase().includes("PASS") ? "PASS" : "FAIL";
}

function toPlanItems(steps: readonly PlanStep[], statuses: PlanItem["status"][]): PlanItem[] {
	return steps.map((step, index) => ({ content: step.title, status: statuses[index] ?? "pending" }));
}

export function createPlanExecuteToolDefinition(
	options: PlanExecuteOptions,
): ToolDefinition<typeof planExecuteSchema, PlanExecuteDetails> {
	const maxSteps = Math.min(options.maxSteps ?? DEFAULT_MAX_STEPS, MAX_STEPS_LIMIT);
	const maxTurnsPerStep = options.maxTurnsPerStep ?? DEFAULT_MAX_TURNS_PER_STEP;
	const stepTimeoutMs = options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
	const maxReplans = options.maxReplans ?? DEFAULT_MAX_REPLANS;
	const executorTools = options.buildTools(["read", "write", "edit", "bash", "grep", "find", "ls"]);

	const callPlanner = async (
		model: Model<any>,
		prompt: string,
	): Promise<{ steps: PlanStep[]; usage: Usage } | undefined> => {
		const result = await runSubagent(prompt, {
			model,
			streamFn: options.streamFn,
			systemPrompt: PLANNER_SYSTEM,
			tools: [],
			maxTurns: 1,
			timeoutMs: PLANNER_TIMEOUT_MS,
		});
		const steps = parsePlanResponse(result.summary);
		return steps ? { steps, usage: result.usage } : undefined;
	};

	return {
		name: "plan_execute",
		label: "Plan & execute",
		description:
			"用 Plan-and-Execute 方式完成复杂任务：先独立规划成可验证步骤，再逐步在隔离上下文里执行，失败会自动重新规划。适合 3 步以上、需要多轮工具调用、希望过程可审计的任务。简单任务直接做，不要用它。",
		parameters: planExecuteSchema,
		execute: async (_toolCallId, params, signal, onUpdate) => {
			const task = params.task.trim();
			if (!task) throw new Error("task 不能为空");
			const model = params.model ? options.resolveModel(params.model) : options.parentModel();
			if (!model) throw new Error(`无法解析模型：${params.model}。格式 provider/model。`);

			const usage: Usage = structuredClone(EMPTY_USAGE);
			const sessionId = options.getSessionId();
			const completedNotes: string[] = [];
			let replans = 0;
			let steps: PlanStep[] = [];
			let total = 0;
			let completed = 0;
			let failed = false;

			const progress = (text: string): void => {
				onUpdate?.({ content: [{ type: "text", text }], details: {} as PlanExecuteDetails });
			};

			// 1. 规划
			progress("规划中…");
			const planned = await callPlanner(model, `任务：${task}\n\n工作目录：${options.cwd}\n请输出计划 JSON。`);
			if (!planned) throw new Error("规划失败：模型没有返回合法 JSON 计划");
			addUsage(usage, planned.usage);
			steps = planned.steps.slice(0, maxSteps);
			total = steps.length;
			updatePlan(
				sessionId,
				toPlanItems(
					steps,
					steps.map(() => "pending"),
				),
				options.cwd,
			);

			// 2. 逐步执行
			for (let index = 0; index < steps.length; index++) {
				if (signal?.aborted) {
					failed = true;
					break;
				}
				const step = steps[index];
				progress(`步骤 ${index + 1}/${steps.length}：${step.title}`);
				updatePlan(
					sessionId,
					toPlanItems(
						steps,
						steps.map((_, position) =>
							position < index ? "completed" : position === index ? "in_progress" : "pending",
						),
					),
					options.cwd,
				);

				const brief = [
					`整体任务：${task}`,
					completedNotes.length > 0 ? `已完成步骤：\n${completedNotes.join("\n")}` : "",
					`当前步骤：${step.title}`,
					step.detail,
					step.acceptance ? `验收命令：${step.acceptance}（必须运行并确认通过）` : "",
				]
					.filter(Boolean)
					.join("\n\n");

				const executed = await runSubagent(brief, {
					model,
					streamFn: options.streamFn,
					systemPrompt: EXECUTOR_SYSTEM,
					tools: executorTools,
					maxTurns: maxTurnsPerStep,
					timeoutMs: stepTimeoutMs,
					beforeToolCall: options.beforeToolCall,
					afterToolCall: options.afterToolCall,
					signal,
				});
				addUsage(usage, executed.usage);
				const verdict = parseVerify(executed.summary);

				if (verdict === "PASS") {
					completed++;
					completedNotes.push(`- ${step.title}：${executed.summary.slice(0, 300)}`);
					updatePlan(
						sessionId,
						toPlanItems(
							steps,
							steps.map((_, position) => (position <= index ? "completed" : "pending")),
						),
						options.cwd,
					);
					continue;
				}

				// 3. 失败 → 重新规划剩余步骤
				if (replans >= maxReplans) {
					failed = true;
					break;
				}
				replans++;
				progress(`步骤「${step.title}」未通过，重新规划剩余步骤…`);
				const replanned = await callPlanner(
					model,
					[
						`整体任务：${task}`,
						`已完成：\n${completedNotes.join("\n") || "(无)"}`,
						`失败步骤：${step.title}`,
						`失败原因：\n${executed.summary.slice(0, 1200)}`,
						`已用重规划次数：${replans}/${maxReplans}`,
						"请只输出剩余步骤的 JSON（不要重复已完成的步骤）。",
					].join("\n\n"),
				);
				if (!replanned) {
					failed = true;
					break;
				}
				addUsage(usage, replanned.usage);
				const remaining = replanned.steps.slice(0, Math.max(1, maxSteps - completed));
				steps = [...steps.slice(0, index), ...remaining];
				total = completed + remaining.length;
				updatePlan(
					sessionId,
					toPlanItems(
						steps,
						steps.map((_, position) =>
							position < index ? "completed" : position === index ? "in_progress" : "pending",
						),
					),
					options.cwd,
				);
				index--; // 用新计划替换当前步骤后重试
			}

			recordUsage(usage, options.cwd);
			const allDone = !failed && completed >= total && total > 0;
			const summaryLines = [
				allDone ? `已完成计划：${completed}/${total} 步` : `计划未完成：${completed}/${total} 步`,
				...completedNotes,
				replans > 0 ? `重规划 ${replans} 次` : "",
				`${usage.totalTokens} tokens · $${usage.cost.total.toFixed(4)}`,
			].filter(Boolean);
			const details: PlanExecuteDetails = {
				completed,
				total,
				replans,
				steps: steps.map((step, position) => ({
					title: step.title,
					status: position < completed ? "completed" : "failed",
					note: "",
				})),
				usage,
			};
			return {
				content: [{ type: "text", text: summaryLines.join("\n") }],
				details,
				structuredContent: {
					completed,
					total,
					replans,
					tokens: usage.totalTokens,
					cost: usage.cost.total,
				},
				usage,
				...(allDone ? {} : { isError: true }),
			};
		},
	};
}
