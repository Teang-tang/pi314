import { contentText, type Model } from "@earendil-works/pi-ai";
import { Agent } from "./agent.ts";
import type { AgentMessage, AgentTool, StreamFn, ThinkingLevel } from "./types.ts";

/**
 * Result of a subagent run. The caller (usually the main agent) receives only
 * `summary` for its own context; `messages` and `toolCalls` are the sub-task's
 * full trace, kept for audit/replay but never mixed into the caller's transcript.
 */
export interface SubagentResult {
	/** Summary to inject into the caller's context. */
	summary: string;
	/** Full sub-task transcript, for audit and replay only. */
	messages: AgentMessage[];
	/** Number of tool calls the subagent made. */
	toolCalls: number;
}

export interface SubagentOptions {
	model: Model<any>;
	streamFn: StreamFn;
	systemPrompt?: string;
	tools?: AgentTool<any>[];
	thinkingLevel?: ThinkingLevel;
	/**
	 * Custom summary builder. Defaults to the last assistant text plus tool-call
	 * and message counts, so the summary is derivable offline (no extra LLM call).
	 */
	summarize?: (result: Omit<SubagentResult, "summary">) => string;
	signal?: AbortSignal;
}

/**
 * Run a sub-task in an isolated agent context and return only its summary.
 *
 * This is the "subagent isolates context" primitive: the subagent gets its own
 * transcript (its own `Agent` instance and message array), so the caller's
 * context window is not polluted by the sub-task's intermediate turns. Only the
 * summary crosses back; the full trace stays available for audit.
 */
export async function runSubagent(prompt: string, options: SubagentOptions): Promise<SubagentResult> {
	const subagent = new Agent({
		initialState: {
			systemPrompt: options.systemPrompt,
			model: options.model,
			thinkingLevel: options.thinkingLevel ?? "off",
			tools: options.tools,
		},
		streamFn: options.streamFn,
	});

	let toolCalls = 0;
	subagent.subscribe((event) => {
		if (event.type === "tool_execution_start") toolCalls++;
	});

	const onAbort = () => subagent.abort();
	if (options.signal) {
		if (options.signal.aborted) {
			return buildResult(subagent, toolCalls, options);
		}
		options.signal.addEventListener("abort", onAbort, { once: true });
	}

	try {
		await subagent.prompt(prompt);
	} finally {
		options.signal?.removeEventListener("abort", onAbort);
	}

	return buildResult(subagent, toolCalls, options);
}

function buildResult(subagent: Agent, toolCalls: number, options: SubagentOptions): SubagentResult {
	const messages = subagent.state.messages;
	const summary = options.summarize?.({ messages, toolCalls }) ?? defaultSummary(messages, toolCalls);
	return { summary, messages, toolCalls };
}

/** Offline summary: last assistant text + sub-task statistics. */
function defaultSummary(messages: AgentMessage[], toolCalls: number): string {
	const lastAssistant = [...messages].reverse().find((message) => message.role === "assistant");
	const text =
		lastAssistant?.role === "assistant"
			? contentText(lastAssistant.content).trim()
			: "";
	const body = text.length > 0 ? text : "(子任务未产出文本)";
	return `${body}\n\n[子任务共 ${messages.length} 条消息，执行了 ${toolCalls} 次工具调用]`;
}
