/**
 * delegate：把有界子任务交给独立上下文的子代理，只把结论带回主对话。
 *
 * 设计取舍（参考 Claude Code subagents / OpenAI agents-as-tools / Anthropic 多智能体实践）：
 * - 只做 agent-as-tool，不做 handoff：主 agent 始终持有最终回答的控制权
 * - 默认只读工具集；profile 可显式放开
 * - 全局并发上限默认 3，单任务 maxTurns 与超时由本工具强制
 * - 返回结构化结果（摘要 + 元数据 + 轨迹路径），避免“传话游戏”造成的信息衰减
 * - 子代理工具集中永远不包含 delegate 本身，深度固定为 1
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	type AfterToolCallContext,
	type AfterToolCallResult,
	type AgentMessage,
	type AgentTool,
	type BeforeToolCallContext,
	type BeforeToolCallResult,
	runSubagent,
	type StreamFn,
} from "@earendil-works/pi-agent-core";
import { type Model, type Usage, uuidv7 } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { CONFIG_DIR_NAME } from "../../config.ts";
import { atomicWriteFileSync } from "../../utils/atomic-write.ts";
import { type AgentProfile, formatProfilesForDescription, loadAgentProfiles } from "../agents/profiles.ts";
import { estimateTokens } from "../compaction/compaction.ts";
import { recordUsage } from "../cost/usage-ledger.ts";
import type { ToolDefinition } from "../extensions/types.ts";

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_CONCURRENT = 3;
const HARD_MAX_CONCURRENT = 6;
const FORK_CONTEXT_RATIO = 0.6;

const RESULT_CONTRACT = `输出要求（必须遵守）：
1. 第一条给结论，最多 5 行。
2. 证据逐条列出，格式 path:line — 说明；不确定的不要写成事实。
3. 最后单列「未确认」，说明风险或没查到的东西。
不要复述任务，不要输出探索过程。`;

/** 简单的计数信号量：限制并行子代理数量，避免一次 fan-out 打爆成本。 */
class Semaphore {
	private active = 0;
	private readonly waiters: Array<() => void> = [];
	private readonly limit: number;

	constructor(limit: number) {
		this.limit = limit;
	}

	async acquire(): Promise<() => void> {
		if (this.active < this.limit) {
			this.active++;
			return () => this.release();
		}
		await new Promise<void>((resolve) => this.waiters.push(resolve));
		this.active++;
		return () => this.release();
	}

	private release(): void {
		this.active--;
		const next = this.waiters.shift();
		if (next) next();
	}
}

function maxConcurrent(): number {
	const parsed = Number(process.env.PI_MAX_CONCURRENT_SUBAGENTS ?? DEFAULT_MAX_CONCURRENT);
	if (!Number.isInteger(parsed) || parsed <= 0) return DEFAULT_MAX_CONCURRENT;
	return Math.min(parsed, HARD_MAX_CONCURRENT);
}

const delegateSchema = Type.Object({
	task: Type.String({
		description:
			"交给子代理的完整任务简报：目标、范围、已知信息、期望产出。子代理看不到主对话，简报必须自包含；不要写“你懂的”这类指代。",
	}),
	agent: Type.Optional(
		Type.String({
			description: "子代理 profile 名，默认 explore。可用值见工具描述；不确定就用 explore。",
		}),
	),
	model: Type.Optional(
		Type.String({
			description:
				"覆盖模型，格式 provider/model。机械性任务（搜索、抄录、格式转换）用便宜模型；需要判断的任务才用强模型。不填则跟随主 agent。",
		}),
	),
	context: Type.Optional(
		Type.Union([Type.Literal("fresh"), Type.Literal("fork")], {
			description: "fresh（默认）只给任务简报；fork 继承主对话，token 明显增加，仅在子任务确实依赖前文时使用。",
		}),
	),
});

export interface DelegateDetails {
	agent: string;
	model: string;
	summary: string;
	turns: number;
	toolCalls: number;
	usage: Usage;
	durationMs: number;
	stopReason: string;
	aborted: boolean;
	timedOut: boolean;
	tracePath?: string;
}

const delegateOutputSchema = Type.Object({
	agent: Type.String(),
	model: Type.String(),
	summary: Type.String(),
	turns: Type.Number(),
	toolCalls: Type.Number(),
	durationMs: Type.Number(),
	stopReason: Type.String(),
	aborted: Type.Boolean(),
	timedOut: Type.Boolean(),
	tracePath: Type.Optional(Type.String()),
});

export interface DelegateToolOptions {
	cwd: string;
	/** 主 agent 当前模型。 */
	parentModel: () => Model<any>;
	/** 按 "provider/model" 解析模型；解析失败返回 undefined。 */
	resolveModel: (spec: string) => Model<any> | undefined;
	streamFn: StreamFn;
	/** 读取 profile，默认从 .pi/agents 加载。 */
	loadProfiles?: () => AgentProfile[];
	/** 按工具名构造子代理可执行的 AgentTool；未知名字应被忽略。 */
	buildTools: (names: string[]) => AgentTool<any>[];
	/** fork 模式下用于拷贝主对话。 */
	getParentMessages?: () => AgentMessage[];
	/** 汇总消息为 LLM 消息，fork 模式需要。 */
	convertToLlm?: (messages: AgentMessage[]) => import("@earendil-works/pi-ai").Message[];
	/** 主会话的审批 hook；子代理的写操作同样走确认门。 */
	beforeToolCall?: (context: BeforeToolCallContext, signal?: AbortSignal) => Promise<BeforeToolCallResult | undefined>;
	afterToolCall?: (context: AfterToolCallContext, signal?: AbortSignal) => Promise<AfterToolCallResult | undefined>;
	timeoutMs?: number;
	maxConcurrent?: number;
}

function buildDescription(profiles: readonly AgentProfile[], limit: number): string {
	return `把有界子任务交给独立上下文的子代理，只有结论回到主对话。

合适的场景：
- 需要读很多文件或大范围搜索，但你只关心结论
- 可以独立完成、能与其它任务并行的子任务
- 中间过程（大量工具输出）会污染主上下文

不合适的场景：
- 简单问题：直接做更快
- 需要修改文件：除非 profile 明确允许写工具
- 任务之间强依赖，必须逐步查看每一步结果
- 价值不高的探索：子代理的 token 通常是普通对话的 3–15 倍

并行：一条消息里可以同时调用 2–${limit} 个（全局上限 ${limit}），每个任务的简报必须自包含且互不依赖。
模型：机械性任务传 model 用便宜模型；需要判断时才用强模型。

可用 profile：
${formatProfilesForDescription(profiles)}`;
}

export function createDelegateToolDefinition(
	options: DelegateToolOptions,
): ToolDefinition<typeof delegateSchema, DelegateDetails> {
	const limit = options.maxConcurrent ?? maxConcurrent();
	const semaphore = new Semaphore(limit);
	const profiles = (options.loadProfiles ?? (() => loadAgentProfiles(options.cwd).profiles))();
	const profileByName = new Map(profiles.map((profile) => [profile.name, profile]));
	const timeoutMs = options.timeoutMs ?? Number(process.env.PI_SUBAGENT_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);

	return {
		name: "delegate",
		label: "Delegate",
		description: buildDescription(profiles, limit),
		parameters: delegateSchema,
		outputSchema: delegateOutputSchema,
		execute: async (_toolCallId, params, signal) => {
			if (signal?.aborted) throw new Error("操作已取消");
			const profileName = params.agent?.trim() || "explore";
			const profile = profileByName.get(profileName);
			if (!profile) {
				throw new Error(`未知子代理 profile：${profileName}。可用：${[...profileByName.keys()].join(", ")}`);
			}

			const modelSpec = params.model?.trim() || profile.model;
			const model = modelSpec ? options.resolveModel(modelSpec) : options.parentModel();
			if (!model) {
				throw new Error(`无法解析模型：${modelSpec}。格式应为 provider/model。`);
			}

			const tools = options.buildTools(profile.tools).filter((tool) => tool.name !== "delegate");
			if (tools.length === 0) {
				throw new Error(`子代理 profile「${profile.name}」没有可用工具，请检查 tools 配置。`);
			}

			const contextMode = params.context ?? profile.context;
			let initialMessages: AgentMessage[] | undefined;
			if (contextMode === "fork") {
				const parent = options.getParentMessages?.() ?? [];
				const parentTokens = parent.reduce((sum, message) => sum + estimateTokens(message), 0);
				if (parentTokens > model.contextWindow * FORK_CONTEXT_RATIO) {
					throw new Error(
						`fork 模式会继承约 ${parentTokens} tokens 的主对话，超过模型上下文窗口的 ${Math.round(FORK_CONTEXT_RATIO * 100)}%。请改用 fresh 模式，或把必要背景写进 task。`,
					);
				}
				initialMessages = parent.map((message) => ({ ...message }));
			}

			const systemPrompt = `${profile.systemPrompt}\n\n${RESULT_CONTRACT}`;
			const release = await semaphore.acquire();
			try {
				const result = await runSubagent(params.task, {
					model,
					streamFn: options.streamFn,
					systemPrompt,
					tools,
					maxTurns: profile.maxTurns,
					timeoutMs,
					initialMessages,
					convertToLlm: options.convertToLlm,
					beforeToolCall: options.beforeToolCall,
					afterToolCall: options.afterToolCall,
					signal,
				});

				// 子代理成本计入同一本日账，避免委派成为预算外的开销。
				recordUsage(result.usage, options.cwd);
				const tracePath = writeTrace(options.cwd, profile, model, params.task, result);

				const status = result.timedOut
					? "超时"
					: result.aborted
						? "已中止"
						: result.stopReason === "error"
							? "出错"
							: "完成";
				const text = [
					result.summary,
					"",
					`[子代理 ${profile.name} · ${model.provider}/${model.id} · ${status} · ${result.turns} 轮 · ${result.toolCalls} 次工具 · ${result.usage.totalTokens} tokens · ${(result.durationMs / 1000).toFixed(1)}s${tracePath ? ` · 轨迹 ${tracePath}` : ""}]`,
				].join("\n");

				const details: DelegateDetails = {
					agent: profile.name,
					model: `${model.provider}/${model.id}`,
					summary: result.summary,
					turns: result.turns,
					toolCalls: result.toolCalls,
					usage: result.usage,
					durationMs: result.durationMs,
					stopReason: result.stopReason,
					aborted: result.aborted,
					timedOut: result.timedOut,
					...(tracePath ? { tracePath } : {}),
				};

				const failed = result.timedOut || result.aborted || result.stopReason === "error";
				return {
					content: [{ type: "text", text }],
					details,
					structuredContent: {
						agent: details.agent,
						model: details.model,
						summary: details.summary,
						turns: details.turns,
						toolCalls: details.toolCalls,
						durationMs: details.durationMs,
						stopReason: details.stopReason,
						aborted: details.aborted,
						timedOut: details.timedOut,
						...(tracePath ? { tracePath } : {}),
					},
					usage: result.usage,
					...(failed ? { isError: true } : {}),
				};
			} finally {
				release();
			}
		},
	};
}

function writeTrace(
	cwd: string,
	profile: AgentProfile,
	model: Model<any>,
	task: string,
	result: { messages: AgentMessage[]; usage: Usage; turns: number; toolCalls: number; stopReason: string },
): string | undefined {
	if (result.messages.length === 0) return undefined;
	try {
		const dir = join(cwd, CONFIG_DIR_NAME, "subagents");
		mkdirSync(dir, { recursive: true });
		const file = join(dir, `${uuidv7()}.jsonl`);
		const lines = [
			JSON.stringify({
				type: "meta",
				agent: profile.name,
				model: `${model.provider}/${model.id}`,
				task,
				turns: result.turns,
				toolCalls: result.toolCalls,
				usage: result.usage,
				stopReason: result.stopReason,
				createdAt: Date.now(),
			}),
			...result.messages.map((message) => JSON.stringify({ type: "message", message })),
		];
		atomicWriteFileSync(file, `${lines.join("\n")}\n`);
		return file;
	} catch {
		// 轨迹写入失败不影响子任务结果；把失败留给调用方日志。
		return undefined;
	}
}
