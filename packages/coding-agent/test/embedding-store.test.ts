import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadEmbeddings, saveEmbedding } from "../src/core/memory/embedding-store.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-vec-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("向量旁路存储", () => {
	it("追加写入并按 id 读取", () => {
		saveEmbedding("a", [1, 0, 0], dir);
		saveEmbedding("b", [0, 1, 0], dir);

		const vectors = loadEmbeddings(dir, ["a", "b", "missing"]);
		expect(vectors.size).toBe(2);
		expect([...(vectors.get("a") ?? [])]).toEqual([1, 0, 0]);
		expect([...(vectors.get("b") ?? [])]).toEqual([0, 1, 0]);
	});

	it("同一 id 再次保存会覆盖索引指向", () => {
		saveEmbedding("a", [1, 0, 0], dir);
		saveEmbedding("a", [0, 0, 1], dir);
		expect([...(loadEmbeddings(dir, ["a"]).get("a") ?? [])]).toEqual([0, 0, 1]);
	});

	it("空向量被忽略", () => {
		saveEmbedding("empty", [], dir);
		expect(loadEmbeddings(dir, ["empty"]).size).toBe(0);
	});
});
