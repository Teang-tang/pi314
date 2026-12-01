/**
 * HTTP + SSE 服务：把 AgentSession 暴露成可被 Web / 移动端 / 其它服务消费的 API。
 *
 * 端点：
 *   GET  /                   内置聊天页（单文件，无构建）
 *   GET  /health             健康检查
 *   GET  /metrics            运行指标 + 今日用量
 *   POST /v1/sessions        创建会话
 *   GET  /v1/sessions        列出会话
 *   POST /v1/sessions/:id/messages  发送消息，SSE 流式返回
 *   DELETE /v1/sessions/:id  销毁会话
 *
 * 安全：默认只监听 127.0.0.1；必须配置 bearer token（`PI_SERVER_TOKEN`），
 * 未配置时拒绝启动。请求体有大小上限；会话数量与空闲时间有上限。
 */

import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Model } from "@earendil-works/pi-ai";
import { getAgentDir } from "../config.ts";
import type { AgentSession } from "../core/agent-session.ts";
import { checkBudget } from "../core/cost/usage-ledger.ts";
import type { ModelRuntime } from "../core/model-runtime.ts";
import { DefaultResourceLoader } from "../core/resource-loader.ts";
import { createAgentSession } from "../core/sdk.ts";
import { getDefaultSessionDir, SessionManager } from "../core/session-manager.ts";
import { SettingsManager } from "../core/settings-manager.ts";
import { builtInExtensions } from "../extensions/index.ts";
import { CHAT_UI_HTML } from "./ui.ts";

const MAX_BODY_BYTES = 256 * 1024;
const MAX_SESSIONS = 8;
const IDLE_TTL_MS = 30 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;

export interface ServerOptions {
	cwd: string;
	modelRuntime: ModelRuntime;
	model: Model<any>;
	host?: string;
	port?: number;
	/** Bearer token；为空时拒绝启动。 */
	token?: string;
	/** 测试注入点：用假会话替代真实 AgentSession。 */
	createSession?: (id: string) => Promise<AgentSession>;
}

export interface RunningServer {
	url: string;
	close(): Promise<void>;
}

interface SessionEntry {
	session: AgentSession;
	queue: Promise<void>;
	/** 最近一次被访问的时间，用于空闲回收。 */
	lastUsedAt: number;
	/** 正在执行的 prompt 数量；>0 时不会被空闲回收。 */
	active: number;
}

/** Bearer token 校验；未配置 token 时一律拒绝。 */
export function isAuthorized(header: string | undefined, token: string | undefined): boolean {
	if (!token) return false;
	if (!header) return false;
	const match = /^Bearer\s+(.+)$/i.exec(header.trim());
	return match?.[1] === token;
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
	const payload = `${JSON.stringify(body)}\n`;
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": Buffer.byteLength(payload),
	});
	res.end(payload);
}

function writeSse(res: ServerResponse, event: string, data: unknown): void {
	res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += buffer.length;
		if (size > MAX_BODY_BYTES) throw new Error("请求体过大");
		chunks.push(buffer);
	}
	if (chunks.length === 0) return {};
	const text = Buffer.concat(chunks).toString("utf-8");
	try {
		return JSON.parse(text);
	} catch {
		throw new Error("请求体不是合法 JSON");
	}
}

async function defaultCreateSession(options: ServerOptions, id: string): Promise<AgentSession> {
	const cwd = options.cwd;
	const settingsManager = SettingsManager.create(cwd, getAgentDir(), { projectTrusted: true });
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir: getAgentDir(),
		settingsManager,
		// 内置扩展（MCP / tool_search / codemode）默认不会自动加载，必须显式传入。
		extensionFactories: builtInExtensions,
	});
	await resourceLoader.reload();
	const sessionManager = SessionManager.create(cwd, getDefaultSessionDir(cwd));
	const { session } = await createAgentSession({
		cwd,
		modelRuntime: options.modelRuntime,
		settingsManager,
		resourceLoader,
		sessionManager,
		model: options.model,
		appendSystemPrompt: `你正在通过 HTTP API 与用户对话（会话 ${id}）。回复保持简洁，必要时用 Markdown。`,
	});
	return session;
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
	const host = options.host ?? "127.0.0.1";
	const port = options.port ?? 8787;
	if (!options.token) {
		throw new Error("必须配置 PI_SERVER_TOKEN，否则请求无法鉴权。");
	}
	const token = options.token;

	const startedAt = Date.now();
	const sessions = new Map<string, SessionEntry>();
	const counters = { requests: 0, errors: 0, messages: 0 };
	const factory = options.createSession ?? ((id) => defaultCreateSession(options, id));

	const disposeAll = (): void => {
		for (const entry of sessions.values()) entry.session.dispose();
		sessions.clear();
	};

	/** 回收超过空闲 TTL 且当前没有运行中任务的会话。 */
	const sweepIdle = (): void => {
		const now = Date.now();
		for (const [id, entry] of sessions) {
			if (entry.active > 0) continue;
			if (now - entry.lastUsedAt <= IDLE_TTL_MS) continue;
			entry.session.dispose();
			sessions.delete(id);
		}
	};
	const sweeper = setInterval(sweepIdle, SWEEP_INTERVAL_MS);
	sweeper.unref?.();

	const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
		counters.requests++;
		const requestId = randomUUID();
		res.setHeader("X-Request-Id", requestId);
		const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

		if (req.method === "OPTIONS") {
			res.writeHead(204, {
				"Access-Control-Allow-Headers": "authorization, content-type",
				"Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
			});
			res.end();
			return;
		}

		if (url.pathname === "/" && req.method === "GET") {
			// 不缓存页面，避免修好 UI 后浏览器还拿旧脚本。
			res.writeHead(200, {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
			});
			res.end(CHAT_UI_HTML);
			return;
		}
		if (url.pathname === "/health" && req.method === "GET") {
			writeJson(res, 200, { ok: true, uptimeMs: Date.now() - startedAt, sessions: sessions.size });
			return;
		}

		if (!isAuthorized(req.headers.authorization, token)) {
			writeJson(res, 401, { error: "未授权：需要 Bearer token" });
			return;
		}

		if (url.pathname === "/metrics" && req.method === "GET") {
			const budget = checkBudget(options.cwd);
			writeJson(res, 200, {
				uptimeMs: Date.now() - startedAt,
				requests: counters.requests,
				errors: counters.errors,
				messages: counters.messages,
				sessions: sessions.size,
				today: { tokens: budget.used.totalTokens, cost: budget.used.cost },
			});
			return;
		}

		if (url.pathname === "/v1/sessions" && req.method === "POST") {
			sweepIdle();
			if (sessions.size >= MAX_SESSIONS) {
				writeJson(res, 429, { error: `会话数已达上限（${MAX_SESSIONS}），请先删除空闲会话` });
				return;
			}
			const id = randomUUID();
			const session = await factory(id);
			sessions.set(id, { session, queue: Promise.resolve(), lastUsedAt: Date.now(), active: 0 });
			writeJson(res, 201, { id, model: `${options.model.provider}/${options.model.id}` });
			return;
		}

		if (url.pathname === "/v1/sessions" && req.method === "GET") {
			writeJson(res, 200, { sessions: [...sessions.keys()] });
			return;
		}

		const messageMatch = /^\/v1\/sessions\/([^/]+)\/messages$/.exec(url.pathname);
		if (messageMatch && req.method === "POST") {
			const id = decodeURIComponent(messageMatch[1]);
			const entry = sessions.get(id);
			if (!entry) {
				writeJson(res, 404, { error: "会话不存在" });
				return;
			}
			const body = await readJson(req);
			const text = typeof body === "object" && body !== null && "text" in body ? body.text : undefined;
			if (typeof text !== "string" || text.trim().length === 0) {
				writeJson(res, 400, { error: "缺少 text" });
				return;
			}
			entry.lastUsedAt = Date.now();

			res.writeHead(200, {
				"Content-Type": "text/event-stream; charset=utf-8",
				"Cache-Control": "no-cache, no-transform",
				Connection: "keep-alive",
				"X-Request-Id": requestId,
			});
			counters.messages++;

			let finished = false;
			let started = false;
			// 客户端断开 SSE 时取消本轮生成，避免任务在后台空转。
			const abortOnClose = () => {
				if (!finished && started) void entry.session.abort();
			};
			res.on("close", abortOnClose);

			const before = entry.session.messages.length;
			const unsubscribe = entry.session.subscribe((event) => {
				if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
					writeSse(res, "delta", { text: event.assistantMessageEvent.delta });
				} else if (event.type === "tool_execution_start") {
					writeSse(res, "tool", { phase: "start", name: event.toolName });
				} else if (event.type === "tool_execution_end") {
					writeSse(res, "tool", { phase: "end", name: event.toolName, isError: event.isError });
				}
			});

			// 同一会话的请求串行执行，避免并发 prompt 破坏 transcript。
			const run = entry.queue.then(() => {
				started = true;
				entry.active++;
				return entry.session.prompt(text, { expandPromptTemplates: false });
			});
			entry.queue = run.then(
				() => undefined,
				() => undefined,
			);
			try {
				await run;
				const added = entry.session.messages.slice(before);
				const usage = added.reduce(
					(acc, message) =>
						message.role === "assistant"
							? {
									tokens: acc.tokens + message.usage.totalTokens,
									cost: acc.cost + message.usage.cost.total,
								}
							: acc,
					{ tokens: 0, cost: 0 },
				);
				writeSse(res, "done", usage);
			} catch (error) {
				counters.errors++;
				writeSse(res, "error", { message: error instanceof Error ? error.message : String(error) });
			} finally {
				finished = true;
				res.off("close", abortOnClose);
				if (started) entry.active--;
				entry.lastUsedAt = Date.now();
				unsubscribe();
				res.end();
			}
			return;
		}

		const sessionMatch = /^\/v1\/sessions\/([^/]+)$/.exec(url.pathname);
		if (sessionMatch && req.method === "DELETE") {
			const id = decodeURIComponent(sessionMatch[1]);
			const entry = sessions.get(id);
			if (!entry) {
				writeJson(res, 404, { error: "会话不存在" });
				return;
			}
			entry.session.dispose();
			sessions.delete(id);
			writeJson(res, 200, { deleted: id });
			return;
		}

		writeJson(res, 404, { error: "未找到路由" });
	};

	const server: Server = createServer((req, res) => {
		handle(req, res).catch((error: unknown) => {
			counters.errors++;
			if (!res.headersSent) {
				writeJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
			} else {
				res.end();
			}
		});
	});

	await new Promise<void>((resolvePromise, reject) => {
		server.once("error", reject);
		server.listen(port, host, () => resolvePromise());
	});
	const address = server.address();
	const actualPort = typeof address === "object" && address !== null ? address.port : port;

	return {
		url: `http://${host}:${actualPort}`,
		async close(): Promise<void> {
			clearInterval(sweeper);
			disposeAll();
			server.closeAllConnections();
			await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
		},
	};
}
