import { describe, expect, it } from "vitest";
import { DEFAULT_TOOL_NAMES } from "../src/core/settings-manager.ts";

/**
 * 分层守卫：默认工具集是编排层的「常驻面」，只允许放核心工具与 tool_search。
 * 新增能力应通过扩展注册（direct 或 deferred），不要往这里加名字。
 */
describe("分层守卫", () => {
	it("默认工具集只含核心工具与 tool_search", () => {
		expect([...DEFAULT_TOOL_NAMES].sort()).toEqual(
			["bash", "edit", "read", "recall", "remember", "set_core_memory", "tool_search", "write"].sort(),
		);
	});

	it("能力专属工具不得出现在默认工具集", () => {
		const capabilityTools = ["schedule_push", "list_pushes", "cancel_push", "codemode"];
		for (const name of capabilityTools) {
			expect(DEFAULT_TOOL_NAMES).not.toContain(name);
		}
	});
});
