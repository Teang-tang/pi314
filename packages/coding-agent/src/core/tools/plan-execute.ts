/**
 * plan_execute：真正的 Plan-and-Execute 编排，而不是“在 ReAct 里记个笔记”。
 *
 * 流程：
 *   1. 规划器（无工具的独立子代理）把任务拆成 3–8 步，每步带可运行验收命令与依赖
 *   2. 执行器（独立上下文子代理）只做当前步骤；彼此独立的步骤并行执行（上限 3）
 *   3. 编排器用同一套 bash 工具运行验收命令（走参数校验与 beforeToolCall 审批门），
 *      按退出码与输出判定成败，不采信执行器自报
 *   4. 失败 → 带分类后的证据重新规划剩余步骤（有上限）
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
	runToolCall,
	type StreamFn,
} from "@earendil-works/pi-agent-core";
import { type AssistantMessage, contentText, type Model, type Usage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { recordUsage } from "../cost/usage-ledger.ts";
import type { ToolDefinition } from "../extensions/types.ts";
import { type PlanItem, updatePlan } from "../plans/plan-store.ts";

export interface PlanStep {
	title: string;
	detail: string;
	/** 可运行的验收命令；空字符串表示靠执行器自检。 */
	acceptance: string;
	/** 依赖的步骤下标（必须小于自身下标）；为空表示可与其它步骤并行。 */
	dependsOn: number[];
}

export type PhaseStatus = "pending" | "running" | "completed" | "failed";

const PLANNER_SYSTEM = `你是任务规划器。你可以先用 read/grep/find/ls 快速查看仓库结构与相关文件，再制定计划。
把用户任务拆成 3–8 个可独立执行、可验证的步骤。
每一步：目标是单一动作；验收必须是能运行的命令（例如 node test.js、npm test），不要写"检查一下"这类不可执行的验收。
dependsOn 是依赖的步骤下标（从 0 开始，只能引用更早的步骤）：
- 真正有顺序依赖时才写，例如"跑测试"依赖"实现功能"
- 彼此独立、可以同时做的步骤写 "dependsOn": []，它们会并行执行
- 并行步骤必须修改不同文件；会改同一个文件的步骤必须串行（后者依赖前者），避免写冲突
只输出严格 JSON，不要解释，不要代码围栏：
{"steps":[{"title":"...","detail":"...","acceptance":"...","dependsOn":[]}]}`;

const EXECUTOR_SYSTEM = `你是步骤执行器。只完成当前步骤，不要扩大范围。
- 先用 read/grep/find 了解现状，再修改
- 验收命令由编排器统一运行，你不需要自己运行
- 最后一行仍输出 VERIFY: PASS 或 VERIFY: FAIL 作为自检，但最终以编排器运行验收命令的结果为准`;

const MAX_STEPS_LIMIT = 8;
const DEFAULT_MAX_STEPS = 6;
const DEFAULT_MAX_TURNS_PER_STEP = 12;
const DEFAULT_STEP_TIMEOUT_MS = 150_000;
const DEFAULT_MAX_REPLANS = 2;
const PLANNER_TIMEOUT_MS = 60_000;
const DEFAULT_VERIFY_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_CONCURRENT_STEPS = 3;
const MAX_CONCURRENT_LIMIT = 5;

/** 验收失败分类，用于给重规划器更准确的原因。 */
export type FailureClass =
	| "none"
	| "blocked"
	| "timeout"
	| "aborted"
	| "command_not_found"
	| "assertion"
	| "nonzero_exit";

export function classifyFailure(exitCode: number, output: string, isError: boolean): FailureClass {
	if (!isError && exitCode === 0) return "none";
	if (/blocked|已取消|未授权/i.test(output)) return "blocked";
	if (/timed out|timeout|ETIMEDOUT/i.test(output)) return "timeout";
	if (/aborted|已中止/i.test(output)) return "aborted";
	if (/command not found|is not recognized as an internal|ENOENT/i.test(output)) return "command_not_found";
	if (/AssertionError|expected .* got|FAIL|Error:/i.test(output)) return "assertion";
	return "nonzero_exit";
}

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
	verifyTimeoutMs?: number;
	/** 独立步骤的并行上限，默认 3，硬上限 5。 */
	maxConcurrentSteps?: number;
	/** 规划器可用的只读工具，默认 read/grep/find/ls。 */
	plannerTools?: string[];
	/** 规划器最多轮到几次（留出查看仓库的余量），默认 4。 */
	plannerMaxTurns?: number;
	/** 仅测试注入；生产路径使用 runSubagent 与真实 bash 验收。 */
	internals?: {
		runSubagent?: typeof runSubagent;
		runAcceptance?: (
			command: string,
			index: number,
			signal?: AbortSignal,
		) => Promise<{ ok: boolean; exitCode: number; output: string; class: FailureClass }>;
	};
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
	phases: number;
	/** 实际发生过并行的批次数量（batch 内步骤数 > 1）。 */
	parallelBatches: number;
	/** 通过验收命令独立验证的步骤数。 */
	verified: number;
	/** 没有验收命令、只能依赖执行器自检的步骤数。 */
	unverified: number;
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
			const step = raw as { title?: unknown; detail?: unknown; acceptance?: unknown; dependsOn?: unknown };
			if (typeof step.title !== "string" || step.title.trim().length === 0) continue;
			const index = steps.length;
			// 缺省依赖前一步（保守、保持原有时序）；显式 [] 才允许并行。
			const declared = Array.isArray(step.dependsOn)
				? step.dependsOn.filter((value): value is number => Number.isInteger(value))
				: [index - 1];
			const dependsOn = [...new Set(declared)].filter((value) => value >= 0 && value < index).sort((a, b) => a - b);
			steps.push({
				title: step.title.trim(),
				detail: typeof step.detail === "string" ? step.detail.trim() : step.title.trim(),
				acceptance: typeof step.acceptance === "string" ? step.acceptance.trim() : "",
				dependsOn,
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

/** 当前可以执行的步骤：pending 且所有依赖已完成。 */
export function computeReadyIndices(
	steps: readonly { dependsOn: readonly number[] }[],
	statuses: readonly PhaseStatus[],
): number[] {
	const ready: number[] = [];
	for (let index = 0; index < steps.length; index++) {
		if (statuses[index] !== "pending") continue;
		if (steps[index].dependsOn.every((dep) => statuses[dep] === "completed")) ready.push(index);
	}
	return ready;
}

export function createPlanExecuteToolDefinition(
	options: PlanExecuteOptions,
): ToolDefinition<typeof planExecuteSchema, PlanExecuteDetails> {
	const maxSteps = Math.min(options.maxSteps ?? DEFAULT_MAX_STEPS, MAX_STEPS_LIMIT);
	const maxTurnsPerStep = options.maxTurnsPerStep ?? DEFAULT_MAX_TURNS_PER_STEP;
	const stepTimeoutMs = options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
	const maxReplans = options.maxReplans ?? DEFAULT_MAX_REPLANS;
	const maxConcurrent = Math.min(options.maxConcurrentSteps ?? DEFAULT_MAX_CONCURRENT_STEPS, MAX_CONCURRENT_LIMIT);
	const executorTools = options.buildTools(["read", "write", "edit", "bash", "grep", "find", "ls"]);
	const plannerTools = options.buildTools(options.plannerTools ?? ["read", "grep", "find", "ls"]);
	const plannerMaxTurns = options.plannerMaxTurns ?? 4;
	const runAgent = options.internals?.runSubagent ?? runSubagent;
	const bashTool = executorTools.find((tool) => tool.name === "bash");
	const verifyTimeoutMs = options.verifyTimeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS;
	const verifierMessage: AssistantMessage = {
		role: "assistant",
		content: [],
		api: "unknown",
		provider: "unknown",
		model: "verifier",
		usage: structuredClone(EMPTY_USAGE),
		stopReason: "stop",
		timestamp: Date.now(),
	};

	/** 用同一套 bash 工具运行验收命令：参数校验、beforeToolCall 审批都会生效。 */
	const runAcceptanceImpl = async (
		command: string,
		index: number,
		signal?: AbortSignal,
	): Promise<{ ok: boolean; exitCode: number; output: string; class: FailureClass }> => {
		if (!bashTool) {
			return { ok: false, exitCode: 1, output: "没有可用的 bash 工具执行验收", class: "blocked" };
		}
		const outcome = await runToolCall(
			{
				type: "toolCall",
				id: `verify-${index}-${Date.now()}`,
				name: "bash",
				arguments: { command, timeout: Math.floor(verifyTimeoutMs / 1000) },
			},
			{
				tools: [bashTool],
				assistantMessage: verifierMessage,
				context: { messages: [] },
				beforeToolCall: options.beforeToolCall,
				afterToolCall: options.afterToolCall,
				signal,
			},
		);
		const structured = outcome.result.structuredContent as { exit_code?: number; output?: string } | undefined;
		const exitCode = typeof structured?.exit_code === "number" ? structured.exit_code : outcome.isError ? 1 : 0;
		const output = structured?.output ?? contentText(outcome.result.content);
		return { ok: !outcome.isError, exitCode, output, class: classifyFailure(exitCode, output, outcome.isError) };
	};
	const checkAcceptance = options.internals?.runAcceptance ?? runAcceptanceImpl;

	const callPlanner = async (
		model: Model<any>,
		prompt: string,
	): Promise<{ steps: PlanStep[]; usage: Usage } | undefined> => {
		const result = await runAgent(prompt, {
			model,
			streamFn: options.streamFn,
			systemPrompt: PLANNER_SYSTEM,
			tools: plannerTools,
			maxTurns: plannerMaxTurns,
			timeoutMs: PLANNER_TIMEOUT_MS,
		});
		const steps = parsePlanResponse(result.summary);
		return steps ? { steps, usage: result.usage } : undefined;
	};

	return {
		name: "plan_execute",
		label: "Plan & execute",
		description:
			"用 Plan-and-Execute 方式完成复杂任务：先独立规划成可验证步骤，再按依赖并行/串行执行，失败自动重新规划。适合 3 步以上、需要多轮工具调用、希望过程可审计的任务。简单任务直接做，不要用它。",
		parameters: planExecuteSchema,
		execute: async (_toolCallId, params, signal, onUpdate) => {
			const task = params.task.trim();
			if (!task) throw new Error("task 不能为空");
			const model = params.model ? options.resolveModel(params.model) : options.parentModel();
			if (!model) throw new Error(`无法解析模型：${params.model}。格式 provider/model。`);

			const usage: Usage = structuredClone(EMPTY_USAGE);
			const sessionId = options.getSessionId();
			const completedTitles: string[] = [];
			const completedNotes: string[] = [];
			let completed = 0;
			let verified = 0;
			let unverified = 0;
			let replans = 0;
			let phases = 0;
			let parallelBatches = 0;
			let failed = false;
			let total = 0;

			const progress = (text: string): void => {
				onUpdate?.({ content: [{ type: "text", text }], details: {} as PlanExecuteDetails });
			};

			// 1. 规划
			progress("规划中…");
			const planned = await callPlanner(model, `任务：${task}\n\n工作目录：${options.cwd}\n请输出计划 JSON。`);
			if (!planned) throw new Error("规划失败：模型没有返回合法 JSON 计划");
			addUsage(usage, planned.usage);

			let phase: PlanStep[] = planned.steps.slice(0, maxSteps);
			let phaseStatus: PhaseStatus[] = phase.map(() => "pending");
			total = phase.length;

			const persist = (): void => {
				const items: PlanItem[] = [
					...completedTitles.map((title) => ({ content: title, status: "completed" as const })),
					...phase.map((step, index) => ({
						content: step.title,
						status:
							phaseStatus[index] === "completed"
								? ("completed" as const)
								: phaseStatus[index] === "running"
									? ("in_progress" as const)
									: ("pending" as const),
					})),
				];
				updatePlan(sessionId, items, options.cwd);
			};
			persist();

			const executeStep = async (index: number): Promise<{ ok: boolean; evidence: string; verified: boolean }> => {
				const step = phase[index];
				const brief = [
					`整体任务：${task}`,
					completedNotes.length > 0 ? `已完成步骤：\n${completedNotes.join("\n")}` : "",
					`当前步骤：${step.title}`,
					step.detail,
					step.acceptance ? `验收命令：${step.acceptance}（由编排器运行，你不需要运行）` : "",
				]
					.filter(Boolean)
					.join("\n\n");

				const executed = await runAgent(brief, {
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

				if (step.acceptance) {
					const check = await checkAcceptance(step.acceptance, index, signal);
					return {
						ok: check.ok,
						verified: check.ok,
						evidence: check.ok
							? `验收通过：${step.acceptance}`
							: `验收失败（${check.class}，exit ${check.exitCode}）：\n${check.output.slice(-2000)}`,
					};
				}
				const verdict = parseVerify(executed.summary);
				return {
					ok: verdict === "PASS",
					verified: false,
					evidence:
						verdict === "PASS"
							? "无验收命令：按执行器自检通过（未独立验证）"
							: `无验收命令且执行器自检失败：\n${executed.summary.slice(0, 1200)}`,
				};
			};

			// 2. 按 DAG 执行；每个 phase 内独立步骤并行。
			while (true) {
				phases++;
				let failedIndex: number | undefined;
				let failureEvidence = "";

				while (true) {
					if (signal?.aborted) {
						failed = true;
						break;
					}
					const ready = computeReadyIndices(phase, phaseStatus);
					if (ready.length === 0) {
						if (phaseStatus.every((status) => status === "completed")) {
							// 已完成的标题已在 completedTitles 里，清空 phase 避免重复写入计划文件。
							phase = [];
							phaseStatus = [];
							persist();
							break;
						}
						failedIndex = phase.findIndex((_, index) => phaseStatus[index] !== "completed");
						failureEvidence = "步骤依赖无法满足：存在环，或依赖的步骤失败";
						break;
					}
					const batch = ready.slice(0, maxConcurrent);
					if (batch.length > 1) parallelBatches++;
					for (const index of batch) phaseStatus[index] = "running";
					persist();
					progress(`并行执行：${batch.map((index) => phase[index].title).join("、")}`);

					const results = await Promise.all(batch.map((index) => executeStep(index)));
					for (let offset = 0; offset < batch.length; offset++) {
						const index = batch[offset];
						const result = results[offset];
						phaseStatus[index] = result.ok ? "completed" : "failed";
						if (result.ok) {
							completed++;
							completedTitles.push(phase[index].title);
							completedNotes.push(`- ${phase[index].title}：${result.evidence}`);
							if (result.verified) verified++;
							else unverified++;
						} else if (failedIndex === undefined) {
							failedIndex = index;
							failureEvidence = result.evidence;
						}
					}
					persist();
					if (failedIndex !== undefined) break;
				}

				if (failedIndex === undefined) break; // phase 全部完成
				if (failed) break;

				// 3. 失败 → 重新规划当前 phase 未完成的步骤
				if (replans >= maxReplans) {
					failed = true;
					break;
				}
				replans++;
				progress(`步骤「${phase[failedIndex].title}」未通过，重新规划剩余步骤…`);
				const replanned = await callPlanner(
					model,
					[
						`整体任务：${task}`,
						`已完成：\n${completedNotes.join("\n") || "(无)"}`,
						`失败步骤：${phase[failedIndex].title}`,
						`失败证据：\n${failureEvidence.slice(0, 1200)}`,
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
				phase = remaining;
				phaseStatus = phase.map(() => "pending");
				total = completed + remaining.length;
				persist();
			}

			recordUsage(usage, options.cwd);
			const allDone = !failed && completed >= total && total > 0;
			const summaryLines = [
				allDone ? `已完成计划：${completed}/${total} 步` : `计划未完成：${completed}/${total} 步`,
				...completedNotes,
				replans > 0 ? `重规划 ${replans} 次` : "",
				parallelBatches > 0 ? `并行批次 ${parallelBatches}` : "",
				`独立验证 ${verified} 步${unverified > 0 ? `，未验证 ${unverified} 步` : ""}`,
				`${usage.totalTokens} tokens · $${usage.cost.total.toFixed(4)}`,
			].filter(Boolean);
			const details: PlanExecuteDetails = {
				completed,
				total,
				replans,
				phases,
				parallelBatches,
				verified,
				unverified,
				steps: [
					...completedTitles.map((title) => ({ title, status: "completed" as const, note: "" })),
					...phase
						.filter((_, index) => phaseStatus[index] !== "completed")
						.map((step) => ({ title: step.title, status: "failed" as const, note: "" })),
				],
				usage,
			};
			return {
				content: [{ type: "text", text: summaryLines.join("\n") }],
				details,
				structuredContent: {
					completed,
					total,
					replans,
					phases,
					parallelBatches,
					verified,
					unverified,
					tokens: usage.totalTokens,
					cost: usage.cost.total,
				},
				usage,
				...(allDone ? {} : { isError: true }),
			};
		},
	};
}
