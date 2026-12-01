import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentSession } from "../src/core/agent-session.ts";
import type { ModelRuntime } from "../src/core/model-runtime.ts";
import { isAuthorized, startServer } from "../src/server/server.ts";

const model = {
	id: "test-model",
	name: "test",
	api: "unknown",
	provider: "test",
	baseUrl: "",
	reasoning: false,
	input: [],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 1000,
	maxTokens: 100,
} satisfies Model<any>;

const USAGE = {
	input: 10,
	output: 5,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 15,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001 },
};

/** 最小假会话：只实现 server 用到的部分。 */
function fakeSession(): AgentSession {
	const listeners = new Set<(event: unknown) => void>();
	const session = {
		messages: [] as AgentMessage[],
		subscribe(listener: (event: unknown) => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		async prompt(text: string) {
			session.messages.push({ role: "user", content: [{ type: "text", text }], timestamp: 0 } as AgentMessage);
			for (const listener of listeners) {
				listener({
					type: "message_update",
					assistantMessageEvent: { type: "text_delta", delta: "你好" },
					message: {},
				});
			}
			session.messages.push({
				role: "assistant",
				content: [{ type: "text", text: "你好" }],
				api: "unknown",
				provider: "test",
				model: "test-model",
				usage: USAGE,
				stopReason: "stop",
				timestamp: 0,
			} as AgentMessage);
		},
		dispose() {},
	};
	return session as unknown as AgentSession;
}

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-server-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("HTTP 服务", () => {
	it("Bearer 校验：未配置 token 时一律拒绝", () => {
		expect(isAuthorized(undefined, undefined)).toBe(false);
		expect(isAuthorized("Bearer anything", undefined)).toBe(false);
		expect(isAuthorized(undefined, "secret")).toBe(false);
		expect(isAuthorized("Bearer secret", "secret")).toBe(true);
		expect(isAuthorized("Bearer other", "secret")).toBe(false);
	});

	it("未配置 token 时拒绝启动", async () => {
		await expect(
			startServer({ cwd: dir, modelRuntime: {} as unknown as ModelRuntime, model, port: 0 }),
		).rejects.toThrow(/PI_SERVER_TOKEN/);
	});

	it("健康检查、鉴权、会话与 SSE 流", async () => {
		const server = await startServer({
			cwd: dir,
			modelRuntime: {} as unknown as ModelRuntime,
			model,
			port: 0,
			token: "secret",
			createSession: async () => fakeSession(),
		});
		try {
			const health = await fetch(`${server.url}/health`);
			expect(health.status).toBe(200);
			expect(await health.json()).toMatchObject({ ok: true, sessions: 0 });

			const unauthorized = await fetch(`${server.url}/metrics`);
			expect(unauthorized.status).toBe(401);

			const headers = { authorization: "Bearer secret", "content-type": "application/json" };
			const created = await fetch(`${server.url}/v1/sessions`, { method: "POST", headers });
			expect(created.status).toBe(201);
			const { id } = (await created.json()) as { id: string };

			const response = await fetch(`${server.url}/v1/sessions/${id}/messages`, {
				method: "POST",
				headers,
				body: JSON.stringify({ text: "你好" }),
			});
			expect(response.headers.get("content-type")).toContain("text/event-stream");
			const stream = await response.text();
			expect(stream).toContain("event: delta");
			expect(stream).toContain("你好");
			expect(stream).toContain("event: done");
			expect(stream).toContain("15");

			const deleted = await fetch(`${server.url}/v1/sessions/${id}`, { method: "DELETE", headers });
			expect(deleted.status).toBe(200);

			const missing = await fetch(`${server.url}/v1/sessions/${id}/messages`, {
				method: "POST",
				headers,
				body: JSON.stringify({ text: "再来" }),
			});
			expect(missing.status).toBe(404);
		} finally {
			await server.close();
		}
	});
});
