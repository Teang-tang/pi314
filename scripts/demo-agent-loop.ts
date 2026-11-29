/**
 * Zero-configuration demo: run the real agent loop against a scripted stream.
 *
 * No API key and no network: the "model" is a script that first asks for a tool,
 * then answers. Everything else (argument validation, tool lifecycle, message
 * backfill, turn events) is the production loop.
 *
 *   npm run demo
 */

import { runAgentLoop } from "@earendil-works/pi-agent-core";
import type { AgentEvent, AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type Model, type Usage } from "@earendil-works/pi-ai";

const model: Model<"unknown"> = {
	id: "demo-model",
	name: "scripted demo",
	api: "unknown",
	provider: "unknown",
	baseUrl: "",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 8_192,
	maxTokens: 1_024,
};

const EMPTY_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const todos = ["交电费", "写周报", "预约体检"];

const lookupTodos = {
	name: "lookup_todos",
	label: "Lookup todos",
	description: "Return the demo todo list",
	parameters: { type: "object", properties: {}, additionalProperties: false },
	execute: async () => ({
		content: [{ type: "text" as const, text: todos.join("\n") }],
		details: {},
	}),
};

let round = 0;

/** Round 1 asks for the tool; round 2 answers with what the tool returned. */
const scriptedStream: StreamFn = async () => {
	const stream = createAssistantMessageEventStream();
	round++;
	const first = round === 1;
	const message = {
		role: "assistant" as const,
		content: first
			? [{ type: "toolCall" as const, id: "call-1", name: "lookup_todos", arguments: {} }]
			: [{ type: "text" as const, text: `今天有 ${todos.length} 项待办：${todos.join("、")}。` }],
		api: "unknown" as const,
		provider: "unknown" as const,
		model: model.id,
		usage: EMPTY_USAGE,
		stopReason: (first ? "toolUse" : "stop") as "toolUse" | "stop",
		timestamp: Date.now(),
	};
	stream.push({ type: "done", reason: first ? "toolUse" : "stop", message });
	stream.end(message);
	return stream;
};

function partText(part: { type: string; text?: string; name?: string }): string {
	if (part.type === "text" && typeof part.text === "string") return part.text;
	if (part.type === "toolCall" && part.name) return `[工具调用 ${part.name}]`;
	return "";
}

function renderMessage(message: AgentMessage): string {
	switch (message.role) {
		case "user":
			return typeof message.content === "string" ? message.content : message.content.map(partText).join("");
		case "assistant":
		case "toolResult":
			return message.content.map(partText).join("");
		default:
			return "";
	}
}

let toolCalls = 0;

const sink = (event: AgentEvent): void => {
	switch (event.type) {
		case "message_start":
			if (event.message.role === "user") {
				console.log(`\n用户  ${renderMessage(event.message)}`);
			}
			break;
		case "tool_execution_start":
			toolCalls++;
			console.log(`工具  ${event.toolName}(${JSON.stringify(event.args)})`);
			break;
		case "tool_execution_end": {
			const text = event.result.content.map(partText).join("\n");
			console.log(`结果  ${event.isError ? "ERROR: " : ""}${text.replaceAll("\n", " / ")}`);
			break;
		}
		case "message_end":
			if (event.message.role === "assistant") {
				console.log(`助手  ${renderMessage(event.message)}`);
			}
			break;
		case "agent_end":
			console.log(`\n完成：${round} 轮，${toolCalls} 次工具调用。`);
			break;
		default:
			break;
	}
};

await runAgentLoop(
	[
		{
			role: "user",
			content: [{ type: "text", text: "帮我查一下今天的待办，然后总结。" }],
			timestamp: Date.now(),
		},
	],
	{ messages: [], tools: [lookupTodos] },
	{
		model,
		convertToLlm: (messages) =>
			messages.filter(
				(message) =>
					message.role === "system" ||
					message.role === "user" ||
					message.role === "assistant" ||
					message.role === "toolResult",
			),
	},
	sink,
	undefined,
	scriptedStream,
);
