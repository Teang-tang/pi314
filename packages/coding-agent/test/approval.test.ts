import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalRegistry } from "../src/gateway/feishu/approval.ts";

describe("ApprovalRegistry", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("resolves true when settled approved", async () => {
		const registry = new ApprovalRegistry(1000);
		const promise = registry.request("chat1", "bash");
		expect(registry.has("chat1")).toBe(true);
		expect(registry.pendingTool("chat1")).toBe("bash");
		expect(registry.settle("chat1", true)).toBe(true);
		await expect(promise).resolves.toBe(true);
		expect(registry.has("chat1")).toBe(false);
	});

	it("resolves false when settled denied", async () => {
		const registry = new ApprovalRegistry(1000);
		const promise = registry.request("chat1", "bash");
		registry.settle("chat1", false);
		await expect(promise).resolves.toBe(false);
	});

	it("resolves false on timeout", async () => {
		const registry = new ApprovalRegistry(1000);
		const promise = registry.request("chat1", "bash");
		vi.advanceTimersByTime(1000);
		await expect(promise).resolves.toBe(false);
		expect(registry.has("chat1")).toBe(false);
	});

	it("a new request denies the previous one", async () => {
		const registry = new ApprovalRegistry(1000);
		const first = registry.request("chat1", "bash");
		const second = registry.request("chat1", "write");
		await expect(first).resolves.toBe(false);
		expect(registry.pendingTool("chat1")).toBe("write");
		registry.settle("chat1", true);
		await expect(second).resolves.toBe(true);
	});

	it("settle returns false when nothing is pending", () => {
		const registry = new ApprovalRegistry(1000);
		expect(registry.settle("chat1", true)).toBe(false);
	});

	it("clearAll denies everything pending", async () => {
		const registry = new ApprovalRegistry(1000);
		const a = registry.request("a", "bash");
		const b = registry.request("b", "bash");
		registry.clearAll();
		await expect(a).resolves.toBe(false);
		await expect(b).resolves.toBe(false);
		expect(registry.has("a")).toBe(false);
		expect(registry.has("b")).toBe(false);
	});
});
