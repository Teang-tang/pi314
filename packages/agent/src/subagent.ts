import { contentText, type Message, type Model, type Usage } from "@earendil-works/pi-ai";
import { Agent } from "./agent.ts";
import type {
	AfterToolCallContext,
	AfterToolCallResult,
	AgentMessage,
	AgentTool,
	BeforeToolCallContext,
	BeforeToolCallResult,
	StreamFn,
	ThinkingLevel,
} from "./types.ts";

/**
 * Result of a subagent run. The caller (usually the main agent) receives only
 * `summary` for its own context; `messages` is the sub-task's full trace, kept
 * for audit/replay but never mixed into the caller's transcript.
 */
export interface SubagentResult {
	/** Summary to inject into the caller's context. */
	summary: string;
	/** Full sub-task transcript, for audit and replay only. */
	messages: AgentMessage[];
	/** Number of tool calls the subagent made. */
	toolCalls: number;
	/** Number of completed assistant turns. */
	turns: number;
	/** Summed provider usage across the sub-task. */
	usage: Usage;
	/** Wall-clock duration in milliseconds. */
	durationMs: number;
	/** Final assistant stop reason, or "idle" when nothing ran. */
	stopReason: string;
	/** True when the caller's signal aborted the run. */
	aborted: boolean;
	/** True when the run hit `timeoutMs`. */
	timedOut: boolean;
}

export interface SubagentOptions {
	model: Model<any>;
	streamFn: StreamFn;
	systemPrompt?: string;
	tools?: AgentTool<any>[];
	thinkingLevel?: ThinkingLevel;
	/** Hard cap on model turns; prevents a runaway sub-task. */
	maxTurns?: number;
	/** Wall-clock timeout in milliseconds. */
	timeoutMs?: number;
	/** Seed transcript, used by fork-mode delegation. */
	initialMessages?: AgentMessage[];
	/** Converts custom agent messages before the provider request. */
	convertToLlm?: (messages: AgentMessage[]) => Message[];
	/** 继承主会话的工具审批 hook：子代理的写操作不能绕过确认门。 */
	beforeToolCall?: (context: BeforeToolCallContext, signal?: AbortSignal) => Promise<BeforeToolCallResult | undefined>;
	afterToolCall?: (context: AfterToolCallContext, signal?: AbortSignal) => Promise<AfterToolCallResult | undefined>;
	/**
	 * Custom summary builder. Defaults to the last assistant text plus tool-call
	 * and message counts, so the summary is derivable offline (no extra LLM call).
	 */
	summarize?: (result: Omit<SubagentResult, "summary">) => string;
	signal?: AbortSignal;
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

/**
 * Run a sub-task in an isolated agent context and return only its summary.
 *
 * This is the "subagent isolates context" primitive: the subagent gets its own
 * transcript (its own `Agent` instance and message array), so the caller's
 * context window is not polluted by the sub-task's intermediate turns. Only the
 * summary crosses back; the full trace stays available for audit.
 *
 * The run is bounded by `maxTurns` and `timeoutMs`; both are enforced here, not
 * by the caller.
 */
export async function runSubagent(prompt: string, options: SubagentOptions): Promise<SubagentResult> {
	const startedAt = performance.now();
	const timeoutSignal =
		options.timeoutMs && options.timeoutMs > 0 ? AbortSignal.timeout(options.timeoutMs) : undefined;
	const signal =
		options.signal && timeoutSignal
			? AbortSignal.any([options.signal, timeoutSignal])
			: (options.signal ?? timeoutSignal);
	const callerAborted = (): boolean => options.signal?.aborted === true;
	const timedOut = (): boolean => timeoutSignal?.aborted === true;

	const subagent = new Agent({
		initialState: {
			systemPrompt: options.systemPrompt,
			model: options.model,
			thinkingLevel: options.thinkingLevel ?? "off",
			tools: options.tools,
			messages: options.initialMessages,
		},
		convertToLlm: options.convertToLlm,
		streamFn: options.streamFn,
		maxTurns: options.maxTurns,
		beforeToolCall: options.beforeToolCall,
		afterToolCall: options.afterToolCall,
	});

	let toolCalls = 0;
	let turns = 0;
	subagent.subscribe((event) => {
		if (event.type === "tool_execution_start") toolCalls++;
		if (event.type === "turn_end") turns++;
	});

	const onAbort = () => subagent.abort();
	if (signal) {
		if (signal.aborted) {
			return buildResult(subagent, {
				toolCalls,
				turns,
				startedAt,
				aborted: callerAborted(),
				timedOut: timedOut(),
				options,
			});
		}
		signal.addEventListener("abort", onAbort, { once: true });
	}

	try {
		if (signal?.aborted) {
			// The signal fired between the check above and subscription.
		} else {
			await subagent.prompt(prompt);
		}
	} finally {
		signal?.removeEventListener("abort", onAbort);
	}

	return buildResult(subagent, {
		toolCalls,
		turns,
		startedAt,
		aborted: callerAborted(),
		timedOut: timedOut(),
		options,
	});
}

function buildResult(
	subagent: Agent,
	context: {
		toolCalls: number;
		turns: number;
		startedAt: number;
		aborted: boolean;
		timedOut: boolean;
		options: SubagentOptions;
	},
): SubagentResult {
	const messages = subagent.state.messages;
	const usage: Usage = structuredClone(EMPTY_USAGE);
	let stopReason = "idle";
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		addUsage(usage, message.usage);
		stopReason = message.stopReason;
	}

	const base = {
		messages,
		toolCalls: context.toolCalls,
		turns: context.turns,
		usage,
		durationMs: Math.round(performance.now() - context.startedAt),
		stopReason,
		aborted: context.aborted,
		timedOut: context.timedOut,
	};
	const summary = context.options.summarize?.(base) ?? defaultSummary(base);
	return { summary, ...base };
}

/** Offline summary: last assistant text + sub-task statistics. */
function defaultSummary(result: Omit<SubagentResult, "summary">): string {
	const lastAssistant = [...result.messages].reverse().find((message) => message.role === "assistant");
	const text = lastAssistant?.role === "assistant" ? contentText(lastAssistant.content).trim() : "";
	const body = text.length > 0 ? text : "(子任务未产出文本)";
	const status = result.timedOut ? "，已超时" : result.aborted ? "，已中止" : "";
	return `${body}\n\n[子任务：${result.turns} 轮响应，${result.toolCalls} 次工具调用，${result.usage.totalTokens} tokens${status}]`;
}
