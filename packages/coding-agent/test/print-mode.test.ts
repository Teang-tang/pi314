import { describe, expect, it } from "vitest";
import type { Args } from "../src/cli/args.ts";
import { runPrintMode } from "../src/cli/print-mode.ts";

function args(messages: string[]): Args {
	return {
		messages,
		fileArgs: [],
		unknownFlags: new Map(),
		diagnostics: [],
	} as Args;
}

describe("print 模式", () => {
	it("没有消息时返回用法错误码，不创建模型运行时", async () => {
		await expect(runPrintMode(args([]))).resolves.toBe(2);
	});
});
