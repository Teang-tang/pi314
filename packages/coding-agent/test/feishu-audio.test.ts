import { describe, expect, it } from "vitest";
import {
	buildSpeechText,
	extractAudioFileKey,
	type SpeechEndpoints,
	shouldReplyWithVoice,
	synthesizeSpeech,
	transcribeAudio,
} from "../src/gateway/feishu/audio.ts";

const endpoints: SpeechEndpoints = {
	asrApiUrl: "https://asr.test/v1/audio/transcriptions",
	asrModel: "FunAudioLLM/SenseVoiceSmall",
	asrApiKey: "asr-key",
	ttsApiUrl: "https://tts.test/v1/audio/speech",
	ttsModel: "FunAudioLLM/CosyVoice2-0.5B",
	ttsVoice: "FunAudioLLM/CosyVoice2-0.5B:alex",
	ttsApiKey: "tts-key",
};

describe("语音消息解析", () => {
	it("从消息内容取 file_key", () => {
		expect(extractAudioFileKey('{"file_key":"file_v3_1"}')).toBe("file_v3_1");
		expect(extractAudioFileKey('{"file_key":""}')).toBeUndefined();
		expect(extractAudioFileKey("not json")).toBeUndefined();
	});

	it("回复策略：off / mirror / always", () => {
		expect(shouldReplyWithVoice("off", true)).toBe(false);
		expect(shouldReplyWithVoice("mirror", true)).toBe(true);
		expect(shouldReplyWithVoice("mirror", false)).toBe(false);
		expect(shouldReplyWithVoice("always", false)).toBe(true);
	});
});

describe("要念什么", () => {
	it("短回复念全文", async () => {
		expect(await buildSpeechText("好的。", { threshold: 10, maxChars: 5 })).toEqual({
			text: "好的。",
			summarized: false,
		});
	});

	it("长回复优先念摘要", async () => {
		const speech = await buildSpeechText("很长的一段回复内容。".repeat(20), {
			threshold: 50,
			maxChars: 20,
			summarize: async () => "简短摘要",
		});
		expect(speech).toEqual({ text: "简短摘要", summarized: true });
	});

	it("摘要失败时截断，不丢文字回复", async () => {
		const speech = await buildSpeechText("a".repeat(100), {
			threshold: 50,
			maxChars: 20,
			summarize: async () => undefined,
		});
		expect(speech.summarized).toBe(true);
		expect(speech.text.length).toBe(21);
		expect(speech.text.endsWith("…")).toBe(true);
	});
});

describe("语音 API 请求", () => {
	it("转写走 multipart，带 model 与鉴权头", async () => {
		let captured: { url: string; init: RequestInit } | undefined;
		const fakeFetch: typeof fetch = async (input, init) => {
			captured = { url: String(input), init: init ?? {} };
			return new Response(JSON.stringify({ text: " 你好 " }), { status: 200 });
		};

		const text = await transcribeAudio(endpoints, new Uint8Array([1, 2, 3]), "voice.opus", fakeFetch);
		expect(text).toBe("你好");
		expect(captured?.url).toBe(endpoints.asrApiUrl);
		const body = captured?.init.body;
		expect(body).toBeInstanceOf(FormData);
		expect((body as FormData).get("model")).toBe(endpoints.asrModel);
		expect((captured?.init.headers as Record<string, string>).Authorization).toBe("Bearer asr-key");
	});

	it("合成请求 opus 48kHz，返回 Buffer", async () => {
		let body: Record<string, unknown> | undefined;
		const fakeFetch: typeof fetch = async (_input, init) => {
			body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			return new Response(new Uint8Array([9, 8, 7]), { status: 200 });
		};

		const audio = await synthesizeSpeech(endpoints, "你好", fakeFetch);
		expect(body).toMatchObject({
			model: endpoints.ttsModel,
			voice: endpoints.ttsVoice,
			input: "你好",
			response_format: "opus",
			sample_rate: 48000,
		});
		expect([...audio]).toEqual([9, 8, 7]);
	});

	it("接口失败时抛出可读错误", async () => {
		const fakeFetch: typeof fetch = async () => new Response("bad request", { status: 400 });
		await expect(transcribeAudio(endpoints, new Uint8Array(), "v.opus", fakeFetch)).rejects.toThrow(/HTTP 400/);
		await expect(synthesizeSpeech(endpoints, "x", fakeFetch)).rejects.toThrow(/HTTP 400/);
	});
});
