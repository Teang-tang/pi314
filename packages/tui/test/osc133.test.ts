import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	OSC133_PROMPT_START,
	OSC133_ZONE_END,
	OSC133_ZONE_FINAL,
	OSC133_ZONE_PREFIX,
	OSC133_ZONE_START,
} from "../src/osc133.ts";

describe("OSC133 常量", () => {
	it("A/B/C 标记使用 BEL 结尾", () => {
		assert.equal(OSC133_ZONE_START, "\x1b]133;A\x07");
		assert.equal(OSC133_ZONE_END, "\x1b]133;B\x07");
		assert.equal(OSC133_ZONE_FINAL, "\x1b]133;C\x07");
	});

	it("ZONE_PREFIX 匹配连续区域标记", () => {
		const match = `${OSC133_ZONE_START}${OSC133_ZONE_END}${OSC133_ZONE_FINAL}text`.match(OSC133_ZONE_PREFIX);
		assert.equal(match?.[0], `${OSC133_ZONE_START}${OSC133_ZONE_END}${OSC133_ZONE_FINAL}`);
		assert.equal("plain".match(OSC133_ZONE_PREFIX), null);
	});

	it("PROMPT_START 只匹配行首 A 标记", () => {
		assert.ok(`${OSC133_ZONE_START}cmd`.match(OSC133_PROMPT_START));
		assert.equal(`x${OSC133_ZONE_START}`.match(OSC133_PROMPT_START), null);
	});
});
