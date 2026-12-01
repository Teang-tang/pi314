import { describe, expect, it } from "vitest";
import { errorMessage } from "../src/utils/error.ts";
import { addUsage, emptyUsage, sumUsage } from "../src/utils/usage.ts";

describe("usage 聚合", () => {
	it("emptyUsage 每次返回独立对象", () => {
		const a = emptyUsage();
		const b = emptyUsage();
		a.input = 5;
		expect(b.input).toBe(0);
		expect(a.cost.total).toBe(0);
	});

	it("addUsage 累加计数字段与成本", () => {
		const total = emptyUsage();
		addUsage(total, {
			input: 1,
			output: 2,
			cacheRead: 3,
			cacheWrite: 4,
			totalTokens: 10,
			cost: { input: 0.1, output: 0.2, cacheRead: 0.3, cacheWrite: 0.4, total: 1 },
		});
		addUsage(total, {
			input: 1,
			output: 1,
			cacheRead: 1,
			cacheWrite: 1,
			totalTokens: 4,
			cost: { input: 0.1, output: 0.1, cacheRead: 0.1, cacheWrite: 0.1, total: 0.4 },
		});
		expect(total).toMatchObject({ input: 2, output: 3, cacheRead: 4, cacheWrite: 5, totalTokens: 14 });
		expect(total.cost.total).toBeCloseTo(1.4);
	});

	it("sumUsage 对空集合返回全零", () => {
		expect(sumUsage([])).toEqual(emptyUsage());
	});
});

describe("errorMessage", () => {
	it("Error 取 message，其他值转字符串", () => {
		expect(errorMessage(new Error("boom"))).toBe("boom");
		expect(errorMessage("x")).toBe("x");
		expect(errorMessage(42)).toBe("42");
	});
});
