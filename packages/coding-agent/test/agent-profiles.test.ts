import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadAgentProfiles } from "../src/core/agents/profiles.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-agents-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

function writeProfile(name: string, content: string): void {
	const agentsDir = join(dir, ".pi", "agents");
	mkdirSync(agentsDir, { recursive: true });
	writeFileSync(join(agentsDir, name), content, "utf-8");
}

describe("子代理 profile 加载", () => {
	it("没有项目文件时返回内置 profile，默认只读", () => {
		const { profiles } = loadAgentProfiles(dir);
		const names = profiles.map((profile) => profile.name);
		expect(names).toContain("explore");
		expect(names).toContain("reviewer");
		const explore = profiles.find((profile) => profile.name === "explore");
		expect(explore?.tools).toEqual(["read", "grep", "find", "ls"]);
		expect(explore?.context).toBe("fresh");
	});

	it("解析 frontmatter 的 tools / model / maxTurns / context", () => {
		writeProfile(
			"tester.md",
			`---
name: tester
description: 测试用子代理
tools: read, grep, bogus
model: anthropic/claude-haiku
maxTurns: 5
context: fork
---
你是测试子代理。`,
		);
		const { profiles } = loadAgentProfiles(dir);
		const tester = profiles.find((profile) => profile.name === "tester");
		expect(tester?.tools).toEqual(["read", "grep", "bogus"]);
		expect(tester?.model).toBe("anthropic/claude-haiku");
		expect(tester?.maxTurns).toBe(5);
		expect(tester?.context).toBe("fork");
		expect(tester?.systemPrompt).toBe("你是测试子代理。");
	});

	it("非法名字或缺少描述会被跳过并给出诊断", () => {
		writeProfile(
			"bad-name.md",
			`---
name: Bad_Name
description: x
---
body`,
		);
		writeProfile(
			"no-desc.md",
			`---
name: nodesc
---
body`,
		);
		const { profiles, diagnostics } = loadAgentProfiles(dir);
		expect(profiles.find((profile) => profile.name === "Bad_Name")).toBeUndefined();
		expect(profiles.find((profile) => profile.name === "nodesc")).toBeUndefined();
		expect(diagnostics.length).toBe(2);
	});

	it("同名 profile 覆盖内置", () => {
		writeProfile(
			"explore.md",
			`---
name: explore
description: 自定义探索
tools: read
---
自定义提示`,
		);
		const { profiles } = loadAgentProfiles(dir);
		const explore = profiles.filter((profile) => profile.name === "explore");
		expect(explore).toHaveLength(1);
		expect(explore[0].description).toBe("自定义探索");
		expect(explore[0].tools).toEqual(["read"]);
	});
});
