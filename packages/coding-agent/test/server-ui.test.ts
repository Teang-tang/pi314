import { describe, expect, it } from "vitest";
import { CHAT_UI_HTML } from "../src/server/ui.ts";

const script = /<script>([\s\S]*)<\/script>/.exec(CHAT_UI_HTML)?.[1] ?? "";

describe("内置聊天页", () => {
	it("脚本能够编译", () => {
		expect(script.length).toBeGreaterThan(0);
		expect(() => new Function(script)).not.toThrow();
	});

	it("delta 写入消息内容节点，而不是在容器上再取 .bubble", () => {
		// 回归：曾经写成 bubble.bubble.textContent，运行时抛
		// Cannot read properties of undefined (reading 'textContent')
		expect(CHAT_UI_HTML).not.toContain("bubble.bubble");
		expect(CHAT_UI_HTML).toContain("wrap.querySelector('.bubble')");
	});
});
