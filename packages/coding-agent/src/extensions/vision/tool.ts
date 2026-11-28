/**
 * describe_image：用视觉模型把本地图片转成文字，供不支持图片输入的主模型使用。
 *
 * 与飞书网关的图片预处理共用同一套思路：base64 图片 + OpenAI 兼容 chat/completions。
 * 不依赖主模型是否支持视觉，因此在 TUI / 网页 / print 模式里都能用。
 */

import { readFile, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { Type } from "typebox";
import type { ToolDefinition } from "../../core/extensions/types.ts";

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const PROMPTS = {
	describe: "请详细描述这张图片，包括主体、场景和关键细节。如果图片包含文字（截图、文档、表格），请完整转写文字内容。",
	ocr: "请完整转写图片中的所有文字，保留换行和表格结构。如果图片里没有文字，请简要说明图片内容。",
} as const;

export type VisionTask = keyof typeof PROMPTS;

export interface VisionSettings {
	apiUrl: string;
	model: string;
	apiKey: string | undefined;
}

export function visionSettingsFromEnv(): VisionSettings {
	return {
		apiUrl: process.env.VISION_API_URL?.trim() || "https://api.siliconflow.cn/v1/chat/completions",
		model: process.env.VISION_MODEL?.trim() || "Qwen/Qwen3-VL-8B-Instruct",
		apiKey: process.env.VISION_API_KEY?.trim() || process.env.EMBEDDING_API_KEY?.trim() || undefined,
	};
}

function mimeFromPath(path: string): string | undefined {
	const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
	switch (ext) {
		case ".png":
			return "image/png";
		case ".jpg":
		case ".jpeg":
			return "image/jpeg";
		case ".gif":
			return "image/gif";
		case ".webp":
			return "image/webp";
		case ".bmp":
			return "image/bmp";
		default:
			return undefined;
	}
}

/** 调视觉模型描述一张图片；失败抛出可读错误。 */
export async function describeImageFile(
	settings: VisionSettings,
	path: string,
	task: VisionTask = "describe",
	fetchImpl: typeof fetch = fetch,
	signal?: AbortSignal,
): Promise<string> {
	if (!settings.apiKey) {
		throw new Error("没有配置视觉模型密钥：设置 VISION_API_KEY（或复用 EMBEDDING_API_KEY）。");
	}
	const info = await stat(path);
	if (!info.isFile()) throw new Error(`不是文件：${path}`);
	if (info.size > MAX_IMAGE_BYTES) throw new Error(`图片超过 20MB：${path}`);
	const mimeType = mimeFromPath(path);
	if (!mimeType) throw new Error(`不支持的图片格式（png/jpg/jpeg/gif/webp/bmp）：${path}`);
	const data = await readFile(path);

	const response = await fetchImpl(settings.apiUrl, {
		method: "POST",
		headers: { "Content-Type": "application/json", Authorization: `Bearer ${settings.apiKey}` },
		body: JSON.stringify({
			model: settings.model,
			max_tokens: 2048,
			messages: [
				{
					role: "user",
					content: [
						{ type: "text", text: PROMPTS[task] },
						{ type: "image_url", image_url: { url: `data:${mimeType};base64,${data.toString("base64")}` } },
					],
				},
			],
		}),
		signal: signal ?? AbortSignal.timeout(60_000),
	});
	if (!response.ok) {
		throw new Error(`视觉模型返回 ${response.status}：${(await response.text()).slice(0, 200)}`);
	}
	const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
	const text = payload.choices?.[0]?.message?.content?.trim();
	if (!text) throw new Error("视觉模型没有返回内容");
	return text;
}

const schema = Type.Object({
	path: Type.String({ description: "图片路径：绝对路径或相对项目根目录。" }),
	task: Type.Optional(
		Type.Union([Type.Literal("describe"), Type.Literal("ocr")], {
			description: "describe：描述图片；ocr：尽量只转写文字。默认 describe。",
		}),
	),
});

export interface VisionToolOptions {
	/** 固定基准目录；缺省用工具调用时的会话 cwd。 */
	cwd?: string;
	settings?: VisionSettings;
	fetchImpl?: typeof fetch;
}

export function createVisionToolDefinition(
	options: VisionToolOptions,
): ToolDefinition<typeof schema, { path: string; task: VisionTask; text: string }> {
	const settings = options.settings ?? visionSettingsFromEnv();
	return {
		name: "describe_image",
		label: "Describe image",
		description:
			"用视觉模型识别本地图片：描述内容，或转写其中的文字。当前主模型不支持图片输入、或 read 提示 image omitted 时使用。支持 png/jpg/jpeg/gif/webp/bmp，上限 20MB。",
		parameters: schema,
		execute: async (_toolCallId, params, signal, _onUpdate, ctx) => {
			const base = ctx?.cwd ?? options.cwd ?? process.cwd();
			const path = isAbsolute(params.path) ? params.path : resolve(base, params.path);
			const task = params.task ?? "describe";
			const text = await describeImageFile(settings, path, task, options.fetchImpl ?? fetch, signal);
			return {
				content: [{ type: "text", text }],
				details: { path, task, text },
			};
		},
	};
}
