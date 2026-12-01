import { describe, expect, it } from "vitest";
import { SSE_DONE, sseData, sseDataLines, sseFrameData } from "../src/utils/sse.ts";

describe("SSE data 解析", () => {
	it("只取 data 行并去掉前缀与一个前导空格", () => {
		expect(sseDataLines('event: message\ndata: {"a":1}\ndata:{"b":2}')).toEqual(['{"a":1}', '{"b":2}']);
	});

	it("合并多行 data 并 trim", () => {
		expect(sseData("data: line1\ndata: line2\n")).toBe("line1\nline2");
	});

	it("兼容 CRLF 与 CR", () => {
		expect(sseFrameData("data: a\r\ndata: b\r\n")).toBe("a\nb");
		expect(sseFrameData("data: a\rdata: b\r")).toBe("a\nb");
	});

	it("空帧与 [DONE] 返回 undefined", () => {
		expect(sseFrameData("event: ping\n")).toBeUndefined();
		expect(sseFrameData(`data: ${SSE_DONE}\n`)).toBeUndefined();
		expect(sseData(`data: ${SSE_DONE}`)).toBe(SSE_DONE);
	});
});
