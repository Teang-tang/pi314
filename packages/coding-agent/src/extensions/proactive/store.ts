/**
 * 主动任务（定时推送）的持久化：`.pi/proactive.json`。
 *
 * 任务由 agent 自己通过 `schedule_push` 工具写入，网关里的调度器读取并触发。
 * 文件损坏时读取抛错（由调度器捕获记录），写入始终是整文件重写，避免半行。
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { uuidv7 } from "@earendil-works/pi-ai";
import { CONFIG_DIR_NAME } from "../../config.ts";
import { atomicWriteFileSync } from "../../utils/atomic-write.ts";
import { withFileLockSync } from "../../utils/file-lock.ts";

export type ProactiveSchedule = { kind: "cron"; cron: string } | { kind: "once"; at: string };

/**
 * 执行方式。定时任务多数是确定性动作，不该每次都跑 agent。
 * - workflow：直接把 prompt 当作要发送的内容，零 LLM 调用，成本为 0、结果确定
 * - agent：需要读上下文或推理时才用，在干净会话里执行，只把结果发回
 */
export type ProactiveMode = "workflow" | "agent";

export interface ProactiveJob {
	id: string;
	name: string;
	scene: string;
	mode: ProactiveMode;
	schedule: ProactiveSchedule;
	/** workflow 模式下是消息正文；agent 模式下是给 agent 的任务指令。 */
	prompt: string;
	/** 目标会话；缺省时调度器使用最近的飞书会话。 */
	chatId?: string;
	enabled: boolean;
	createdAt: number;
	lastFiredAt?: number;
}

interface ProactiveFile {
	version: 1;
	jobs: ProactiveJob[];
}

export function proactiveFilePath(cwd = process.cwd()): string {
	return join(cwd, CONFIG_DIR_NAME, "proactive.json");
}

function isSchedule(value: unknown): value is ProactiveSchedule {
	if (typeof value !== "object" || value === null) return false;
	const record = value as Record<string, unknown>;
	if (record.kind === "cron") return typeof record.cron === "string";
	if (record.kind === "once") return typeof record.at === "string";
	return false;
}

/** 磁盘上的任务：`mode` 是后加的字段，旧文件可能没有。 */
type StoredJob = Omit<ProactiveJob, "mode"> & { mode?: unknown };

function isJob(value: unknown): value is StoredJob {
	if (typeof value !== "object" || value === null) return false;
	const job = value as Record<string, unknown>;
	return (
		typeof job.id === "string" &&
		typeof job.name === "string" &&
		typeof job.scene === "string" &&
		typeof job.prompt === "string" &&
		typeof job.enabled === "boolean" &&
		typeof job.createdAt === "number" &&
		isSchedule(job.schedule)
	);
}

/** 读取全部任务；文件不存在返回空数组，格式错误抛错。旧任务缺省为 workflow。 */
export function readJobs(cwd = process.cwd()): ProactiveJob[] {
	const file = proactiveFilePath(cwd);
	if (!existsSync(file)) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(file, "utf-8"));
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`${file} 不是合法 JSON：${reason}`);
	}
	const jobs = (parsed as Partial<ProactiveFile> | null)?.jobs;
	if (!Array.isArray(jobs)) return [];
	return jobs.filter(isJob).map((job) => ({ ...job, mode: job.mode === "agent" ? "agent" : "workflow" }));
}

function writeJobs(jobs: ProactiveJob[], cwd = process.cwd()): void {
	const file = proactiveFilePath(cwd);
	mkdirSync(dirname(file), { recursive: true });
	const payload: ProactiveFile = { version: 1, jobs };
	atomicWriteFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
}

export interface NewProactiveJob {
	name: string;
	scene: string;
	mode?: ProactiveMode;
	schedule: ProactiveSchedule;
	prompt: string;
	chatId?: string;
}

/** 追加一个任务并返回它。 */
export function addJob(input: NewProactiveJob, cwd = process.cwd()): ProactiveJob {
	const job: ProactiveJob = {
		id: uuidv7(),
		name: input.name,
		scene: input.scene,
		mode: input.mode ?? "workflow",
		schedule: input.schedule,
		prompt: input.prompt,
		enabled: true,
		createdAt: Date.now(),
		...(input.chatId ? { chatId: input.chatId } : {}),
	};
	withFileLockSync(proactiveFilePath(cwd), () => {
		writeJobs([...readJobs(cwd), job], cwd);
	});
	return job;
}

/** 删除任务；返回是否删除成功。 */
export function removeJob(id: string, cwd = process.cwd()): boolean {
	return withFileLockSync(proactiveFilePath(cwd), () => {
		const jobs = readJobs(cwd);
		const next = jobs.filter((job) => job.id !== id);
		if (next.length === jobs.length) return false;
		writeJobs(next, cwd);
		return true;
	});
}

/** 启用/停用任务；返回更新后的任务，不存在返回 undefined。 */
export function setJobEnabled(id: string, enabled: boolean, cwd = process.cwd()): ProactiveJob | undefined {
	return withFileLockSync(proactiveFilePath(cwd), () => {
		const jobs = readJobs(cwd);
		const index = jobs.findIndex((job) => job.id === id);
		if (index === -1) return undefined;
		const updated: ProactiveJob = { ...jobs[index], enabled };
		jobs[index] = updated;
		writeJobs(jobs, cwd);
		return updated;
	});
}

/** 记录一次触发时间（用于审计与排查重复推送）。 */
export function markJobFired(id: string, at = Date.now(), cwd = process.cwd()): void {
	withFileLockSync(proactiveFilePath(cwd), () => {
		const jobs = readJobs(cwd);
		const index = jobs.findIndex((job) => job.id === id);
		if (index === -1) return;
		jobs[index] = { ...jobs[index], lastFiredAt: at };
		writeJobs(jobs, cwd);
	});
}
