import { describe, expect, it } from "vitest";
import { InMemoryTelemetryContext } from "../src/memory.ts";

describe("InMemoryTelemetryContext", () => {
	it("记录一个已结算的 span 并可按 trace 查询", async () => {
		const ctx = new InMemoryTelemetryContext();
		await ctx.startSpan({ name: "test.span", attributes: { k: "v" } }, async (span) => {
			span.addEvent("evt", { a: 1 });
			span.setAttributes({ extra: true });
		});

		const traces = await ctx.findTraces();
		expect(traces.traces.length).toBe(1);
		expect(traces.traces[0].spans[0].name).toBe("test.span");
		expect(traces.traces[0].spans[0].attributes.extra).toBe(true);
	});

	it("回调抛错时把 span 标记为 error", async () => {
		const ctx = new InMemoryTelemetryContext();
		await expect(
			ctx.startSpan({ name: "failing" }, async () => {
				throw new Error("boom");
			}),
		).rejects.toThrow("boom");

		const traces = await ctx.findTraces({ errors: true });
		expect(traces.traces.length).toBe(1);
		expect(traces.traces[0].spans[0].status.status).toBe("error");
	});

	it("记录并查询指标", async () => {
		const ctx = new InMemoryTelemetryContext();
		ctx.counter("requests").add(1);
		ctx.counter("requests").add(2, { route: "/x" });

		const metrics = await ctx.findMetrics({ name: "requests" });
		expect(metrics.length).toBe(2);
		expect(metrics.reduce((sum, m) => sum + m.sum, 0)).toBe(3);
	});
});
