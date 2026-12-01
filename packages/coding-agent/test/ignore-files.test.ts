import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ignore from "ignore";
import { afterEach, describe, expect, it } from "vitest";
import { addIgnoreRules, IGNORE_FILE_NAMES } from "../src/utils/ignore-files.ts";

const roots: string[] = [];

function makeRoot(): string {
	const root = mkdtempSync(join(tmpdir(), "pi-ignore-"));
	roots.push(root);
	return root;
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("addIgnoreRules", () => {
	it("按顺序读取 .gitignore/.ignore/.fdignore", () => {
		expect(IGNORE_FILE_NAMES).toEqual([".gitignore", ".ignore", ".fdignore"]);
	});

	it("合并根目录三个忽略文件，跳过注释与空行", () => {
		const root = makeRoot();
		writeFileSync(join(root, ".gitignore"), "# comment\n\nnode_modules/\n");
		writeFileSync(join(root, ".ignore"), "*.log\n");
		writeFileSync(join(root, ".fdignore"), "\\#keep\n");

		const ig = ignore();
		addIgnoreRules(ig, root, root);
		expect(ig.ignores("node_modules/pkg/index.js")).toBe(true);
		expect(ig.ignores("debug.log")).toBe(true);
		// 转义的 \# 是字面量模式，不是注释。
		expect(ig.ignores("#keep")).toBe(true);
		expect(ig.ignores("src/index.ts")).toBe(false);
	});

	it("子目录规则带相对前缀，不误伤同级目录", () => {
		const root = makeRoot();
		const child = join(root, "packages", "a");
		mkdirSync(child, { recursive: true });
		writeFileSync(join(child, ".gitignore"), "dist/\n");

		const ig = ignore();
		addIgnoreRules(ig, child, root);
		expect(ig.ignores("packages/a/dist/out.js")).toBe(true);
		expect(ig.ignores("packages/b/dist/out.js")).toBe(false);
	});
});
