import { describe, expect, it } from "vitest";
import { compareRuns, summarize } from "../src/eval/runner.ts";
import type { EvalResult } from "../src/eval/types.ts";

function result(taskId: string, pass: boolean, tokens: number, cost = 0.001): EvalResult {
	return {
		taskId,
		suite: "smoke",
		description: "",
		model: "test/model",
		pass,
		reason: pass ? "ok" : "fail",
		turns: 2,
		toolCalls: 3,
		toolNames: ["read", "bash"],
		usedDelegate: false,
		usage: { input: tokens, output: 0, totalTokens: tokens, cost },
		durationMs: 1000,
		runIndex: 0,
	};
}

describe("评测汇总", () => {
	it("按运行次数统计 pass 率与每任务结果", () => {
		const summary = summarize([result("a", true, 100), result("a", false, 300), result("b", true, 200)]);
		expect(summary.runs).toBe(3);
		expect(summary.passed).toBe(2);
		expect(summary.passRate).toBeCloseTo(2 / 3);
		expect(summary.avgTokens).toBe(200);
		expect(summary.perTask.a).toEqual({ runs: 2, passed: 1 });
		expect(summary.perTask.b).toEqual({ runs: 1, passed: 1 });
	});

	it("对比上一次结果时给通过率与成本变化", () => {
		const previous = {
			results: [
				{ taskId: "a", pass: false, usage: { totalTokens: 100, cost: 0.002 } },
				{ taskId: "a", pass: false, usage: { totalTokens: 100, cost: 0.002 } },
			],
		};
		const lines = compareRuns(previous, [result("a", true, 50, 0.001)]);
		const line = lines.find((entry) => entry.includes("a："));
		expect(line).toContain("0% -> 100%");
		expect(line).toContain("50");
		expect(line).toContain("$0.0010");
	});
});
