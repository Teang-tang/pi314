import { describe, expect, it } from "vitest";
import {
	formatCrashExtensionHint,
	isAnthropicSubscriptionAuthKey,
	isDeadTerminalError,
	isUnknownModel,
	quoteIfNeeded,
} from "../src/modes/interactive/interactive-helpers.ts";

describe("interactive helpers", () => {
	it("quoteIfNeeded 只给包含特殊字符的值加引号", () => {
		expect(quoteIfNeeded("/tmp/a-b_c.ts")).toBe("/tmp/a-b_c.ts");
		expect(quoteIfNeeded("/tmp/a b")).toBe("'/tmp/a b'");
		expect(quoteIfNeeded("it's")).toBe("'it'\\''s'");
		expect(quoteIfNeeded("")).toBe("''");
	});

	it("isDeadTerminalError 只认终端类错误码", () => {
		expect(isDeadTerminalError({ code: "EIO" })).toBe(true);
		expect(isDeadTerminalError({ code: "ENOTTY" })).toBe(true);
		expect(isDeadTerminalError({ code: "ENOENT" })).toBe(false);
		expect(isDeadTerminalError(new Error("boom"))).toBe(false);
		expect(isDeadTerminalError(undefined)).toBe(false);
	});

	it("isAnthropicSubscriptionAuthKey 识别订阅 key", () => {
		expect(isAnthropicSubscriptionAuthKey("sk-ant-oat01-xxx")).toBe(true);
		expect(isAnthropicSubscriptionAuthKey("sk-ant-api03-xxx")).toBe(false);
		expect(isAnthropicSubscriptionAuthKey(undefined)).toBe(false);
	});

	it("isUnknownModel 只在三个字段都为 unknown 时为真", () => {
		expect(isUnknownModel({ provider: "unknown", id: "unknown", api: "unknown" } as never)).toBe(true);
		expect(isUnknownModel({ provider: "anthropic", id: "unknown", api: "unknown" } as never)).toBe(false);
		expect(isUnknownModel(undefined)).toBe(false);
	});

	it("formatCrashExtensionHint 处理 0/1/2/多个扩展", () => {
		expect(formatCrashExtensionHint(undefined)).toBeUndefined();
		expect(formatCrashExtensionHint([])).toBeUndefined();
		expect(formatCrashExtensionHint(["a"])).toContain("loaded extension `a`");
		expect(formatCrashExtensionHint(["a", "b"])).toContain("`a` and `b`");
		expect(formatCrashExtensionHint(["a", "b", "c"])).toContain("`a`, `b`, and `c`");
	});
});
