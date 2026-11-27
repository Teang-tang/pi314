import { describe, expect, it } from "vitest";
import { DEFAULT_TOOL_NAMES } from "../src/core/settings-manager.ts";

/**
 * 分层守卫：默认工具集是编排层的「常驻面」，只允许放核心工具、tool_search 与 delegate。
 * - tool_search：长尾能力按需加载的入口
 * - delegate：子代理编排，属于编排能力而非领域能力
 * 新增领域能力应通过扩展注册（direct 或 deferred），不要往这里加名字。
 */
describe("分层守卫", () => {
	it("默认工具集只含核心工具、tool_search 与 delegate", () => {
		expect([...DEFAULT_TOOL_NAMES].sort()).toEqual(
			["bash", "delegate", "edit", "read", "recall", "remember", "set_core_memory", "tool_search", "write"].sort(),
		);
	});

	it("领域能力工具不得出现在默认工具集", () => {
		const capabilityTools = ["schedule_push", "list_pushes", "cancel_push", "codemode"];
		for (const name of capabilityTools) {
			expect(DEFAULT_TOOL_NAMES).not.toContain(name);
		}
	});
});
