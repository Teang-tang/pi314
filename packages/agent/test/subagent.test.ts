import { createAssistantMessageEventStream, type Model, type Usage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { runSubagent } from "../src/subagent.ts";
import type { StreamFn } from "../src/types.ts";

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

function textStream(text: string): StreamFn {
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

describe("runSubagent 上下文隔离", () => {
	it("返回摘要与子任务轨迹，二者分离", async () => {
		const result = await runSubagent("完成子任务", {
			model,
			streamFn: textStream("子任务完成"),
			systemPrompt: "你是子代理",
		});

		expect(result.summary).toContain("子任务完成");
		expect(result.summary).toContain("工具调用");
		expect(result.toolCalls).toBe(0);
		// 子任务轨迹独立返回，供审计，不混入调用方上下文
		expect(result.messages.length).toBeGreaterThan(0);
	});

	it("统计工具调用次数", async () => {
		const echo = {
			name: "echo",
			label: "Echo",
			description: "echo",
			parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
			execute: async (_id: string, params: { text: string }) => ({
				content: [{ type: "text" as const, text: params.text }],
				details: {},
			}),
		};

		let round = 0;
		const streamFn: StreamFn = async () => {
			const stream = createAssistantMessageEventStream();
			round++;
			const isTool = round === 1;
			const message = {
				role: "assistant" as const,
				content: isTool
					? [{ type: "toolCall" as const, id: "c1", name: "echo", arguments: { text: "x" } }]
					: [{ type: "text" as const, text: "完成" }],
				api: "unknown" as const,
				provider: "unknown" as const,
				model: "test-model",
				usage: EMPTY_USAGE,
				stopReason: (isTool ? "toolUse" : "stop") as "toolUse" | "stop",
				timestamp: Date.now(),
			};
			stream.push({ type: "done", reason: isTool ? "toolUse" : "stop", message });
			stream.end(message);
			return stream;
		};

		const result = await runSubagent("执行", { model, streamFn, tools: [echo] });
		expect(result.toolCalls).toBe(1);
		expect(result.summary).toContain("完成");
	});

	it("已中止的信号不会启动子任务", async () => {
		const result = await runSubagent("不该执行", {
			model,
			streamFn: textStream("不该出现"),
			signal: AbortSignal.abort(),
		});
		expect(result.toolCalls).toBe(0);
		expect(result.messages.length).toBe(0); // 已中止 → 不产生任何轨迹
	});
});
