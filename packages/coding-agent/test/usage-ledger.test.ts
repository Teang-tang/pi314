import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkBudget, formatBudgetStatus, readDailyUsage, recordUsage } from "../src/core/cost/usage-ledger.ts";

let dir: string;

function usage(input: number, output: number, cost: number): Usage {
	return {
		input,
		output,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: input + output,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
	};
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-usage-"));
	vi.stubEnv("PI_DAILY_TOKEN_BUDGET", "");
	vi.stubEnv("PI_DAILY_COST_BUDGET", "");
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

describe("每日用量账本", () => {
	it("累加多次调用", () => {
		recordUsage(usage(10, 5, 0.01), dir);
		recordUsage(usage(20, 10, 0.02), dir);

		const daily = readDailyUsage(dir);
		expect(daily.input).toBe(30);
		expect(daily.output).toBe(15);
		expect(daily.totalTokens).toBe(45);
		expect(daily.cost).toBeCloseTo(0.03);
	});

	it("未设上限时永不超限", () => {
		recordUsage(usage(1000, 1000, 5), dir);
		const status = checkBudget(dir);
		expect(status.exceeded).toBeUndefined();
		expect(formatBudgetStatus(status)).toContain("未设置预算上限");
	});

	it("token 上限触发 exceeded", () => {
		vi.stubEnv("PI_DAILY_TOKEN_BUDGET", "100");
		recordUsage(usage(80, 30, 0), dir);
		const status = checkBudget(dir);
		expect(status.exceeded).toBe("tokens");
		expect(status.remainingTokens).toBe(0);
	});

	it("成本上限触发 exceeded", () => {
		vi.stubEnv("PI_DAILY_COST_BUDGET", "0.5");
		recordUsage(usage(1, 1, 0.6), dir);
		expect(checkBudget(dir).exceeded).toBe("cost");
	});

	it("账本损坏时返回空账本", () => {
		recordUsage(usage(1, 1, 0), dir);
		expect(readDailyUsage(dir).totalTokens).toBe(2);
	});
});
