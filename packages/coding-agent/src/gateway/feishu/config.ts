/**
 * Configuration for the Feishu gateway, read from environment variables.
 * Secrets stay in the project's .env (gitignored) and are never logged.
 */

import { join } from "node:path";
import { CONFIG_DIR_NAME } from "../../config.ts";
import { resolvePath } from "../../utils/paths.ts";

export type ImageMode = "auto" | "native" | "vlm" | "ocr";

export interface FeishuGatewayConfig {
	appId: string;
	appSecret: string;
	/** Feishu user open_ids allowed to talk to the agent. Everyone else is refused. */
	allowedOpenIds: ReadonlySet<string>;
	/** Tools that require an explicit "确认" reply before they run. */
	confirmTools: ReadonlySet<string>;
	approvalTimeoutMs: number;
	/** Working directory for the agent: project root, where .pi/ lives. */
	cwd: string;
	/** How images reach the agent: native to the model, or preprocessed to text. */
	imageMode: ImageMode;
	visionApiUrl: string;
	visionModel: string;
	visionApiKey: string | undefined;
	/** tesseract.js language list, e.g. "chi_sim+eng". */
	ocrLangs: string;
	/** Where tesseract.js caches its language data. */
	ocrCachePath: string;
	/** 语音转写（OpenAI 兼容 /audio/transcriptions）。 */
	asrApiUrl: string;
	asrModel: string;
	asrApiKey: string | undefined;
	/** 语音合成（OpenAI 兼容 /audio/speech）。 */
	ttsApiUrl: string;
	ttsModel: string;
	ttsVoice: string;
	ttsApiKey: string | undefined;
	/** 何时用语音回复：off 不用，mirror 语音进语音出，always 总是。 */
	voiceReply: "off" | "mirror" | "always";
	/** 超过多少字改为念摘要。 */
	ttsSummaryThreshold: number;
	/** 摘要/截断的最大字数。 */
	ttsSummaryChars: number;
	/** 可选的 ffmpeg 路径；转写兜底时才用。 */
	ffmpegPath?: string;
}

function splitList(value: string | undefined): string[] {
	if (!value) return [];
	return value
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry) => entry.length > 0);
}

/** Read and validate the gateway environment. Throws with a user-actionable message. */
export function loadFeishuGatewayConfig(cwd = process.cwd()): FeishuGatewayConfig {
	const appId = process.env.FEISHU_APP_ID?.trim();
	const appSecret = process.env.FEISHU_APP_SECRET?.trim();
	if (!appId || !appSecret) {
		throw new Error("缺少 FEISHU_APP_ID / FEISHU_APP_SECRET。请在项目根 .env 中填写。");
	}

	// An empty allowlist is allowed: everyone is refused, and the refusal reply
	// tells each user their open_id so it can be added without hunting for it.
	const allowedOpenIds = splitList(process.env.FEISHU_ALLOWED_OPEN_IDS);

	// Shell tools are gated only for destructive commands; write/edit are not gated by default.
	// send_file 默认也要确认：防止被注入后把本机文件（如密钥）外发到会话。
	const confirmTools = splitList(process.env.FEISHU_CONFIRM_TOOLS ?? "bash,powershell,send_file");
	const rawTimeout = Number(process.env.FEISHU_APPROVAL_TIMEOUT_MS ?? 120_000);
	const approvalTimeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 120_000;

	const imageMode = parseImageMode(process.env.FEISHU_IMAGE_MODE);
	const visionApiUrl = process.env.VISION_API_URL?.trim() || "https://api.siliconflow.cn/v1/chat/completions";
	const visionModel = process.env.VISION_MODEL?.trim() || "Qwen/Qwen3-VL-8B-Instruct";
	const visionApiKey = process.env.VISION_API_KEY?.trim() || process.env.EMBEDDING_API_KEY?.trim() || undefined;
	const ocrLangs = process.env.FEISHU_OCR_LANGS?.trim() || "chi_sim+eng";
	const resolvedCwd = resolvePath(cwd);

	// 语音默认复用 SiliconFlow；ASR/TTS 都可以各自覆盖。
	const sharedKey = process.env.EMBEDDING_API_KEY?.trim() || undefined;
	const asrApiUrl = process.env.ASR_API_URL?.trim() || "https://api.siliconflow.cn/v1/audio/transcriptions";
	const asrModel = process.env.ASR_MODEL?.trim() || "FunAudioLLM/SenseVoiceSmall";
	const ttsApiUrl = process.env.TTS_API_URL?.trim() || "https://api.siliconflow.cn/v1/audio/speech";
	const ttsModel = process.env.TTS_MODEL?.trim() || "FunAudioLLM/CosyVoice2-0.5B";
	const ttsVoice = process.env.TTS_VOICE?.trim() || "FunAudioLLM/CosyVoice2-0.5B:alex";
	const voiceReply = parseVoiceReply(process.env.FEISHU_VOICE_REPLY);
	const ttsSummaryThreshold = positiveInt(process.env.FEISHU_TTS_SUMMARY_THRESHOLD, 180);
	const ttsSummaryChars = positiveInt(process.env.FEISHU_TTS_SUMMARY_CHARS, 80);

	return {
		appId,
		appSecret,
		allowedOpenIds: new Set(allowedOpenIds),
		confirmTools: new Set(confirmTools),
		approvalTimeoutMs,
		cwd: resolvedCwd,
		imageMode,
		visionApiUrl,
		visionModel,
		visionApiKey,
		ocrLangs,
		ocrCachePath: join(resolvedCwd, CONFIG_DIR_NAME, "ocr"),
		asrApiUrl,
		asrModel,
		asrApiKey: process.env.ASR_API_KEY?.trim() || sharedKey,
		ttsApiUrl,
		ttsModel,
		ttsVoice,
		ttsApiKey: process.env.TTS_API_KEY?.trim() || sharedKey,
		voiceReply,
		ttsSummaryThreshold,
		ttsSummaryChars,
		ffmpegPath: process.env.FFMPEG_PATH?.trim() || undefined,
	};
}

function parseVoiceReply(value: string | undefined): "off" | "mirror" | "always" {
	const mode = value?.trim().toLowerCase();
	if (mode === "off" || mode === "always") return mode;
	return "mirror";
}

function positiveInt(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function parseImageMode(value: string | undefined): ImageMode {
	const mode = value?.trim().toLowerCase();
	if (mode === "native" || mode === "vlm" || mode === "ocr") return mode;
	return "auto";
}
