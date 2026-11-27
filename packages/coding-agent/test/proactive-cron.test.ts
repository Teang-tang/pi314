import { describe, expect, it } from "vitest";
import { cronMatches, parseCron } from "../src/extensions/proactive/cron.ts";

function at(iso: string): Date {
	return new Date(iso);
}

describe("cron 解析与匹配", () => {
	it("每天 8 点只在 08:00 命中", () => {
		const spec = parseCron("0 8 * * *");
		expect(cronMatches(spec, at("2026-11-30T08:00:00+08:00"))).toBe(true);
		expect(cronMatches(spec, at("2026-11-30T08:01:00+08:00"))).toBe(false);
		expect(cronMatches(spec, at("2026-11-30T09:00:00+08:00"))).toBe(false);
	});

	it("工作日 21 点只在周一到周五命中", () => {
		const spec = parseCron("0 21 * * 1-5");
		expect(cronMatches(spec, at("2026-11-30T21:00:00+08:00"))).toBe(true); // 周一
		expect(cronMatches(spec, at("2026-12-05T21:00:00+08:00"))).toBe(false); // 周六
	});

	it("支持步长 /15", () => {
		const spec = parseCron("*/15 * * * *");
		expect(cronMatches(spec, at("2026-11-30T10:15:00+08:00"))).toBe(true);
		expect(cronMatches(spec, at("2026-11-30T10:16:00+08:00"))).toBe(false);
	});

	it("周 7 视为周日", () => {
		const spec = parseCron("0 9 * * 7");
		expect(cronMatches(spec, at("2026-11-29T09:00:00+08:00"))).toBe(true); // 周日
		expect(cronMatches(spec, at("2026-11-30T09:00:00+08:00"))).toBe(false); // 周一
	});

	it("日与周同时受限时取或", () => {
		const spec = parseCron("0 9 1 * 1");
		expect(cronMatches(spec, at("2026-12-01T09:00:00+08:00"))).toBe(true); // 每月 1 号
		expect(cronMatches(spec, at("2026-12-07T09:00:00+08:00"))).toBe(true); // 周一
		expect(cronMatches(spec, at("2026-12-02T09:00:00+08:00"))).toBe(false); // 周三且非 1 号
	});

	it("非法表达式抛出带字段名的错误", () => {
		expect(() => parseCron("0 8 * *")).toThrow(/5 个字段/);
		expect(() => parseCron("0 25 * * *")).toThrow(/时/);
		expect(() => parseCron("0 8 32 * *")).toThrow(/日/);
	});
});
