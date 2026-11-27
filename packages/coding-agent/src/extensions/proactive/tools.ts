/**
 * 主动任务工具：让 agent 自己把“用户说什么时候提醒”记成定时任务。
 *
 * 这是自进化能力的一部分——用户用自然语言说明时间，模型负责把它转换成
 * cron（循环）或 ISO 时间（一次性），写进 `.pi/proactive.json`，由网关调度器执行。
 */

import { Type } from "typebox";
import type { ToolDefinition } from "../../core/extensions/types.ts";
import { parseCron } from "./cron.ts";
import { addJob, type ProactiveJob, type ProactiveSchedule, readJobs, removeJob } from "./store.ts";

function scheduleLabel(schedule: ProactiveSchedule): string {
	return schedule.kind === "cron" ? `cron ${schedule.cron}` : `一次性 ${schedule.at}`;
}

const schedulePushSchema = Type.Object({
	prompt: Type.String({
		description:
			"到时间后要执行的任务，写成给未来自己的指令。例如：汇总今天的日程并以要点列出；检查本周学习计划完成情况并给出建议。",
	}),
	cron: Type.Optional(
		Type.String({
			description:
				"循环任务的 5 字段 cron（分 时 日 月 周，本地时区）。每天 8 点 = 0 8 * * *；每周一 9 点 = 0 9 * * 1；工作日 21 点 = 0 21 * * 1-5。与 at 二选一。",
		}),
	),
	at: Type.Optional(
		Type.String({
			description: "一次性任务的 ISO 8601 时间（含时区）。例如 2026-11-30T15:00:00+08:00。与 cron 二选一。",
		}),
	),
	name: Type.Optional(Type.String({ description: "任务名，便于以后列出和取消；缺省取 prompt 前 20 字。" })),
	scene: Type.Optional(
		Type.String({ description: "场景标签，例如 日程与时间 / 学习与信息 / 自定义。缺省为 自定义。" }),
	),
	mode: Type.Optional(
		Type.Union([Type.Literal("workflow"), Type.Literal("agent")], {
			description:
				"执行方式。workflow（默认）：到点直接把 prompt 当消息发出，零 LLM 调用、成本为 0，适合固定提醒与固定文案。agent：需要读取上下文、汇总或推理时才用，在干净会话里执行，成本更高。拿不准时先用 workflow。",
		}),
	),
});

const schedulePushTool: ToolDefinition<typeof schedulePushSchema, ProactiveJob> = {
	name: "schedule_push",
	label: "Schedule push",
	description:
		"把用户说的定时提醒/定时汇总记成主动任务。用户描述时间（每天早八点、下周一、三天后）时，由你换算成 cron 或 ISO 时间后调用。规则：只有「日程与时间」「学习与信息」两个场景可以主动，其它场景先问用户；时间含糊时先追问，不要猜。执行方式优先 workflow（固定提醒不需要 agent），只有需要读取上下文或推理时才用 agent。",
	parameters: schedulePushSchema,
	execute: async (_toolCallId, params) => {
		const hasCron = typeof params.cron === "string" && params.cron.trim().length > 0;
		const hasAt = typeof params.at === "string" && params.at.trim().length > 0;
		if (hasCron === hasAt) {
			throw new Error("cron 与 at 必须且只能提供一个：循环任务用 cron，一次性任务用 at。");
		}

		let schedule: ProactiveSchedule;
		if (hasCron) {
			parseCron(params.cron!); // 提前校验，错误信息直接回给模型
			schedule = { kind: "cron", cron: params.cron!.trim() };
		} else {
			const at = params.at!.trim();
			if (!Number.isFinite(Date.parse(at)))
				throw new Error(`无法解析时间：${at}。请用 ISO 8601，例如 2026-11-30T15:00:00+08:00。`);
			schedule = { kind: "once", at };
		}

		const prompt = params.prompt.trim();
		if (prompt.length === 0) throw new Error("prompt 不能为空：请写清楚到时间要做什么。");
		const name = params.name?.trim() || prompt.slice(0, 20);
		const job = addJob({
			name,
			scene: params.scene?.trim() || "自定义",
			mode: params.mode ?? "workflow",
			schedule,
			prompt,
		});

		return {
			content: [
				{
					type: "text",
					text: `已记下定时任务：${job.name}（${scheduleLabel(schedule)}）。任务 ID：${job.id}`,
				},
			],
			details: job,
		};
	},
};

const listPushesSchema = Type.Object({});

const listPushesTool: ToolDefinition<typeof listPushesSchema, ProactiveJob[]> = {
	name: "list_pushes",
	label: "List pushes",
	description: "列出所有主动任务，确认用户之前定过什么。",
	parameters: listPushesSchema,
	execute: async () => {
		const jobs = readJobs();
		const text =
			jobs.length === 0
				? "当前没有主动任务。"
				: jobs
						.map(
							(job) =>
								`- ${job.name}（${scheduleLabel(job.schedule)}，${job.enabled ? "启用" : "已停用"}）ID：${job.id}`,
						)
						.join("\n");
		return { content: [{ type: "text", text }], details: jobs };
	},
};

const cancelPushSchema = Type.Object({
	id: Type.String({ description: "要取消的任务 ID，可先用 list_pushes 查询。" }),
});

const cancelPushTool: ToolDefinition<typeof cancelPushSchema, boolean> = {
	name: "cancel_push",
	label: "Cancel push",
	description: "按 ID 取消一个主动任务。不确定 ID 时先用 list_pushes。",
	parameters: cancelPushSchema,
	execute: async (_toolCallId, params) => {
		const removed = removeJob(params.id.trim());
		return {
			content: [{ type: "text", text: removed ? "已取消该主动任务。" : "没有找到这个任务 ID。" }],
			details: removed,
			...(removed ? {} : { isError: true }),
		};
	},
};

/** 所有主动任务工具。由扩展以 `deferred` 暴露注册，默认不进入提示，靠 tool_search 按需加载。 */
export function createProactiveToolDefinitions(): ToolDefinition<any, any>[] {
	return [
		schedulePushTool as ToolDefinition<any, any>,
		listPushesTool as ToolDefinition<any, any>,
		cancelPushTool as ToolDefinition<any, any>,
	];
}
