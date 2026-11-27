/**
 * plan：结构化任务计划，覆盖式更新。
 *
 * 长任务里模型最容易犯的错是“记得大方向，丢了中间状态”。这个工具把计划落到
 * `.pi/plans/<sessionId>.json`，并在系统提示与压缩摘要里重新注入，
 * 让计划在压缩、跨轮次、恢复会话后都还在。
 */

import { Type } from "typebox";
import type { ToolDefinition } from "../extensions/types.ts";
import { formatPlan, type PlanItem, readPlan, updatePlan } from "../plans/plan-store.ts";

const planSchema = Type.Object({
	items: Type.Array(
		Type.Object({
			content: Type.String({ description: "一个可验证的步骤，动宾结构，尽量小。" }),
			status: Type.Union([Type.Literal("pending"), Type.Literal("in_progress"), Type.Literal("completed")], {
				description: "pending / in_progress / completed。开始做才标 in_progress，验证通过才标 completed。",
			}),
		}),
		{ description: "完整计划列表（覆盖式）：每次都提交全部步骤，不是增量。" },
	),
});

export const planTool: ToolDefinition<typeof planSchema, PlanItem[]> = {
	name: "plan",
	label: "Plan",
	description:
		"维护多步骤任务的结构化计划。任务需要 3 步以上、或预计多轮工具调用时必须先调用它：列出完整步骤，之后每完成一步就覆盖式更新状态。计划会持久化并在压缩后重新注入，所以不要只在脑子里记。简单问题不要用。",
	parameters: planSchema,
	execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
		const sessionId = ctx?.sessionManager.getSessionId() ?? "default";
		const cwd = ctx?.cwd ?? process.cwd();
		const items = updatePlan(sessionId, params.items, cwd);
		const done = items.filter((item) => item.status === "completed").length;
		const allDone = items.length > 0 && done === items.length;
		return {
			content: [
				{
					type: "text",
					text: `${formatPlan(items)}\n\n进度：${done}/${items.length}${allDone ? "（全部完成）" : ""}`,
				},
			],
			details: items,
		};
	},
};

/** 读取当前会话计划，供系统提示/压缩注入。 */
export function currentPlanText(sessionId: string, cwd = process.cwd()): string {
	return formatPlan(readPlan(sessionId, cwd));
}
