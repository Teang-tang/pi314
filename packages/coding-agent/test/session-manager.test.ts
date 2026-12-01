import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai/compat";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "../src/core/session-manager.ts";

const roots: string[] = [];

function makeRoot(): string {
	const root = mkdtempSync(join(tmpdir(), "pi-session-"));
	roots.push(root);
	return root;
}

function userMessage(text: string): Message {
	return { role: "user", content: text, timestamp: Date.now() } as Message;
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("SessionManager", () => {
	it("创建会话、追加消息并持久化", () => {
		const root = makeRoot();
		const cwd = join(root, "project");
		const sessionDir = join(root, "sessions");
		const manager = SessionManager.create(cwd, sessionDir);

		const id = manager.appendMessage(userMessage("hello"));
		expect(id).toBeTruthy();
		expect(manager.getEntryCount()).toBe(1);
		expect(manager.getEntries()[0]?.type).toBe("message");

		const file = manager.getSessionFile();
		expect(file).toBeTruthy();
		const sessionId = manager.getSessionId();
		manager.close();

		const reopened = SessionManager.open(file!);
		expect(reopened.getSessionId()).toBe(sessionId);
		expect(reopened.getEntryCount()).toBe(1);
		reopened.close();
	});

	it("会话名称可写入并读回", () => {
		const root = makeRoot();
		const manager = SessionManager.create(join(root, "project"), join(root, "sessions"));
		manager.appendSessionInfo("demo");
		expect(manager.getSessionName()).toBe("demo");
		manager.close();
	});

	it("不同 cwd 创建的是独立会话文件", () => {
		const root = makeRoot();
		const sessionDir = join(root, "sessions");
		const a = SessionManager.create(join(root, "a"), sessionDir);
		const b = SessionManager.create(join(root, "b"), sessionDir);
		expect(a.getSessionFile()).not.toBe(b.getSessionFile());
		expect(a.getCwd()).toBe(join(root, "a"));
		expect(b.getCwd()).toBe(join(root, "b"));
		a.close();
		b.close();
	});
});
