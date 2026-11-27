import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type Model, type Usage } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUILTIN_AGENT_PROFILES } from "../src/core/agents/profiles.ts";
import { createDelegateToolDefinition } from "../src/core/tools/delegate.ts";
import { buildSubagentTools } from "../src/core/tools/subagent-tools.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-delegate-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

const model = {
	id: "test-model",
	name: "test",
	api: "unknown",
	provider: "test",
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
			provider: "test" as const,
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

function createTool() {
	return createDelegateToolDefinition({
		cwd: dir,
		parentModel: () => model,
		resolveModel: (spec) => (spec === "test/test-model" ? model : undefined),
		streamFn: textStream("子代理结论"),
		loadProfiles: () => [...BUILTIN_AGENT_PROFILES],
		buildTools: (names) => buildSubagentTools(dir, names),
	});
}

describe("delegate 工具", () => {
	it("描述里列出可用 profile", () => {
		expect(createTool().description).toContain("explore");
		expect(createTool().description).toContain("reviewer");
	});

	it("未知 profile 直接报错，不启动子代理", async () => {
		await expect(
			createTool().execute("t", { task: "x", agent: "nope" }, undefined, undefined, undefined as never),
		).rejects.toThrow(/未知子代理 profile/);
	});

	it("父任务已取消时不启动子代理", async () => {
		await expect(
			createTool().execute("t", { task: "x", agent: "explore" }, AbortSignal.abort(), undefined, undefined as never),
		).rejects.toThrow(/已取消/);
	});

	it("无法解析的模型报错", async () => {
		await expect(
			createTool().execute(
				"t",
				{ task: "x", agent: "explore", model: "no-such/model" },
				undefined,
				undefined,
				undefined as never,
			),
		).rejects.toThrow(/无法解析模型/);
	});

	it("子代理工具集排除 delegate 自身，保证深度为 1", () => {
		const tools = buildSubagentTools(dir, ["read", "delegate", "bogus"]);
		expect(tools.map((tool) => tool.name)).toEqual(["read"]);
	});

	it("执行一次并把结果与预算写进 details", async () => {
		const result = await createTool().execute(
			"t",
			{ task: "看看 README", agent: "explore" },
			undefined,
			undefined,
			undefined as never,
		);
		expect(result.details?.agent).toBe("explore");
		expect(result.details?.summary).toContain("子代理结论");
		expect(result.details?.turns).toBe(1);
		expect(result.isError).toBeUndefined();
	});
});
