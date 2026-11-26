import { describe, expect, it } from "vitest";
import {
	isJsonRpcNotification,
	isJsonRpcRequest,
	isJsonRpcResponse,
	McpError,
	normalizeOwnRequestId,
	parseJsonRpcMessage,
	toError,
} from "../src/protocol/jsonrpc.ts";

describe("JSON-RPC message classification", () => {
	it("normalizeOwnRequestId maps stringified integers", () => {
		expect(normalizeOwnRequestId("1")).toBe(1);
		expect(normalizeOwnRequestId("0")).toBe(0);
		expect(normalizeOwnRequestId("01")).toBe("01"); // leading zero stays a string
		expect(normalizeOwnRequestId(2)).toBe(2);
		expect(normalizeOwnRequestId("abc")).toBe("abc");
	});

	it("classifies requests, notifications and responses", () => {
		expect(isJsonRpcRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" })).toBe(true);
		expect(isJsonRpcRequest({ jsonrpc: "2.0", method: "tools/list" })).toBe(false); // missing id
		expect(isJsonRpcNotification({ jsonrpc: "2.0", method: "notifications/initialized" })).toBe(true);
		expect(isJsonRpcResponse({ jsonrpc: "2.0", id: 1, result: {} })).toBe(true);
		expect(isJsonRpcResponse({ jsonrpc: "2.0", id: 1, error: { code: -32600, message: "bad" } })).toBe(true);
		expect(isJsonRpcResponse({ jsonrpc: "2.0", id: 1, result: {}, error: {} })).toBe(false);
	});

	it("parseJsonRpcMessage rejects malformed messages", () => {
		expect(() => parseJsonRpcMessage({})).toThrow(McpError);
		const msg = parseJsonRpcMessage({ jsonrpc: "2.0", id: 1, method: "x" });
		expect(isJsonRpcRequest(msg)).toBe(true);
	});

	it("toError wraps non-Error values", () => {
		const err = toError("boom");
		expect(err).toBeInstanceOf(Error);
		expect(err.message).toBe("boom");
		const existing = new Error("kept");
		expect(toError(existing)).toBe(existing);
	});
});
