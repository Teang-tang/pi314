import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIG_DIR_NAME } from "../src/config.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

const roots: string[] = [];

function makeRoot(): string {
	const root = mkdtempSync(join(tmpdir(), "pi-settings-"));
	roots.push(root);
	return root;
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("SettingsManager", () => {
	it("无配置文件时返回默认值", () => {
		const root = makeRoot();
		const settings = SettingsManager.create(join(root, "project"), join(root, "agent"), { projectTrusted: false });
		expect(settings.getDefaultModel()).toBeUndefined();
		expect(settings.getDefaultProvider()).toBeUndefined();
		expect(settings.isProjectTrusted()).toBe(false);
	});

	it("全局设置写入后可重新加载", async () => {
		const root = makeRoot();
		const cwd = join(root, "project");
		const agentDir = join(root, "agent");
		const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
		settings.setTheme("dark");
		settings.setDefaultModelAndProvider("anthropic", "claude-sonnet-4-5");
		await settings.flush();

		const reloaded = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
		expect(reloaded.getTheme()).toBe("dark");
		expect(reloaded.getDefaultProvider()).toBe("anthropic");
		expect(reloaded.getDefaultModel()).toBe("claude-sonnet-4-5");
	});

	it("未信任项目时忽略项目级设置", () => {
		const root = makeRoot();
		const cwd = join(root, "project");
		const projectDir = join(cwd, CONFIG_DIR_NAME);
		mkdirSync(projectDir, { recursive: true });
		writeFileSync(join(projectDir, "settings.json"), JSON.stringify({ theme: "light" }));

		const untrusted = SettingsManager.create(cwd, join(root, "agent"), { projectTrusted: false });
		expect(untrusted.getTheme()).toBeUndefined();

		const trusted = SettingsManager.create(cwd, join(root, "agent"), { projectTrusted: true });
		expect(trusted.getTheme()).toBe("light");
	});
});
