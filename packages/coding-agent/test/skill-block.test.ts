import { describe, expect, it } from "vitest";
import { parseSkillBlock } from "../src/core/skill-block.ts";

describe("parseSkillBlock", () => {
	it("解析技能名、位置、正文与后续用户消息", () => {
		const text = '<skill name="review" location="/skills/review.md">\nbody\n</skill>\n\nplease review';
		expect(parseSkillBlock(text)).toEqual({
			name: "review",
			location: "/skills/review.md",
			content: "body",
			userMessage: "please review",
		});
	});

	it("没有后续用户消息时 userMessage 为 undefined", () => {
		const parsed = parseSkillBlock('<skill name="a" location="/a">\nbody\n</skill>');
		expect(parsed?.userMessage).toBeUndefined();
	});

	it("非技能块返回 null", () => {
		expect(parseSkillBlock("hello")).toBeNull();
	});
});
