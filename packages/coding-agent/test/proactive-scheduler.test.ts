import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProactiveScheduler } from "../src/extensions/proactive/scheduler.ts";
import type { ProactiveJob } from "../src/extensions/proactive/store.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-sched-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

function job(overrides: Partial<ProactiveJob> = {}): ProactiveJob {
	return {
		id: "job-1",
		name: "早间日程",
		scene: "日程与时间",
		mode: "workflow",
		schedule: { kind: "cron", cron: "0 8 * * *" },
		prompt: "汇总今天日程",
		enabled: true,
		createdAt: 0,
		...overrides,
	};
}

describe("ProactiveScheduler", () => {
	it("同一分钟只触发一次", async () => {
		const fired: string[] = [];
		const scheduler = new ProactiveScheduler({
			cwd: dir,
			loadJobs: () => [job()],
			defaultChatId: () => "chat-1",
			run: async (j, chatId) => {
				fired.push(`${j.id}@${chatId}`);
			},
		});

		const now = new Date("2026-11-30T08:00:10+08:00");
		await scheduler.tick(now);
		await scheduler.tick(now);
		expect(fired).toEqual(["job-1@chat-1"]);
	});

	it("不同分钟会再次触发", async () => {
		const fired: string[] = [];
		const scheduler = new ProactiveScheduler({
			cwd: dir,
			loadJobs: () => [job()],
			defaultChatId: () => "chat-1",
			run: async () => {
				fired.push("x");
			},
		});

		await scheduler.tick(new Date("2026-11-30T08:00:05+08:00"));
		await scheduler.tick(new Date("2026-12-01T08:00:05+08:00"));
		expect(fired).toHaveLength(2);
	});

	it("停用的任务不触发；没有目标会话时跳过", async () => {
		const fired: string[] = [];
		const scheduler = new ProactiveScheduler({
			cwd: dir,
			loadJobs: () => [job({ enabled: false })],
			defaultChatId: () => "chat-1",
			run: async () => {
				fired.push("x");
			},
		});
		await scheduler.tick(new Date("2026-11-30T08:00:05+08:00"));
		expect(fired).toHaveLength(0);

		const noChat = new ProactiveScheduler({
			cwd: dir,
			loadJobs: () => [job()],
			defaultChatId: () => undefined,
			run: async () => {
				fired.push("y");
			},
		});
		await noChat.tick(new Date("2026-11-30T08:00:05+08:00"));
		expect(fired).toHaveLength(0);
	});

	it("单个任务失败不影响其它任务，并回调 onError", async () => {
		const errors: string[] = [];
		const fired: string[] = [];
		const scheduler = new ProactiveScheduler({
			cwd: dir,
			loadJobs: () => [job({ id: "bad" }), job({ id: "good" })],
			defaultChatId: () => "chat-1",
			run: async (j) => {
				if (j.id === "bad") throw new Error("boom");
				fired.push(j.id);
			},
			onError: (error) => {
				errors.push(error instanceof Error ? error.message : String(error));
			},
		});

		await scheduler.tick(new Date("2026-11-30T08:00:05+08:00"));
		expect(errors).toEqual(["boom"]);
		expect(fired).toEqual(["good"]);
	});

	it("一次性任务到点触发，之后不再重复", async () => {
		const fired: string[] = [];
		const scheduler = new ProactiveScheduler({
			cwd: dir,
			loadJobs: () => [job({ schedule: { kind: "once", at: "2026-11-30T15:00:00+08:00" } })],
			defaultChatId: () => "chat-1",
			run: async () => {
				fired.push("x");
			},
		});

		await scheduler.tick(new Date("2026-11-30T14:59:00+08:00"));
		expect(fired).toHaveLength(0);
		await scheduler.tick(new Date("2026-11-30T15:00:30+08:00"));
		await scheduler.tick(new Date("2026-11-30T15:01:00+08:00"));
		expect(fired).toHaveLength(1);
	});
});
