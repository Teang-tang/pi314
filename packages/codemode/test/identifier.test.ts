import { describe, expect, it } from "vitest";
import { toCodemodeIdentifier } from "../src/identifier.ts";

describe("toCodemodeIdentifier", () => {
	it("把非法字符转成下划线", () => {
		expect(toCodemodeIdentifier("my-tool")).toBe("my_tool");
		expect(toCodemodeIdentifier("mcp__docs__search")).toBe("mcp__docs__search");
	});

	it("空字符串返回单个下划线", () => {
		expect(toCodemodeIdentifier("")).toBe("_");
	});

	it("数字开头的名字保留但首字符需合法", () => {
		expect(toCodemodeIdentifier("2fa")).toBe("_fa");
	});
});
