import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forget, listMemories, recall, remember, updateMemory } from "../src/core/memory/memory-store.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-memory-"));
	vi.spyOn(process, "cwd").mockReturnValue(dir);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(dir, { recursive: true, force: true });
});

describe("memory-store 长期记忆", () => {
	it("写入的 JSONL 不含内联向量", () => {
		remember("用户喜欢美式咖啡", "preference", ["coffee"]);
		const raw = readFileSync(join(dir, ".pi", "memory", "long-term.jsonl"), "utf-8");
		expect(raw).not.toContain("embedding");
	});

	it("remember 写入并可按关键词 recall", async () => {
		remember("用户喜欢美式咖啡", "preference", ["coffee"]);
		const result = await recall("美式");
		expect(result.mode).toBe("keyword");
		expect(result.entries.length).toBe(1);
		expect(result.entries[0].content).toContain("美式咖啡");
	});

	it("updateMemory 更新内容，forget 删除", async () => {
		const entry = remember("旧内容");
		const updated = updateMemory(entry.id, { content: "新内容", type: "fact" });
		expect(updated?.content).toBe("新内容");

		expect(forget(entry.id)).toBe(true);
		expect(forget(entry.id)).toBe(false);
		expect(listMemories().length).toBe(0);
	});

	it("损坏行被跳过，其余条目仍可用", async () => {
		remember("有效条目");
		// 追加一行非法 JSON
		const path = join(dir, ".pi", "memory", "long-term.jsonl");
		writeFileSync(path, `${readFileSync(path, "utf-8")}not-json\n`, "utf-8");

		const result = await recall("有效");
		expect(result.entries.length).toBe(1);
		expect(result.entries[0].content).toBe("有效条目");
	});
});
