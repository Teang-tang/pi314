/**
 * Image preprocessing for the Feishu gateway: turn an image into text with an
 * OpenAI-compatible vision model, so a text-only main model can still use it.
 */

import type { ImageContent } from "@earendil-works/pi-ai";
import type { FeishuGatewayConfig } from "./config.ts";

const PROMPTS = {
	vlm: "请详细描述这张图片，包括主体、场景和关键细节。如果图片包含文字（截图、文档、表格），请完整转写文字内容。",
	ocr: "请完整转写图片中的所有文字，保留换行和表格结构。如果图片里没有文字，请简要说明图片内容。",
} as const;

export type VisionTask = keyof typeof PROMPTS;

interface ChatCompletionResponse {
	choices?: Array<{ message?: { content?: string } }>;
}

/** Describe or transcribe one image. Throws a user-facing message on failure. */
export async function describeImage(
	config: FeishuGatewayConfig,
	image: ImageContent,
	task: VisionTask,
): Promise<string> {
	const headers: Record<string, string> = { "Content-Type": "application/json" };
	if (config.visionApiKey) headers.Authorization = `Bearer ${config.visionApiKey}`;

	const response = await fetch(config.visionApiUrl, {
		method: "POST",
		headers,
		body: JSON.stringify({
			model: config.visionModel,
			max_tokens: 2048,
			messages: [
				{
					role: "user",
					content: [
						{ type: "text", text: PROMPTS[task] },
						{ type: "image_url", image_url: { url: `data:${image.mimeType};base64,${image.data}` } },
					],
				},
			],
		}),
		signal: AbortSignal.timeout(60_000),
	});

	if (!response.ok) {
		const detail = (await response.text()).slice(0, 200);
		throw new Error(`视觉模型返回 ${response.status}：${detail}`);
	}

	const data = (await response.json()) as ChatCompletionResponse;
	const text = data.choices?.[0]?.message?.content?.trim();
	if (!text) throw new Error("视觉模型没有返回内容");
	return text;
}
