/**
 * 语音：飞书语音消息的转写，以及回复的语音合成。
 *
 * - 转写：SiliconFlow /v1/audio/transcriptions（默认 SenseVoiceSmall），multipart 上传
 * - 合成：SiliconFlow /v1/audio/speech（默认 CosyVoice2），直接请求 opus/48kHz
 * - 飞书语音消息是 opus；若转写端拒绝，可在有 ffmpeg 时转 mp3 重试
 * - 长回复只念摘要；摘要失败则截断，完整文字仍会发出
 */

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { FeishuGatewayConfig } from "./config.ts";

const execFileAsync = promisify(execFile);

export function extractAudioFileKey(content: string): string | undefined {
	try {
		const parsed: unknown = JSON.parse(content);
		if (typeof parsed !== "object" || parsed === null || !("file_key" in parsed)) return undefined;
		const key = (parsed as { file_key?: unknown }).file_key;
		return typeof key === "string" && key.length > 0 ? key : undefined;
	} catch {
		return undefined;
	}
}

/** off/mirror/always + 本轮输入是否语音 → 是否用语音回复。 */
export function shouldReplyWithVoice(mode: "off" | "mirror" | "always", inputWasVoice: boolean): boolean {
	if (mode === "always") return true;
	if (mode === "mirror") return inputWasVoice;
	return false;
}

export interface SpeechTextOptions {
	/** 超过这个长度就念摘要。 */
	threshold: number;
	/** 摘要/截断后的最大长度。 */
	maxChars: number;
	/** 生成口语摘要；失败返回 undefined 时退回截断。 */
	summarize?: (text: string) => Promise<string | undefined>;
}

export interface SpeechText {
	text: string;
	/** 是否是摘要（而不是全文）。 */
	summarized: boolean;
}

/** 决定要念什么：短回复念全文，长回复念摘要，摘要失败则截断。 */
export async function buildSpeechText(reply: string, options: SpeechTextOptions): Promise<SpeechText> {
	const text = reply.trim();
	if (text.length === 0) return { text: "", summarized: false };
	if (text.length <= options.threshold) return { text, summarized: false };

	if (options.summarize) {
		const summary = (await options.summarize(text))?.trim();
		if (summary) {
			return {
				text: summary.length > options.maxChars ? `${summary.slice(0, options.maxChars)}…` : summary,
				summarized: true,
			};
		}
	}
	return { text: `${text.slice(0, options.maxChars)}…`, summarized: true };
}

export interface SpeechEndpoints {
	asrApiUrl: string;
	asrModel: string;
	asrApiKey: string | undefined;
	ttsApiUrl: string;
	ttsModel: string;
	ttsVoice: string;
	ttsApiKey: string | undefined;
}

type FetchLike = typeof fetch;

/** 调转写接口，返回识别文本。 */
export async function transcribeAudio(
	speech: SpeechEndpoints,
	audio: Uint8Array,
	filename: string,
	fetchImpl: FetchLike = fetch,
	signal?: AbortSignal,
): Promise<string> {
	const form = new FormData();
	form.append("model", speech.asrModel);
	form.append("file", new Blob([audio]), filename);
	const headers: Record<string, string> = {};
	if (speech.asrApiKey) headers.Authorization = `Bearer ${speech.asrApiKey}`;

	const response = await fetchImpl(speech.asrApiUrl, { method: "POST", headers, body: form, signal });
	if (!response.ok) {
		throw new Error(`语音转写失败 HTTP ${response.status}：${(await response.text()).slice(0, 200)}`);
	}
	const data = (await response.json()) as { text?: unknown };
	return typeof data.text === "string" ? data.text.trim() : "";
}

/** 调合成接口，返回 opus（48000Hz）音频。 */
export async function synthesizeSpeech(
	speech: SpeechEndpoints,
	text: string,
	fetchImpl: FetchLike = fetch,
	signal?: AbortSignal,
): Promise<Buffer> {
	const headers: Record<string, string> = { "Content-Type": "application/json" };
	if (speech.ttsApiKey) headers.Authorization = `Bearer ${speech.ttsApiKey}`;
	const response = await fetchImpl(speech.ttsApiUrl, {
		method: "POST",
		headers,
		body: JSON.stringify({
			model: speech.ttsModel,
			input: text,
			voice: speech.ttsVoice,
			response_format: "opus",
			sample_rate: 48000,
		}),
		signal,
	});
	if (!response.ok) {
		throw new Error(`语音合成失败 HTTP ${response.status}：${(await response.text()).slice(0, 200)}`);
	}
	const buffer = Buffer.from(await response.arrayBuffer());
	if (buffer.length === 0) throw new Error("语音合成返回空音频");
	return buffer;
}

/** 本机是否有 ffmpeg；只有转写兜底时才会用到。 */
export async function hasFfmpeg(ffmpegPath = "ffmpeg"): Promise<boolean> {
	try {
		await execFileAsync(ffmpegPath, ["-version"], { timeout: 5000 });
		return true;
	} catch {
		return false;
	}
}

/** opus → 16kHz 单声道 mp3，供只接受 mp3 的转写端使用。 */
export async function convertToMp3(audio: Uint8Array, ffmpegPath = "ffmpeg"): Promise<Buffer> {
	const dir = await mkdtemp(join(tmpdir(), "pi-voice-"));
	const input = join(dir, "input.opus");
	const output = join(dir, "output.mp3");
	try {
		await writeFile(input, audio);
		await execFileAsync(ffmpegPath, ["-y", "-i", input, "-ac", "1", "-ar", "16000", "-b:a", "64k", output], {
			timeout: 30_000,
		});
		return await readFile(output);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/** 从网关配置里取出语音端点。 */
export function speechEndpoints(config: FeishuGatewayConfig): SpeechEndpoints {
	return {
		asrApiUrl: config.asrApiUrl,
		asrModel: config.asrModel,
		asrApiKey: config.asrApiKey,
		ttsApiUrl: config.ttsApiUrl,
		ttsModel: config.ttsModel,
		ttsVoice: config.ttsVoice,
		ttsApiKey: config.ttsApiKey,
	};
}
