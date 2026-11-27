import { createAssistantMessageEventStream, type Model, type Usage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { runAgentLoop } from "../src/agent-loop.ts";
import type { AgentContext, AgentMessage, StreamFn } from "../src/types.ts";

const model = {
	id: "test-model",
	name: "test",
	api: "unknown",
	provider: "unknown",
	baseUrl: "",
	reasoning: false,
	input: [],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 1000,
	maxTokens: 100,
} satisfies Model<any>;

const EMPTY_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function scriptedStream(text: string): StreamFn {
	return async () => {
		const stream = createAssistantMessageEventStream();
		const message = {
			role: "assistant" as const,
			content: [{ type: "text" as const, text }],
			api: "unknown" as const,
			provider: "unknown" as const,
			model: "test-model",
			usage: EMPTY_USAGE,
			stopReason: "stop" as const,
			timestamp: Date.now(),
		};
		stream.push({ type: "done", reason: "stop", message });
		stream.end(message);
		return stream;
	};
}

describe("agent loop 事件序列", () => {
	it("完整 run 产生 agent_start → turn → agent_end", async () => {
		const events: string[] = [];
		const context: AgentContext = { messages: [], tools: [] };
		const prompt: AgentMessage = { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 0 };

		const messages = await runAgentLoop(
			[prompt],
			context,
			{
				model,
				convertToLlm: (msgs) =>
					msgs.filter(
						(m) => m.role === "system" || m.role === "user" || m.role === "assistant" || m.role === "toolResult",
					),
			},
			async (event) => {
				events.push(event.type);
			},
			undefined,
			scriptedStream("hello"),
		);

		expect(events[0]).toBe("agent_start");
		expect(events[events.length - 1]).toBe("agent_end");
		expect(events).toContain("turn_start");
		expect(events).toContain("turn_end");
		expect(events).toContain("message_start");
		expect(events).toContain("message_end");
		expect(messages.length).toBeGreaterThan(0);
	});

	it("工具调用后回填结果并继续下一轮", async () => {
		let callCount = 0;
		const tool = {
			name: "echo",
			label: "Echo",
			description: "echo",
			parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
			execute: async (_id: string, params: { text: string }) => ({
				content: [{ type: "text" as const, text: params.text }],
				details: {},
			}),
		};

		// 第一轮返回一个 toolCall，第二轮返回纯文本
		const streamFn: StreamFn = async () => {
			const stream = createAssistantMessageEventStream();
			callCount++;
			const isFirst = callCount === 1;
			const message = {
				role: "assistant" as const,
				content: isFirst
					? [{ type: "toolCall" as const, id: "c1", name: "echo", arguments: { text: "hi" } }]
					: [{ type: "text" as const, text: "done" }],
				api: "unknown" as const,
				provider: "unknown" as const,
				model: "test-model",
				usage: EMPTY_USAGE,
				stopReason: (isFirst ? "toolUse" : "stop") as "toolUse" | "stop",
				timestamp: Date.now(),
			};
			stream.push({ type: "done", reason: isFirst ? "toolUse" : "stop", message });
			stream.end(message);
			return stream;
		};

		const events: string[] = [];
		await runAgentLoop(
			[{ role: "user", content: [{ type: "text", text: "go" }], timestamp: 0 }],
			{ messages: [], tools: [tool] },
			{
				model,
				convertToLlm: (msgs) =>
					msgs.filter(
						(m) => m.role === "system" || m.role === "user" || m.role === "assistant" || m.role === "toolResult",
					),
			},
			async (event) => {
				events.push(event.type);
			},
			undefined,
			streamFn,
		);

		expect(events).toContain("tool_execution_start");
		expect(events).toContain("tool_execution_end");
		expect(callCount).toBe(2); // 第二轮在工具结果回填后
	});

	it("长度截断的消息不执行工具调用（fail-fast）", async () => {
		let executed = false;
		const echo = {
			name: "echo",
			label: "Echo",
			description: "echo",
			parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
			execute: async () => {
				executed = true;
				return { content: [{ type: "text" as const, text: "x" }], details: {} };
			},
		};

		let round = 0;
		const streamFn: StreamFn = async () => {
			const stream = createAssistantMessageEventStream();
			round++;
			const isTruncated = round === 1;
			const message = {
				role: "assistant" as const,
				content: isTruncated
					? [{ type: "toolCall" as const, id: "c1", name: "echo", arguments: { text: "hi" } }]
					: [{ type: "text" as const, text: "重试后完成" }],
				api: "unknown" as const,
				provider: "unknown" as const,
				model: "test-model",
				usage: EMPTY_USAGE,
				stopReason: (isTruncated ? "length" : "stop") as "length" | "stop",
				timestamp: Date.now(),
			};
			stream.push({ type: "done", reason: isTruncated ? "length" : "stop", message });
			stream.end(message);
			return stream;
		};

		const events: string[] = [];
		const toolEndErrors: boolean[] = [];
		await runAgentLoop(
			[{ role: "user", content: [{ type: "text", text: "go" }], timestamp: 0 }],
			{ messages: [], tools: [echo] },
			{
				model,
				convertToLlm: (msgs) =>
					msgs.filter(
						(m) => m.role === "system" || m.role === "user" || m.role === "assistant" || m.role === "toolResult",
					),
			},
			async (event) => {
				events.push(event.type);
				if (event.type === "tool_execution_end") toolEndErrors.push(event.isError);
			},
			undefined,
			streamFn,
		);

		expect(executed).toBe(false); // 工具未被执行
		expect(events).toContain("tool_execution_end");
		expect(toolEndErrors).toEqual([true]); // 结果标记为错误，回灌给模型重发
	});

	it("maxTurns 循环守卫在达到轮数上限后强制结束", async () => {
		let callCount = 0;
		const echo = {
			name: "echo",
			label: "Echo",
			description: "echo",
			parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
			execute: async () => ({ content: [{ type: "text" as const, text: "x" }], details: {} }),
		};

		// 模型每次都返回 toolCall，若无守卫会无限循环
		const streamFn: StreamFn = async () => {
			const stream = createAssistantMessageEventStream();
			callCount++;
			const message = {
				role: "assistant" as const,
				content: [{ type: "toolCall" as const, id: `c${callCount}`, name: "echo", arguments: { text: "x" } }],
				api: "unknown" as const,
				provider: "unknown" as const,
				model: "test-model",
				usage: EMPTY_USAGE,
				stopReason: "toolUse" as const,
				timestamp: Date.now(),
			};
			stream.push({ type: "done", reason: "toolUse", message });
			stream.end(message);
			return stream;
		};

		const events: string[] = [];
		await runAgentLoop(
			[{ role: "user", content: [{ type: "text", text: "go" }], timestamp: 0 }],
			{ messages: [], tools: [echo] },
			{
				model,
				maxTurns: 3,
				convertToLlm: (msgs) =>
					msgs.filter(
						(m) => m.role === "system" || m.role === "user" || m.role === "assistant" || m.role === "toolResult",
					),
			},
			async (event) => {
				events.push(event.type);
			},
			undefined,
			streamFn,
		);

		expect(callCount).toBe(3); // 3 轮后守卫强制结束，不再请求模型
		expect(events[events.length - 1]).toBe("agent_end");
	});
});
