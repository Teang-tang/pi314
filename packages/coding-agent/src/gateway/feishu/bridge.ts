/**
 * Bridges Feishu chats to pi agent sessions: one persisted session per chat,
 * serialized prompts, and a confirmation gate for destructive tools.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentMessage, BeforeToolCallContext, BeforeToolCallResult } from "@earendil-works/pi-agent-core";
import { contentText, type ImageContent } from "@earendil-works/pi-ai";
import { CONFIG_DIR_NAME, getAgentDir } from "../../config.ts";
import type { AgentSession } from "../../core/agent-session.ts";
import { reflectOnSession } from "../../core/memory/reflection.ts";
import type { ModelRuntime } from "../../core/model-runtime.ts";
import { DefaultResourceLoader } from "../../core/resource-loader.ts";
import { createAgentSession } from "../../core/sdk.ts";
import { getDefaultSessionDir, SessionManager } from "../../core/session-manager.ts";
import { SettingsManager } from "../../core/settings-manager.ts";
import { builtInExtensions } from "../../extensions/index.ts";
import { atomicWriteFileSync } from "../../utils/atomic-write.ts";
import type { ApprovalRegistry } from "./approval.ts";
import type { FeishuGatewayConfig, ImageMode } from "./config.ts";
import { isDangerousShellCommand } from "./danger.ts";
import { localOcr, terminateOcr } from "./ocr.ts";
import { describeImage, type VisionTask } from "./vision.ts";

/** Tools exposed to chats; destructive ones still pass through the approval gate. */
const GATEWAY_TOOLS = [
	"read",
	"bash",
	"edit",
	"write",
	"grep",
	"find",
	"ls",
	"powershell",
	"remember",
	"recall",
	"set_core_memory",
	"web_search",
	"fetch_content",
	"tool_search",
	// Allow MCP tools through the allowlist; only `direct` ones are activated below.
	"mcp__*",
];

interface SessionIndex {
	[chatId: string]: string;
}

function indexDir(cwd: string): string {
	return join(cwd, CONFIG_DIR_NAME, "gateway");
}

function indexFile(cwd: string): string {
	return join(indexDir(cwd), "feishu-sessions.json");
}

function readIndex(cwd: string): SessionIndex {
	try {
		if (!existsSync(indexFile(cwd))) return {};
		const parsed: unknown = JSON.parse(readFileSync(indexFile(cwd), "utf-8"));
		return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as SessionIndex) : {};
	} catch {
		return {};
	}
}

function writeIndex(cwd: string, index: SessionIndex): void {
	mkdirSync(indexDir(cwd), { recursive: true });
	atomicWriteFileSync(indexFile(cwd), `${JSON.stringify(index, null, 2)}\n`);
}

function summarizeAction(toolName: string, args: unknown): string {
	let rendered: string;
	try {
		rendered = JSON.stringify(args);
	} catch {
		rendered = String(args);
	}
	const clipped = rendered.length > 400 ? `${rendered.slice(0, 400)}…` : rendered;
	return `${toolName} ${clipped}`;
}

function extractAssistantText(messages: AgentMessage[]): string {
	const parts: string[] = [];
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		const text = contentText(message.content).trim();
		if (text) parts.push(text);
	}
	return parts.join("\n\n");
}

export type SendText = (chatId: string, text: string) => Promise<void>;

/** One user turn: text plus optional images, resolved inside the chat queue. */
export interface GatewayTurn {
	text: string;
	images?: ImageContent[];
}

export class FeishuAgentBridge {
	private readonly config: FeishuGatewayConfig;
	private readonly approvals: ApprovalRegistry;
	private readonly sendText: SendText;
	private readonly modelRuntime: ModelRuntime;
	private readonly sessions = new Map<string, AgentSession>();
	private readonly chains = new Map<string, Promise<void>>();
	private readonly index: SessionIndex;
	/** Tools a chat approved for the rest of this gateway process. */
	private readonly allowedTools = new Map<string, Set<string>>();
	/** Chats that approved every confirmable tool for this gateway process. */
	private readonly allowAllChats = new Set<string>();

	constructor(
		config: FeishuGatewayConfig,
		approvals: ApprovalRegistry,
		modelRuntime: ModelRuntime,
		sendText: SendText,
	) {
		this.config = config;
		this.approvals = approvals;
		this.modelRuntime = modelRuntime;
		this.sendText = sendText;
		this.index = readIndex(config.cwd);
	}

	/** Queue a user turn for its chat. Returns immediately so the Feishu callback is not delayed. */
	submit(chatId: string, turn: () => Promise<GatewayTurn>): void {
		const previous = this.chains.get(chatId) ?? Promise.resolve();
		const next = previous
			.then(() => this.run(chatId, turn))
			.catch((error: unknown) => {
				const message = error instanceof Error ? error.message : String(error);
				return this.sendText(chatId, `出错了：${message}`);
			});
		this.chains.set(chatId, next);
		void next.finally(() => {
			if (this.chains.get(chatId) === next) this.chains.delete(chatId);
		});
	}

	/**
	 * 用干净上下文执行一次任务（定时任务用）：不复用聊天历史，只返回最终文本。
	 * 审批仍走真实 chatId，避免定时任务里的危险操作绕过确认。
	 */
	async runIsolated(prompt: string, approvalChatId: string): Promise<string> {
		const session = await this.createSession(approvalChatId, { isolated: true });
		try {
			await session.prompt(prompt);
			return extractAssistantText(session.messages) || "（没有产生文本回复）";
		} finally {
			session.dispose();
		}
	}

	/** Set the pending approval for a chat. Returns false when none was pending. */
	settleApproval(chatId: string, approved: boolean): boolean {
		return this.approvals.settle(chatId, approved);
	}

	/** Stop asking about one tool in this chat for the rest of the process. */
	allowTool(chatId: string, toolName: string): void {
		const tools = this.allowedTools.get(chatId) ?? new Set<string>();
		tools.add(toolName);
		this.allowedTools.set(chatId, tools);
	}

	/** Stop asking about every confirmable tool in this chat for the rest of the process. */
	allowAll(chatId: string): void {
		this.allowAllChats.add(chatId);
	}

	async dispose(): Promise<void> {
		this.approvals.clearAll();
		for (const session of this.sessions.values()) session.dispose();
		this.sessions.clear();
		await terminateOcr();
	}

	private async run(chatId: string, turn: () => Promise<GatewayTurn>): Promise<void> {
		const session = await this.getSession(chatId);
		const { text, images } = await turn();
		const prepared = await this.prepareTurn(session, text, images);
		const before = session.messages.length;
		await session.prompt(
			prepared.text,
			prepared.images && prepared.images.length > 0 ? { images: prepared.images } : undefined,
		);
		const turnMessages = session.messages.slice(before);
		const reply = extractAssistantText(turnMessages);
		await this.sendText(chatId, reply || "（没有产生文本回复）");
		this.reflect(session, turnMessages);
	}

	/**
	 * Decide how images reach the model. `native` passes them through, `auto` does so only when
	 * the model accepts image input, and `vlm`/`ocr` always convert them to text first.
	 */
	private async prepareTurn(
		session: AgentSession,
		text: string,
		images: ImageContent[] | undefined,
	): Promise<GatewayTurn> {
		if (!images || images.length === 0) return { text };
		const mode = this.config.imageMode;
		if (mode === "native") return { text, images };
		const supportsImage = session.model?.input.includes("image") === true;
		if (mode === "auto" && supportsImage) return { text, images };

		const block = await this.describeImages(images, mode);
		return { text: `${text}\n\n${block}` };
	}

	/**
	 * Convert images to text: the free vision API first, local OCR as the fallback.
	 * `ocr` mode skips the API and goes straight to tesseract.js.
	 */
	private async describeImages(images: ImageContent[], mode: ImageMode): Promise<string> {
		if (mode !== "ocr") {
			try {
				const task: VisionTask = "vlm";
				const described: string[] = [];
				for (const image of images) described.push(await describeImage(this.config, image, task));
				return described.map((description, index) => `[图片 ${index + 1}]\n${description}`).join("\n\n");
			} catch (visionError) {
				const reason = visionError instanceof Error ? visionError.message : String(visionError);
				console.error(`视觉模型失败，改用本地 OCR：${reason}`);
			}
		}

		try {
			const transcribed: string[] = [];
			for (const image of images) {
				const buffer = Buffer.from(image.data, "base64");
				const text = await localOcr(buffer, this.config.ocrLangs, this.config.ocrCachePath);
				transcribed.push(text || "(未识别到文字)");
			}
			return transcribed.map((entry, index) => `[图片 ${index + 1} 文字]\n${entry}`).join("\n\n");
		} catch (ocrError) {
			const reason = ocrError instanceof Error ? ocrError.message : String(ocrError);
			throw new Error(`图片处理失败：视觉模型不可用，本地 OCR 也失败（${reason}）`);
		}
	}

	/** Distill this turn into memories in the background; failures are ignored. */
	private reflect(session: AgentSession, turnMessages: AgentMessage[]): void {
		const model = session.model;
		if (!model) return;
		void reflectOnSession(turnMessages, model, session.agent.streamFunction).catch(() => {});
	}

	private async getSession(chatId: string): Promise<AgentSession> {
		const existing = this.sessions.get(chatId);
		if (existing) return existing;

		const session = await this.createSession(chatId);
		this.sessions.set(chatId, session);
		if (session.sessionFile) {
			this.index[chatId] = session.sessionFile;
			writeIndex(this.config.cwd, this.index);
		}
		return session;
	}

	private async createSession(chatId: string, options: { isolated?: boolean } = {}): Promise<AgentSession> {
		// isolated：定时任务用干净上下文，不复用聊天历史，避免把整段对话带进一次推送。
		const mapped = options.isolated ? undefined : this.index[chatId];
		const sessionManager =
			mapped && existsSync(mapped)
				? SessionManager.open(mapped, undefined, this.config.cwd)
				: SessionManager.create(this.config.cwd, getDefaultSessionDir(this.config.cwd));

		// The gateway runs in the user's own project: trust it so .pi/settings.json,
		// .pi/skills, .pi/extensions and .pi/mcp.json all load.
		const settingsManager = SettingsManager.create(this.config.cwd, undefined, { projectTrusted: true });
		// createAgentSession() does not add the built-in extensions by itself; without them the
		// gateway loses MCP, tool_search and codemode.
		const resourceLoader = new DefaultResourceLoader({
			cwd: this.config.cwd,
			agentDir: getAgentDir(),
			settingsManager,
			extensionFactories: builtInExtensions,
		});
		await resourceLoader.reload();
		const { session } = await createAgentSession({
			cwd: this.config.cwd,
			modelRuntime: this.modelRuntime,
			settingsManager,
			resourceLoader,
			sessionManager,
			tools: GATEWAY_TOOLS,
		});
		// createAgentSession() does not emit session_start; without it MCP servers never
		// connect and extension handlers never run.
		await session.bindExtensions({ mode: "print" });
		await this.waitForMcpTools(session);
		// Declare `direct` MCP tools (deferred ones stay behind tool_search).
		const directMcp = session
			.getAllTools()
			.filter((tool) => tool.name.startsWith("mcp__") && tool.exposure === "direct")
			.map((tool) => tool.name);
		if (directMcp.length > 0) {
			session.setActiveToolsByName([...session.getActiveToolNames(), ...directMcp]);
		}
		this.installApprovalGate(session, chatId);
		return session;
	}

	/** Chain the confirmation gate behind the session's own tool hooks so extensions still see calls. */
	private installApprovalGate(session: AgentSession, chatId: string): void {
		const original = session.agent.beforeToolCall;
		const gate = async (
			context: BeforeToolCallContext,
			signal?: AbortSignal,
		): Promise<BeforeToolCallResult | undefined> => {
			const blocked = original ? await original(context, signal) : undefined;
			if (blocked?.block) return blocked;
			if (!this.needsApproval(chatId, context.toolCall.name, context.args)) return undefined;
			if (signal?.aborted) return { block: true, reason: "操作已取消" };

			const seconds = Math.round(this.config.approvalTimeoutMs / 1000);
			await this.sendText(
				chatId,
				`需要确认：${summarizeAction(context.toolCall.name, context.args)}\n回复「确认」本次执行，「取消」放弃；「本次运行允许」以后不再问这个工具，「本次运行允许全部」不再问任何工具（${seconds} 秒后自动取消）。`,
			);
			const approved = await this.approvals.request(chatId, context.toolCall.name);
			return approved ? undefined : { block: true, reason: "用户在飞书中取消或确认超时" };
		};
		session.agent.beforeToolCall = gate;
	}

	/** MCP servers connect asynchronously; wait briefly for `direct` tools so they can be activated. */
	private async waitForMcpTools(session: AgentSession): Promise<void> {
		if (!this.hasDirectMcpServer()) return;
		const deadline = Date.now() + 20_000;
		while (Date.now() < deadline) {
			if (session.getAllTools().some((tool) => tool.name.startsWith("mcp__") && tool.exposure === "direct")) return;
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
	}

	private hasDirectMcpServer(): boolean {
		try {
			const file = join(this.config.cwd, CONFIG_DIR_NAME, "mcp.json");
			if (!existsSync(file)) return false;
			const parsed = JSON.parse(readFileSync(file, "utf-8")) as {
				mcpServers?: Record<string, { exposure?: string }>;
			};
			return Object.values(parsed.mcpServers ?? {}).some((server) => server.exposure === "direct");
		} catch {
			return false;
		}
	}

	/**
	 * Ask only when it matters: a confirmable tool, not already allowed for this chat, and either a
	 * shell command matching a destructive pattern or a non-shell tool the user chose to gate.
	 */
	private needsApproval(chatId: string, toolName: string, args: unknown): boolean {
		if (!this.config.confirmTools.has(toolName)) return false;
		if (this.allowAllChats.has(chatId) || this.allowedTools.get(chatId)?.has(toolName)) return false;
		if (toolName === "bash" || toolName === "powershell") {
			const command = (args as Record<string, unknown> | undefined)?.command;
			return isDangerousShellCommand(command);
		}
		return true;
	}
}
