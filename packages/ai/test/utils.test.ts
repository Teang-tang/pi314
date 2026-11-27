import { describe, expect, it } from "vitest";
import { shortHash } from "../src/utils/hash.ts";
import { contentText } from "../src/utils/text.ts";
import { uuidv7 } from "../src/utils/uuid.ts";

describe("pi-ai 工具函数", () => {
	it("uuidv7 生成符合规范的 UUID", () => {
		const id = uuidv7();
		expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(uuidv7()).not.toBe(id);
	});

	it("shortHash 对相同输入返回相同结果", () => {
		expect(shortHash("hello")).toBe(shortHash("hello"));
		expect(shortHash("hello")).not.toBe(shortHash("world"));
	});

	it("contentText 拼接文本块", () => {
		expect(
			contentText([
				{ type: "text", text: "a" },
				{ type: "text", text: "b" },
			]),
		).toBe("a\nb");
	});
});
