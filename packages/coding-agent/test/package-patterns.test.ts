import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	expandPackageGlob,
	hasGlobPattern,
	isOverridePattern,
	isPattern,
	splitPatterns,
} from "../src/core/package-patterns.ts";

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("package-patterns", () => {
	it("isPattern 覆盖覆盖符与通配符", () => {
		expect(isPattern("!x")).toBe(true);
		expect(isPattern("+x")).toBe(true);
		expect(isPattern("-x")).toBe(true);
		expect(isPattern("a/*.ts")).toBe(true);
		expect(isPattern("a?.ts")).toBe(true);
		expect(isPattern("plain")).toBe(false);
	});

	it("isOverridePattern 只认前缀符号", () => {
		expect(isOverridePattern("!x")).toBe(true);
		expect(isOverridePattern("a/*.ts")).toBe(false);
	});

	it("splitPatterns 保持原顺序", () => {
		expect(splitPatterns(["a", "!b", "c", "+d"])).toEqual({
			plain: ["a", "c"],
			patterns: ["!b", "+d"],
		});
	});

	it("expandPackageGlob 过滤点路径并排序", () => {
		const root = mkdtempSync(join(tmpdir(), "pi-glob-"));
		roots.push(root);
		mkdirSync(join(root, "dir"), { recursive: true });
		writeFileSync(join(root, "dir", "b.ts"), "");
		writeFileSync(join(root, "dir", "a.ts"), "");
		mkdirSync(join(root, ".hidden"), { recursive: true });
		writeFileSync(join(root, ".hidden", "c.ts"), "");

		const matches = expandPackageGlob("**/*.ts", root);
		expect(matches.map((m) => m.replace(root, "").replace(/\\/g, "/"))).toEqual(["/dir/a.ts", "/dir/b.ts"]);
		expect(hasGlobPattern("**/*.ts")).toBe(true);
	});
});
