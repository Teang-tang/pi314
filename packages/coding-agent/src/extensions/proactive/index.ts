/**
 * 主动任务扩展：把「定时提醒/定时汇总」作为一种可插拔能力接入，而不是写进核心默认工具集。
 *
 * 三个工具以 `deferred` 暴露注册：默认不进入模型提示，模型需要时通过 tool_search
 * 检索（如“定时 提醒 schedule”）再加载。这样能力可以持续增加，而每轮上下文不随之膨胀。
 * 调度器本身由飞书网关持有（它需要发送通道），见 scheduler.ts。
 */

import type { ExtensionFactory } from "../../core/extensions/types.ts";
import { createProactiveToolDefinitions } from "./tools.ts";

export function createProactiveExtension(): ExtensionFactory {
	return (pi) => {
		for (const tool of createProactiveToolDefinitions()) {
			pi.registerTool({ ...tool, exposure: "deferred" });
		}
	};
}

export default createProactiveExtension();
