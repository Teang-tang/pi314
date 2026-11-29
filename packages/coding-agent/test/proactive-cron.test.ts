import { describe, expect, it } from "vitest";
import { cronMatches, parseCron } from "../src/extensions/proactive/cron.ts";

/**
 * cron 语义按进程本地时区计算，所以测试必须用本地时间构造 Date。
 * 用带偏移的 ISO 字符串会让测试依赖运行机器的时区（CI 是 UTC，本地是 +08:00）。
 */
function at(month: number, day: number, hour: number, minute: number): Date {
	return new Date(2026, month - 1, day, hour, minute, 0);
}

describe("cron 解析与匹配", () => {
	it("每天 8 点只在 08:00 命中", () => {
		const spec = parseCron("0 8 * * *");
		expect(cronMatches(spec, at(11, 30, 8, 0))).toBe(true);
		expect(cronMatches(spec, at(11, 30, 8, 1))).toBe(false);
		expect(cronMatches(spec, at(11, 30, 9, 0))).toBe(false);
	});

	it("工作日 21 点只在周一到周五命中", () => {
		const spec = parseCron("0 21 * * 1-5");
		expect(cronMatches(spec, at(11, 30, 21, 0))).toBe(true); // 周一
		expect(cronMatches(spec, at(12, 5, 21, 0))).toBe(false); // 周六
	});

	it("支持步长 /15", () => {
		const spec = parseCron("*/15 * * * *");
		expect(cronMatches(spec, at(11, 30, 10, 15))).toBe(true);
		expect(cronMatches(spec, at(11, 30, 10, 16))).toBe(false);
	});

	it("周 7 视为周日", () => {
		const spec = parseCron("0 9 * * 7");
		expect(cronMatches(spec, at(11, 29, 9, 0))).toBe(true); // 周日
		expect(cronMatches(spec, at(11, 30, 9, 0))).toBe(false); // 周一
	});

	it("日与周同时受限时取或", () => {
		const spec = parseCron("0 9 1 * 1");
		expect(cronMatches(spec, at(12, 1, 9, 0))).toBe(true); // 每月 1 号
		expect(cronMatches(spec, at(12, 7, 9, 0))).toBe(true); // 周一
		expect(cronMatches(spec, at(12, 2, 9, 0))).toBe(false); // 周三且非 1 号
	});

	it("非法表达式抛出带字段名的错误", () => {
		expect(() => parseCron("0 8 * *")).toThrow(/5 个字段/);
		expect(() => parseCron("0 25 * * *")).toThrow(/时/);
		expect(() => parseCron("0 8 32 * *")).toThrow(/日/);
	});
});
