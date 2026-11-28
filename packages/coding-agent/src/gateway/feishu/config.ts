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
	};
}

function parseImageMode(value: string | undefined): ImageMode {
	const mode = value?.trim().toLowerCase();
	if (mode === "native" || mode === "vlm" || mode === "ocr") return mode;
	return "auto";
}
