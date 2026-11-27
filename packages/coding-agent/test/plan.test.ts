import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatPlan, formatPlanForPrompt, planPath, readPlan, updatePlan } from "../src/core/plans/plan-store.ts";
import { planTool } from "../src/core/tools/plan.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-plan-"));
	vi.spyOn(process, "cwd").mockReturnValue(dir);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(dir, { recursive: true, force: true });
});

describe("任务计划存储", () => {
	it("覆盖式更新并读取", () => {
		updatePlan("s1", [{ content: "第一步", status: "in_progress" }], dir);
		const plan = updatePlan(
			"s1",
			[
				{ content: "第一步", status: "completed" },
				{ content: "第二步", status: "pending" },
			],
			dir,
		);
		expect(plan).toHaveLength(2);
		expect(readPlan("s1", dir)[0].status).toBe("completed");
	});

	it("过滤空步骤，损坏文件返回空计划", () => {
		expect(updatePlan("s2", [{ content: "   ", status: "pending" }], dir)).toEqual([]);
		mkdirSync(join(dir, ".pi", "plans"), { recursive: true });
		writeFileSync(planPath("s3", dir), "{ not json", "utf-8");
		expect(readPlan("s3", dir)).toEqual([]);
	});

	it("格式化带状态标记与进度", () => {
		const items = [
			{ content: "a", status: "completed" as const },
			{ content: "b", status: "in_progress" as const },
			{ content: "c", status: "pending" as const },
		];
		expect(formatPlan(items)).toBe("- [x] a\n- [~] b\n- [ ] c");
		const prompt = formatPlanForPrompt(items);
		expect(prompt).toContain("1/3 完成");
		expect(prompt).toContain("未完成前不要声称任务完成");
	});

	it("plan 工具覆盖式写入当前会话计划", async () => {
		await planTool.execute(
			"t",
			{
				items: [
					{ content: "实现 filter", status: "in_progress" },
					{ content: "跑测试", status: "pending" },
				],
			},
			undefined,
			undefined,
			undefined as never,
		);
		expect(readPlan("default", dir).map((item) => item.status)).toEqual(["in_progress", "pending"]);
	});
});
