import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pruneSessions } from "../src/core/session-retention.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-retention-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

function createSession(name: string, ageDays: number): string {
	const path = join(dir, name);
	writeFileSync(path, "{}\n", "utf-8");
	const when = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000);
	utimesSync(path, when, when);
	return path;
}

describe("会话保留策略", () => {
	it("只删除超出条数且超过年龄的文件", () => {
		const newest = createSession("a.jsonl", 0); // 超出条数但太新 → 保留
		const old1 = createSession("b.jsonl", 60);
		const old2 = createSession("c.jsonl", 60);
		const old3 = createSession("d.jsonl", 60);

		const deleted = pruneSessions(dir, { keep: 2, maxAgeDays: 30 });

		expect(deleted).toHaveLength(2);
		expect(existsSync(newest)).toBe(true);
		// 排序按 mtime：newest 第 1；其余三个同时间，保留其中一个，删两个
		expect([existsSync(old1), existsSync(old2), existsSync(old3)].filter(Boolean)).toHaveLength(1);
	});

	it("protectedPaths 永远不会被删除", () => {
		createSession("a.jsonl", 0);
		const protectedFile = createSession("b.jsonl", 90);
		createSession("c.jsonl", 90);

		const deleted = pruneSessions(dir, { keep: 1, maxAgeDays: 30, protectedPaths: [protectedFile] });

		expect(deleted).not.toContain(protectedFile);
		expect(existsSync(protectedFile)).toBe(true);
	});

	it("阈值内不删除任何文件", () => {
		createSession("a.jsonl", 100);
		expect(pruneSessions(dir, { keep: 10, maxAgeDays: 30 })).toEqual([]);
	});
});
