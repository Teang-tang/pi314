import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readJobs } from "../src/extensions/proactive/store.ts";
import { createProactiveToolDefinitions } from "../src/extensions/proactive/tools.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-ptools-"));
	vi.spyOn(process, "cwd").mockReturnValue(dir);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(dir, { recursive: true, force: true });
});

/** 直接调用工具定义；这些工具不读取 signal/onUpdate/ctx，测试里传空值即可。 */
function call(name: string, params: Record<string, unknown>): Promise<unknown> {
	const definition = createProactiveToolDefinitions().find((entry) => entry.name === name);
	if (!definition) throw new Error(`missing tool: ${name}`);
	return definition.execute("test-call", params as never, undefined, undefined, undefined as never);
}

describe("schedule_push 的 agent/workflow 选择", () => {
	it("默认 workflow：固定提醒不跑 agent", async () => {
		await call("schedule_push", { prompt: "提醒我十点开会", cron: "0 8 * * *" });
		expect(readJobs(dir)[0].mode).toBe("workflow");
	});

	it("显式 agent：需要推理的汇总任务", async () => {
		await call("schedule_push", {
			prompt: "汇总今天日程并给出优先级建议",
			cron: "0 8 * * *",
			mode: "agent",
		});
		expect(readJobs(dir)[0].mode).toBe("agent");
	});

	it("cron 与 at 互斥", async () => {
		await expect(
			call("schedule_push", {
				prompt: "x",
				cron: "0 8 * * *",
				at: "2026-12-01T08:00:00+08:00",
			}),
		).rejects.toThrow(/只能提供一个/);
	});
});
