/**
 * 按名字为子代理构造工具实例。未知名字直接跳过，所以 profile 里写错工具名不会让委派失败，
 * 只会让子代理少一个工具。
 *
 * 注意：这里刻意不包含 delegate 本身，子代理深度固定为 1，避免指数级 fan-out。
 */

import type { AgentTool } from "@earendil-works/pi-agent-core";
import { createBashTool } from "./bash.ts";
import { createEditTool } from "./edit.ts";
import { createFindTool } from "./find.ts";
import { createGrepTool } from "./grep.ts";
import { createLsTool } from "./ls.ts";
import { createPowerShellTool } from "./powershell.ts";
import { createReadTool } from "./read.ts";
import { createWriteTool } from "./write.ts";

type ToolFactory = (cwd: string) => AgentTool<any>;

const FACTORIES: Record<string, ToolFactory> = {
	read: createReadTool,
	grep: createGrepTool,
	find: createFindTool,
	ls: createLsTool,
	bash: createBashTool,
	powershell: createPowerShellTool,
	edit: createEditTool,
	write: createWriteTool,
};

/** 已知工具名，用于校验 profile。 */
export const SUBAGENT_TOOL_NAMES: readonly string[] = Object.keys(FACTORIES);

export function buildSubagentTools(cwd: string, names: readonly string[]): AgentTool<any>[] {
	const tools: AgentTool<any>[] = [];
	const seen = new Set<string>();
	for (const name of names) {
		if (seen.has(name) || name === "delegate") continue;
		const factory = FACTORIES[name];
		if (!factory) continue;
		seen.add(name);
		tools.push(factory(cwd));
	}
	return tools;
}
