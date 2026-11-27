import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionEntry } from "../src/core/session-manager.ts";
import { validateSessionEntries, validateSessionFile } from "../src/eval/replay.ts";

const USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function entries(): SessionEntry[] {
	return [
		{
			type: "message",
			id: "u1",
			parentId: null,
			timestamp: "t",
			message: { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 0 },
		},
		{
			type: "message",
			id: "a1",
			parentId: "u1",
			timestamp: "t",
			message: {
				role: "assistant",
				content: [{ type: "toolCall", id: "c1", name: "read", arguments: {} }],
				api: "unknown",
				provider: "unknown",
				model: "m",
				usage: USAGE,
				stopReason: "toolUse",
				timestamp: 0,
			},
		},
		{
			type: "message",
			id: "t1",
			parentId: "a1",
			timestamp: "t",
			message: {
				role: "toolResult",
				toolCallId: "c1",
				toolName: "read",
				content: [{ type: "text", text: "x" }],
				details: {},
				isError: false,
				timestamp: 0,
			},
		},
	] as unknown as SessionEntry[];
}

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-replay-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("L2 轨迹回放不变量", () => {
	it("正常链路通过", () => {
		expect(validateSessionEntries(entries())).toEqual({ ok: true, errors: [] });
	});

	it("parentId 断链会报错", () => {
		const broken = entries();
		broken[1] = { ...broken[1], parentId: "ghost" };
		const finding = validateSessionEntries(broken);
		expect(finding.ok).toBe(false);
		expect(finding.errors.some((error) => error.includes("悬空"))).toBe(true);
	});

	it("toolResult 找不到 toolCall 会报错", () => {
		const broken = entries();
		const toolResult = broken[2] as unknown as { message: { toolCallId: string } };
		toolResult.message.toolCallId = "cX";
		const finding = validateSessionEntries(broken);
		expect(finding.ok).toBe(false);
		expect(finding.errors.some((error) => error.includes("找不到对应 toolCall"))).toBe(true);
	});

	it("重复 id 会报错", () => {
		const broken = entries();
		broken[2] = { ...broken[2], id: "u1" };
		expect(validateSessionEntries(broken).errors.some((error) => error.includes("重复"))).toBe(true);
	});

	it("compaction 指向不存在的条目会报错", () => {
		const broken = [
			...entries(),
			{
				type: "compaction",
				id: "k1",
				parentId: "t1",
				timestamp: "t",
				summary: "s",
				firstKeptEntryId: "ghost",
				tokensBefore: 1,
			},
		] as unknown as SessionEntry[];
		expect(validateSessionEntries(broken).errors.some((error) => error.includes("firstKeptEntryId"))).toBe(true);
	});

	it("会话文件需要 session 头", () => {
		const file = join(dir, "s.jsonl");
		writeFileSync(file, `${JSON.stringify({ type: "session", id: "s", timestamp: "t", cwd: dir })}\n`, "utf-8");
		expect(validateSessionFile(file).ok).toBe(true);

		const bad = join(dir, "bad.jsonl");
		writeFileSync(bad, `${JSON.stringify(entries()[0])}\n`, "utf-8");
		expect(validateSessionFile(bad).errors.some((error) => error.includes("session 头"))).toBe(true);
	});
});
