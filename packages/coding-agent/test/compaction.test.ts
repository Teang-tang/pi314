import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { describe, expect, it } from "vitest";
import { estimateTokens, shouldCompact } from "../src/core/compaction/compaction.ts";

const settings = { enabled: true, reserveTokens: 1000, keepRecentTokens: 2000 };

function userMessage(text: string): AgentMessage {
	return { role: "user", content: [{ type: "text", text }], timestamp: 0 } as AgentMessage;
}

describe("compaction 上下文压缩", () => {
	it("shouldCompact 在超过预算阈值时触发", () => {
		expect(shouldCompact(8999, 10_000, settings)).toBe(false);
		expect(shouldCompact(9001, 10_000, settings)).toBe(true);
		expect(shouldCompact(9999, 10_000, { ...settings, enabled: false })).toBe(false);
	});

	it("estimateTokens 用 chars/4 启发式估算文本", () => {
		expect(estimateTokens(userMessage("abcd"))).toBe(1);
		expect(estimateTokens(userMessage("a".repeat(40)))).toBe(10);
	});

	it("estimateTokens 对空文本返回 0", () => {
		expect(estimateTokens(userMessage(""))).toBe(0);
	});
});
