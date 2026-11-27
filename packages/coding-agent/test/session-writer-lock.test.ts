import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "../src/core/session-manager.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-writer-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("会话单写者锁", () => {
	it("同一会话被另一个存活的写入者占用时拒绝打开", () => {
		const first = SessionManager.create(dir);
		const file = first.getSessionFile();
		expect(file).toBeTruthy();
		expect(existsSync(`${file}.writer`)).toBe(true);

		expect(() => SessionManager.open(file!)).toThrow(/正在被另一个进程使用/);

		first.close();
		expect(existsSync(`${file}.writer`)).toBe(false);

		const second = SessionManager.open(file!);
		expect(second.getSessionFile()).toBe(file);
		second.close();
	});

	it("close 幂等", () => {
		const manager = SessionManager.create(dir);
		manager.close();
		expect(() => manager.close()).not.toThrow();
	});
});
