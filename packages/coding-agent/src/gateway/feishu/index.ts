/**
 * Feishu gateway: long-connection event subscription that forwards chat messages
 * to a pi agent session and sends the reply back. The callback returns at once;
 * agent work runs in the background queue so Feishu's 3-second ack window is met.
 */

import { createReadStream, readFileSync } from "node:fs";
import { join } from "node:path";
import { contentText, type ImageContent, normalizeContext } from "@earendil-works/pi-ai";
import * as Lark from "@larksuiteoapi/node-sdk";
import { CONFIG_DIR_NAME } from "../../config.ts";
import { checkBudget, formatBudgetStatus } from "../../core/cost/usage-ledger.ts";
import { ModelRuntime } from "../../core/model-runtime.ts";
import { ProactiveScheduler } from "../../extensions/proactive/scheduler.ts";
import { type ProactiveJob, readJobs } from "../../extensions/proactive/store.ts";
import { detectSupportedImageMimeType } from "../../utils/mime.ts";
import { ApprovalRegistry } from "./approval.ts";
import { parseApprovalReply } from "./approval-reply.ts";
import {
	buildSpeechText,
	convertToMp3,
	extractAudioFileKey,
	hasFfmpeg,
	shouldReplyWithVoice,
	speechEndpoints,
	synthesizeSpeech,
	transcribeAudio,
} from "./audio.ts";
import { FeishuAgentBridge, type SendReply } from "./bridge.ts";
import type { FeishuGatewayConfig } from "./config.ts";
import { acquireGatewayLock } from "./lock.ts";
import { extractImageKey, extractTextContent, normalizeForCompare, splitChatText } from "./messages.ts";
import { SeenMessageIds } from "./seen.ts";
import type { SendFileHandler } from "./send-file-tool.ts";

/** The event body the SDK hands the handler for `im.message.receive_v1`. */
type FeishuMessageEvent = Parameters<NonNullable<Lark.EventHandles["im.message.receive_v1"]>>[0];

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** 停止指令；「取消」在有待确认操作时表示拒绝，没有时表示停止，所以单独判断。 */
const STOP_COMMANDS = new Set(["/stop", "停止", "停下", "中止"]);

/** Download an image message and turn it into an `ImageContent` for the model. */
async function downloadImage(client: Lark.Client, messageId: string, fileKey: string): Promise<ImageContent> {
	const resource = await client.im.messageResource.get({
		params: { type: "image" },
		path: { message_id: messageId, file_key: fileKey },
	});
	const buffer = await new Promise<Buffer>((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		const stream = resource.getReadableStream();
		stream.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_IMAGE_BYTES) {
				stream.destroy(new Error("图片超过 20MB，未处理"));
				return;
			}
			chunks.push(chunk);
		});
		stream.on("end", () => resolve(Buffer.concat(chunks)));
		stream.on("error", reject);
	});
	const mimeType = detectSupportedImageMimeType(buffer);
	if (!mimeType) throw new Error("不支持的图片格式（支持 jpeg/png/gif/webp/bmp）");
	return { type: "image", data: buffer.toString("base64"), mimeType };
}

const MAX_AUDIO_BYTES = 50 * 1024 * 1024;

/** 下载语音/文件消息的资源（飞书对非图片资源统一用 type=file）。 */
async function downloadFileResource(client: Lark.Client, messageId: string, fileKey: string): Promise<Buffer> {
	const resource = await client.im.messageResource.get({
		params: { type: "file" },
		path: { message_id: messageId, file_key: fileKey },
	});
	return new Promise<Buffer>((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		const stream = resource.getReadableStream();
		stream.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_AUDIO_BYTES) {
				stream.destroy(new Error("语音超过 50MB，未处理"));
				return;
			}
			chunks.push(chunk);
		});
		stream.on("end", () => resolve(Buffer.concat(chunks)));
		stream.on("error", reject);
	});
}

/** 上传 opus 并发送语音消息。 */
async function sendVoice(client: Lark.Client, chatId: string, audio: Buffer): Promise<void> {
	const uploaded = await client.im.file.create({
		data: { file_type: "opus", file_name: `reply-${Date.now()}.opus`, file: audio },
	});
	const fileKey = uploaded?.file_key;
	if (!fileKey) throw new Error("语音上传失败：未返回 file_key");
	const response = await client.im.message.create({
		params: { receive_id_type: "chat_id" },
		data: { receive_id: chatId, msg_type: "audio", content: JSON.stringify({ file_key: fileKey }) },
	});
	if (response.code !== 0) throw new Error(`发送语音失败 code=${response.code} msg=${response.msg}`);
}

export interface RunningFeishuGateway {
	stop(): Promise<void>;
}

/** 把定时任务包装成一次普通的用户轮次：模型看到的是“现在该做这件事”。 */
function buildProactivePrompt(job: ProactiveJob): string {
	return [
		`[定时任务] 场景：${job.scene}。现在是 ${new Date().toLocaleString("zh-CN")}。`,
		job.prompt,
		"请直接给出结果，不要提到这是定时任务，也不要复述这条说明。",
	].join("\n\n");
}

/** Start the gateway. Resolves once the long connection is starting. */
export async function startFeishuGateway(config: FeishuGatewayConfig): Promise<RunningFeishuGateway> {
	process.chdir(config.cwd);

	const gatewayDir = join(config.cwd, CONFIG_DIR_NAME, "gateway");
	const lock = acquireGatewayLock(join(gatewayDir, "feishu.lock"));
	if (!lock) {
		throw new Error("已有飞书网关实例在运行（.pi/gateway/feishu.lock）。先停止另一个实例。");
	}
	const seen = new SeenMessageIds(join(gatewayDir, "feishu-seen.json"));

	const client = new Lark.Client({
		appId: config.appId,
		appSecret: config.appSecret,
		appType: Lark.AppType.SelfBuild,
		domain: Lark.Domain.Feishu,
	});

	// Recent outgoing texts per chat, used to drop self-echo: if the app's own
	// messages come back through the event subscription, the agent would answer itself.
	const recentOut = new Map<string, Array<{ text: string; at: number }>>();
	const SELF_ECHO_WINDOW_MS = 20_000;

	const sendText = async (chatId: string, text: string): Promise<void> => {
		const parts = splitChatText(text);
		console.log(`[${new Date().toISOString()}] out chat=${chatId} chars=${text.length} chunks=${parts.length}`);
		const history = recentOut.get(chatId) ?? [];
		history.push({ text: normalizeForCompare(text), at: Date.now() });
		while (history.length > 5) history.shift();
		recentOut.set(chatId, history);
		for (const part of parts) {
			const response = await client.im.message.create({
				params: { receive_id_type: "chat_id" },
				data: { receive_id: chatId, msg_type: "text", content: JSON.stringify({ text: part }) },
			});
			if (response.code !== 0) {
				console.error(`发送飞书消息失败 chat=${chatId} code=${response.code} msg=${response.msg}`);
			}
		}
	};

	const isSelfEcho = (chatId: string, text: string): boolean => {
		const normalized = normalizeForCompare(text);
		if (!normalized) return false;
		const now = Date.now();
		return (recentOut.get(chatId) ?? []).some(
			(entry) => now - entry.at <= SELF_ECHO_WINDOW_MS && entry.text === normalized,
		);
	};

	const modelRuntime = await ModelRuntime.create({});
	const approvals = new ApprovalRegistry(config.approvalTimeoutMs);
	const sendFile: SendFileHandler = async (chatId, attachment) => {
		const stream = createReadStream(attachment.path);
		let fileKey: string | undefined;
		if (attachment.kind === "image") {
			const uploaded = await client.im.image.create({ data: { image_type: "message", image: stream } });
			fileKey = uploaded?.image_key ?? undefined;
		} else {
			const uploaded = await client.im.file.create({
				data: { file_type: attachment.fileType, file_name: attachment.name, file: stream },
			});
			fileKey = uploaded?.file_key ?? undefined;
		}
		if (!fileKey) throw new Error("飞书上传失败：未返回 file_key");
		const content = attachment.kind === "image" ? { image_key: fileKey } : { file_key: fileKey };
		const response = await client.im.message.create({
			params: { receive_id_type: "chat_id" },
			data: { receive_id: chatId, msg_type: attachment.kind, content: JSON.stringify(content) },
		});
		if (response.code !== 0) throw new Error(`发送文件失败 code=${response.code} msg=${response.msg}`);
		console.log(`[${new Date().toISOString()}] file chat=${chatId} name=${attachment.name} size=${attachment.size}`);
	};

	const summarizeForSpeech = async (text: string, chatId: string): Promise<string | undefined> => {
		const model = bridge.modelFor(chatId) ?? modelRuntime.getModels()[0];
		if (!model) return undefined;
		try {
			const stream = await modelRuntime.streamSimple(
				model,
				normalizeContext({
					systemPrompt: `把下面的回复改写成不超过 ${config.ttsSummaryChars} 字的中文口语摘要。只输出摘要本身，不要解释，不要用 Markdown。`,
					messages: [{ role: "user", content: [{ type: "text", text }], timestamp: Date.now() }],
				}),
				{ signal: AbortSignal.timeout(15_000) },
			);
			const result = await stream.result();
			const summary = contentText(result.content).trim();
			return summary || undefined;
		} catch (error) {
			console.error("语音摘要失败:", error);
			return undefined;
		}
	};

	let bridge!: FeishuAgentBridge;
	const sendReply: SendReply = async (chatId, text, inputWasVoice) => {
		if (!shouldReplyWithVoice(config.voiceReply, inputWasVoice)) {
			await sendText(chatId, text);
			return;
		}
		try {
			const speech = await buildSpeechText(text, {
				threshold: config.ttsSummaryThreshold,
				maxChars: config.ttsSummaryChars,
				summarize: (longText) => summarizeForSpeech(longText, chatId),
			});
			if (!speech.text) {
				await sendText(chatId, text);
				return;
			}
			const audio = await synthesizeSpeech(speechEndpoints(config), speech.text, fetch, AbortSignal.timeout(60_000));
			await sendVoice(client, chatId, audio);
			// 摘要不是全文时补发文字；短回复只发语音。
			if (speech.summarized) await sendText(chatId, text);
		} catch (error) {
			console.error("语音回复失败，降级为文字:", error);
			await sendText(chatId, text);
		}
	};

	bridge = new FeishuAgentBridge(config, approvals, modelRuntime, sendText, sendFile, sendReply);

	// 主动任务：agent 通过 schedule_push 写进 .pi/proactive.json，这里按 cron/一次性时间触发。
	const latestChatId = (): string | undefined => {
		const fromEnv = process.env.FEISHU_PROACTIVE_CHAT_ID?.trim();
		if (fromEnv) return fromEnv;
		try {
			const file = join(config.cwd, CONFIG_DIR_NAME, "gateway", "feishu-sessions.json");
			const parsed = JSON.parse(readFileSync(file, "utf-8")) as Record<string, string>;
			const keys = Object.keys(parsed);
			return keys.length > 0 ? keys[keys.length - 1] : undefined;
		} catch {
			return undefined;
		}
	};

	const scheduler = new ProactiveScheduler({
		cwd: config.cwd,
		defaultChatId: latestChatId,
		loadJobs: () => readJobs(config.cwd),
		run: async (job: ProactiveJob, chatId: string): Promise<void> => {
			// workflow：确定性动作，直接发消息，零 LLM 调用。
			if (job.mode === "workflow") {
				await sendText(chatId, job.prompt);
				return;
			}
			// agent：只有需要推理/读上下文时才进 agent loop，且用干净上下文，只回传结果。
			const reply = await bridge.runIsolated(buildProactivePrompt(job), chatId);
			await sendText(chatId, reply);
		},
		onError: (error, job) => {
			console.error(`主动任务${job ? `「${job.name}」` : ""}执行失败:`, error);
		},
	});
	scheduler.start();

	const handleEvent = async (event: FeishuMessageEvent): Promise<void> => {
		const message = event.message;
		if (!message?.chat_id || !message.message_id) return;

		const text = extractTextContent(message.content ?? "", message.mentions ?? []);
		const senderType = event.sender?.sender_type;
		console.log(
			`[${new Date().toISOString()}] in msg=${message.message_id} chat=${message.chat_id} type=${message.message_type} senderType=${senderType ?? "?"} sender=${event.sender?.sender_id?.open_id ?? "?"} text=${JSON.stringify(text.slice(0, 80))}`,
		);

		if (!seen.claim(message.message_id)) {
			console.log(`[${new Date().toISOString()}] skip duplicate msg=${message.message_id}`);
			return;
		}

		// Only real users drive the agent; app messages and echoes of our own replies are ignored.
		if (senderType !== "user") return;
		if (isSelfEcho(message.chat_id, text)) {
			console.log(`[${new Date().toISOString()}] skip self-echo msg=${message.message_id}`);
			return;
		}
		const openId = event.sender?.sender_id?.open_id;
		if (!openId || !config.allowedOpenIds.has(openId)) {
			void sendText(
				message.chat_id,
				`未授权：你的 open_id 是 ${openId ?? "(未知)"}。把它加入 .env 的 FEISHU_ALLOWED_OPEN_IDS 后重启网关。`,
			).catch(() => {});
			return;
		}

		const command = text.trim().toLowerCase();
		if (STOP_COMMANDS.has(command) || (command === "取消" && !approvals.has(message.chat_id))) {
			bridge.settleApproval(message.chat_id, false);
			const stopped = bridge.abort(message.chat_id);
			void sendText(message.chat_id, stopped ? "已请求停止当前任务。" : "当前没有正在执行的任务。").catch(() => {});
			return;
		}
		if (command === "/cost" || command === "用量") {
			void sendText(message.chat_id, formatBudgetStatus(checkBudget(config.cwd))).catch(() => {});
			return;
		}

		if (approvals.has(message.chat_id)) {
			const reply = parseApprovalReply(text);
			if (reply.kind === "allow-all") {
				bridge.allowAll(message.chat_id);
				bridge.settleApproval(message.chat_id, true);
				void sendText(message.chat_id, "本次运行不再确认任何工具。").catch(() => {});
				return;
			}
			if (reply.kind === "allow-one") {
				const tool = approvals.pendingTool(message.chat_id);
				if (tool) bridge.allowTool(message.chat_id, tool);
				bridge.settleApproval(message.chat_id, true);
				void sendText(message.chat_id, `本次运行不再确认 ${tool ?? "该工具"}。`).catch(() => {});
				return;
			}
			if (reply.kind === "confirm") {
				bridge.settleApproval(message.chat_id, true);
				void sendText(message.chat_id, "已确认，继续执行。").catch(() => {});
				return;
			}
			if (reply.kind === "deny") {
				bridge.settleApproval(message.chat_id, false);
				void sendText(message.chat_id, "已取消。").catch(() => {});
				return;
			}
		}

		if (message.message_type === "audio") {
			const fileKey = extractAudioFileKey(message.content ?? "");
			if (!fileKey) {
				void sendText(message.chat_id, "语音消息缺少 file_key，无法下载。").catch(() => {});
				return;
			}
			try {
				const audio = await downloadFileResource(client, message.message_id, fileKey);
				let transcript: string;
				try {
					transcript = await transcribeAudio(speechEndpoints(config), audio, "voice.opus");
				} catch (first) {
					if (!(await hasFfmpeg(config.ffmpegPath ?? "ffmpeg"))) throw first;
					console.log(`[${new Date().toISOString()}] 语音直传失败，改用 ffmpeg 转码重试`);
					const mp3 = await convertToMp3(audio, config.ffmpegPath ?? "ffmpeg");
					transcript = await transcribeAudio(speechEndpoints(config), mp3, "voice.mp3");
				}
				if (!transcript.trim()) {
					void sendText(message.chat_id, "语音里没有识别到内容，请再说一遍或发文字。").catch(() => {});
					return;
				}
				console.log(
					`[${new Date().toISOString()}] voice chat=${message.chat_id} bytes=${audio.length} chars=${transcript.length}`,
				);
				bridge.submit(message.chat_id, async () => ({ text: transcript, voice: true }));
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				void sendText(
					message.chat_id,
					`语音转写失败：${reason}\n可以直接发文字；本机安装 ffmpeg 后会自动转码重试。`,
				).catch(() => {});
			}
			return;
		}

		if (message.message_type === "image") {
			const imageKey = extractImageKey(message.content ?? "");
			if (!imageKey) {
				void sendText(message.chat_id, "图片消息缺少 image_key，无法下载。").catch(() => {});
				return;
			}
			bridge.submit(message.chat_id, async () => ({
				text: "请看这张图片。",
				images: [await downloadImage(client, message.message_id, imageKey)],
			}));
			return;
		}

		if (message.message_type !== "text") {
			void sendText(message.chat_id, "目前只支持文本或图片消息。").catch(() => {});
			return;
		}
		if (!text) return;
		bridge.submit(message.chat_id, async () => ({ text }));
	};

	const dispatcher = new Lark.EventDispatcher({}).register({
		"im.message.receive_v1": async (data) => {
			handleEvent(data).catch((error: unknown) => {
				console.error("处理飞书消息失败:", error);
			});
		},
	});

	const wsClient = new Lark.WSClient({
		appId: config.appId,
		appSecret: config.appSecret,
		loggerLevel: Lark.LoggerLevel.info,
		onError: (error) => console.error("飞书长连接错误:", error),
	});
	wsClient.start({ eventDispatcher: dispatcher }).catch((error: unknown) => {
		console.error("飞书长连接启动失败:", error);
		// Exit so the scheduled task restarts the gateway; a process that stays
		// alive but disconnected would never receive messages.
		process.exit(1);
	});

	let stopped = false;
	return {
		async stop(): Promise<void> {
			if (stopped) return;
			stopped = true;
			scheduler.stop();
			wsClient.close({ force: true });
			await bridge.dispose();
			lock.release();
		},
	};
}
