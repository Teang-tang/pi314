/**
 * 主动任务调度器：按 cron 或一次性时间触发，把任务交给外部执行器（飞书网关）。
 *
 * - 每 30 秒检查一次，同一任务在同一分钟只触发一次（内存去重）
 * - 一次性任务触发后自动停用，避免网关重启后重复推送
 * - 单个任务失败不影响其它任务
 * - 只负责“什么时候触发”，不关心消息怎么发
 */

import { type CronSpec, cronMatches, parseCron } from "./cron.ts";
import { markJobFired, type ProactiveJob, readJobs, setJobEnabled } from "./store.ts";

export interface ProactiveSchedulerOptions {
	cwd?: string;
	/** 任务未指定 chatId 时的目标会话。返回 undefined 表示跳过该任务。 */
	defaultChatId: () => string | undefined;
	/** 真正执行任务：通常是网关把 prompt 提交给 agent 并把结果发回会话。 */
	run: (job: ProactiveJob, chatId: string) => Promise<void>;
	/** 加载任务，默认读 `.pi/proactive.json`。测试可注入。 */
	loadJobs?: () => ProactiveJob[];
	onError?: (error: unknown, job?: ProactiveJob) => void;
	intervalMs?: number;
	/** 可注入时钟，便于测试。 */
	now?: () => Date;
}

const DEFAULT_INTERVAL_MS = 30_000;
const MAX_FIRED_KEYS = 5_000;

export class ProactiveScheduler {
	private readonly cwd: string;
	private readonly options: ProactiveSchedulerOptions;
	private readonly cronCache = new Map<string, CronSpec>();
	private readonly fired = new Set<string>();
	private timer: NodeJS.Timeout | undefined;
	/** 防止 30s tick 与手动 tick 重入，导致同一分钟内的任务被并发触发。 */
	private ticking = false;

	constructor(options: ProactiveSchedulerOptions) {
		this.options = options;
		this.cwd = options.cwd ?? process.cwd();
	}

	start(): void {
		if (this.timer) return;
		void this.tick();
		this.timer = setInterval(() => void this.tick(), this.options.intervalMs ?? DEFAULT_INTERVAL_MS);
		this.timer.unref?.();
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
	}

	/** 执行一次检查。公开出来供测试直接驱动。 */
	async tick(now: Date = this.options.now?.() ?? new Date()): Promise<void> {
		if (this.ticking) return;
		this.ticking = true;
		try {
			let jobs: ProactiveJob[];
			try {
				jobs = (this.options.loadJobs ?? (() => readJobs(this.cwd)))();
			} catch (error) {
				this.report(error);
				return;
			}

			for (const job of jobs) {
				if (!job.enabled) continue;
				const chatId = job.chatId ?? this.options.defaultChatId();
				if (!chatId) continue;
				try {
					if (job.schedule.kind === "once") {
						await this.tickOnce(job, chatId, now);
					} else {
						await this.tickCron(job, chatId, now);
					}
				} catch (error) {
					this.report(error, job);
				}
			}
			this.prune();
		} finally {
			this.ticking = false;
		}
	}

	private async tickOnce(job: ProactiveJob, chatId: string, now: Date): Promise<void> {
		const schedule = job.schedule;
		if (schedule.kind !== "once") return;
		const at = Date.parse(schedule.at);
		if (!Number.isFinite(at) || at > now.getTime()) return;
		const key = `${job.id}:once`;
		if (this.fired.has(key)) return;
		this.fired.add(key);
		await this.fire(job, chatId, now);
		setJobEnabled(job.id, false, this.cwd);
	}

	private async tickCron(job: ProactiveJob, chatId: string, now: Date): Promise<void> {
		const schedule = job.schedule;
		if (schedule.kind !== "cron") return;
		const spec = this.spec(schedule.cron);
		if (!cronMatches(spec, now)) return;
		const key = `${job.id}:${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`;
		if (this.fired.has(key)) return;
		this.fired.add(key);
		await this.fire(job, chatId, now);
	}

	private async fire(job: ProactiveJob, chatId: string, now: Date): Promise<void> {
		await this.options.run(job, chatId);
		markJobFired(job.id, now.getTime(), this.cwd);
	}

	private spec(expression: string): CronSpec {
		const cached = this.cronCache.get(expression);
		if (cached) return cached;
		const parsed = parseCron(expression);
		this.cronCache.set(expression, parsed);
		return parsed;
	}

	private report(error: unknown, job?: ProactiveJob): void {
		if (this.options.onError) {
			this.options.onError(error, job);
			return;
		}
		console.error("主动任务执行失败:", error);
	}

	private prune(): void {
		if (this.fired.size <= MAX_FIRED_KEYS) return;
		// Set 按插入顺序迭代：淘汰最旧的键，保留最近分钟的去重记录。
		// 直接 clear() 会让清空后的同一分钟再次触发（重复推送）。
		const target = Math.floor(MAX_FIRED_KEYS / 2);
		for (const key of this.fired) {
			if (this.fired.size <= target) break;
			this.fired.delete(key);
		}
	}
}
