import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	addJob,
	markJobFired,
	proactiveFilePath,
	readJobs,
	removeJob,
	setJobEnabled,
} from "../src/extensions/proactive/store.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-proactive-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("主动任务存储", () => {
	it("新增、读取、删除任务", () => {
		const job = addJob(
			{
				name: "早间日程",
				scene: "日程与时间",
				schedule: { kind: "cron", cron: "0 8 * * *" },
				prompt: "汇总今天日程",
			},
			dir,
		);
		expect(job.enabled).toBe(true);
		expect(readJobs(dir)).toHaveLength(1);

		expect(setJobEnabled(job.id, false, dir)?.enabled).toBe(false);
		expect(removeJob(job.id, dir)).toBe(true);
		expect(removeJob(job.id, dir)).toBe(false);
		expect(readJobs(dir)).toHaveLength(0);
	});

	it("mode 缺省为 workflow，显式 agent 可持久化", () => {
		const plain = addJob(
			{ name: "a", scene: "自定义", schedule: { kind: "cron", cron: "0 9 * * *" }, prompt: "p" },
			dir,
		);
		expect(plain.mode).toBe("workflow");

		const agent = addJob(
			{
				name: "b",
				scene: "自定义",
				mode: "agent",
				schedule: { kind: "cron", cron: "0 9 * * *" },
				prompt: "p",
			},
			dir,
		);
		expect(agent.mode).toBe("agent");
		expect(readJobs(dir).map((job) => job.mode)).toEqual(["workflow", "agent"]);
	});

	it("旧文件缺少 mode 时按 workflow 读取", () => {
		const file = proactiveFilePath(dir);
		mkdirSync(join(dir, ".pi"), { recursive: true });
		writeFileSync(
			file,
			JSON.stringify({
				version: 1,
				jobs: [
					{
						id: "legacy",
						name: "旧任务",
						scene: "自定义",
						schedule: { kind: "cron", cron: "0 9 * * *" },
						prompt: "p",
						enabled: true,
						createdAt: 0,
					},
				],
			}),
			"utf-8",
		);
		expect(readJobs(dir)[0].mode).toBe("workflow");
	});

	it("记录触发时间", () => {
		const job = addJob(
			{
				name: "学习汇总",
				scene: "学习与信息",
				schedule: { kind: "once", at: "2026-12-01T21:00:00+08:00" },
				prompt: "汇总",
			},
			dir,
		);
		markJobFired(job.id, 123, dir);
		expect(readJobs(dir)[0].lastFiredAt).toBe(123);
	});

	it("文件不存在返回空数组，损坏时抛出可读错误", () => {
		expect(readJobs(dir)).toEqual([]);

		const file = proactiveFilePath(dir);
		mkdirSync(join(dir, ".pi"), { recursive: true });
		writeFileSync(file, "{ not json", "utf-8");
		expect(() => readJobs(dir)).toThrow(/不是合法 JSON/);
	});

	it("写入是完整 JSON，版本为 1", () => {
		addJob({ name: "x", scene: "自定义", schedule: { kind: "cron", cron: "0 9 * * *" }, prompt: "p" }, dir);
		const parsed = JSON.parse(readFileSync(proactiveFilePath(dir), "utf-8")) as { version: number };
		expect(parsed.version).toBe(1);
	});
});
