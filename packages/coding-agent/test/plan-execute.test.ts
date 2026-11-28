import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool, runSubagent } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readPlan } from "../src/core/plans/plan-store.ts";
import {
	classifyFailure,
	computeReadyIndices,
	createPlanExecuteToolDefinition,
	type PhaseStatus,
	parsePlanResponse,
	parseVerify,
} from "../src/core/tools/plan-execute.ts";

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

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-pe-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

function createTool() {
	return createPlanExecuteToolDefinition({
		cwd: dir,
		parentModel: () => model,
		resolveModel: () => undefined,
		streamFn: async () => {
			throw new Error("不应调用模型");
		},
		buildTools: () => [],
		getSessionId: () => "test-session",
	});
}

describe("Plan-and-Execute 解析", () => {
	it("从代码围栏或纯文本里抽出计划", () => {
		const fenced = '```json\n{"steps":[{"title":"实现 A","detail":"改 a.js","acceptance":"node test.js"}]}\n```';
		expect(parsePlanResponse(fenced)).toEqual([
			{ title: "实现 A", detail: "改 a.js", acceptance: "node test.js", dependsOn: [] },
		]);

		const bare = '{"steps":[{"title":"第一步"}]}';
		expect(parsePlanResponse(bare)?.[0]).toEqual({
			title: "第一步",
			detail: "第一步",
			acceptance: "",
			dependsOn: [],
		});
	});

	it("依赖：缺省前一步，显式 [] 允许并行，越界依赖被丢弃", () => {
		const steps = parsePlanResponse(
			JSON.stringify({
				steps: [{ title: "A", dependsOn: [] }, { title: "B" }, { title: "C", dependsOn: [0, 1, 9] }],
			}),
		);
		expect(steps?.map((step) => step.dependsOn)).toEqual([[], [0], [0, 1]]);
	});

	it("非法输出返回 undefined", () => {
		expect(parsePlanResponse("我不会")).toBeUndefined();
		expect(parsePlanResponse('{"steps":[]}')).toBeUndefined();
		expect(parsePlanResponse('{"steps":[{"detail":"no title"}]}')).toBeUndefined();
	});

	it("按依赖计算可执行步骤", () => {
		const steps = [{ dependsOn: [] }, { dependsOn: [] }, { dependsOn: [0, 1] }];
		const statuses: PhaseStatus[] = ["pending", "pending", "pending"];
		expect(computeReadyIndices(steps, statuses)).toEqual([0, 1]);
		statuses[0] = "completed";
		expect(computeReadyIndices(steps, statuses)).toEqual([1]);
		statuses[1] = "completed";
		expect(computeReadyIndices(steps, statuses)).toEqual([2]);
	});

	it("验收失败分类", () => {
		expect(classifyFailure(0, "ok", false)).toBe("none");
		expect(classifyFailure(1, "bash: node: command not found", true)).toBe("command_not_found");
		expect(classifyFailure(1, "AssertionError: expected 5 got 3", true)).toBe("assertion");
		expect(classifyFailure(1, "Command timed out after 10 seconds", true)).toBe("timeout");
		expect(classifyFailure(1, "", true)).toBe("nonzero_exit");
	});

	it("VERIFY 取最后一次标记，缺省为 FAIL", () => {
		expect(parseVerify("...\nVERIFY: PASS")).toBe("PASS");
		expect(parseVerify("VERIFY: FAIL\n改完再看\nVERIFY: PASS")).toBe("PASS");
		expect(parseVerify("完成了")).toBe("FAIL");
	});
});

function fakeTool(name: string): AgentTool<any> {
	return {
		name,
		label: name,
		description: name,
		parameters: { type: "object", properties: {} },
		execute: async () => ({ content: [], details: {} }),
	};
}

function subagentResult(summary: string) {
	return {
		summary,
		messages: [],
		toolCalls: 0,
		turns: 1,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		durationMs: 0,
		stopReason: "stop",
		aborted: false,
		timedOut: false,
	};
}

describe("Plan-and-Execute 控制流", () => {
	it("失败后重规划并收敛；规划器拿到只读工具", async () => {
		const plannerTools: string[][] = [];
		let plannerCalls = 0;
		let acceptCalls = 0;
		const calls: Array<{ systemPrompt: string; toolNames: string[]; maxTurns: number | undefined }> = [];

		const fakeRun: typeof runSubagent = async (_prompt, opts) => {
			calls.push({
				systemPrompt: opts.systemPrompt ?? "",
				toolNames: (opts.tools ?? []).map((tool) => tool.name),
				maxTurns: opts.maxTurns,
			});
			if ((opts.systemPrompt ?? "").includes("规划器")) {
				plannerCalls++;
				plannerTools.push((opts.tools ?? []).map((tool) => tool.name));
				const steps =
					plannerCalls === 1
						? [{ title: "实现 A", detail: "", acceptance: "true", dependsOn: [] }]
						: [{ title: "修正 A", detail: "", acceptance: "true", dependsOn: [] }];
				return subagentResult(JSON.stringify({ steps }));
			}
			return subagentResult("完成\nVERIFY: PASS");
		};

		const tool = createPlanExecuteToolDefinition({
			cwd: dir,
			parentModel: () => model,
			resolveModel: () => undefined,
			streamFn: async () => {
				throw new Error("不应调用模型");
			},
			buildTools: (names) => names.map(fakeTool),
			getSessionId: () => "test-session",
			internals: {
				runSubagent: fakeRun,
				runAcceptance: async () => {
					acceptCalls++;
					return acceptCalls === 1
						? { ok: false, exitCode: 1, output: "AssertionError: expected 5 got 3", class: "assertion" }
						: { ok: true, exitCode: 0, output: "ok", class: "none" };
				},
			},
		});

		const result = await tool.execute("t", { task: "做一件事" }, undefined, undefined, undefined as never);

		expect(plannerCalls).toBe(2);
		expect(acceptCalls).toBe(2);
		expect(result.details?.replans).toBe(1);
		expect(result.details?.phases).toBe(2);
		expect(result.details?.completed).toBe(1);
		expect(result.details?.verified).toBe(1);
		expect(result.isError).toBeUndefined();
		// 计划文件不应把已完成步骤重复写入。
		expect(readPlan("test-session", dir).map((item) => item.content)).toEqual(["修正 A"]);
		// 规划器只有只读工具、且有多轮余量；执行器有完整编码工具。
		expect(plannerTools[0]).toEqual(["read", "grep", "find", "ls"]);
		const plannerCall = calls.find((call) => call.systemPrompt.includes("规划器"));
		expect(plannerCall?.maxTurns).toBe(4);
		const executorCall = calls.find((call) => call.systemPrompt.includes("执行器"));
		expect(executorCall?.toolNames).toEqual(["read", "write", "edit", "bash", "grep", "find", "ls"]);
	});
});

describe("Plan-and-Execute 工具", () => {
	it("空任务直接报错，不启动规划", async () => {
		await expect(createTool().execute("t", { task: "  " }, undefined, undefined, undefined as never)).rejects.toThrow(
			/task 不能为空/,
		);
	});

	it("无法解析的模型报错", async () => {
		await expect(
			createTool().execute(
				"t",
				{ task: "做点事", model: "no-such/model" },
				undefined,
				undefined,
				undefined as never,
			),
		).rejects.toThrow(/无法解析模型/);
	});
});
