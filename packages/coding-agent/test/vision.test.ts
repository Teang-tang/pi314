import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createVisionToolDefinition, describeImageFile } from "../src/extensions/vision/tool.ts";

const settings = {
	apiUrl: "https://vision.test/v1/chat/completions",
	model: "Qwen/Qwen3-VL-8B-Instruct",
	apiKey: "vision-key",
};

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-vision-"));
	writeFileSync(join(dir, "photo.png"), Buffer.from([1, 2, 3, 4]));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("describe_image", () => {
	it("解析相对路径并请求视觉模型", async () => {
		let body: Record<string, unknown> | undefined;
		const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
			body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			return new Response(JSON.stringify({ choices: [{ message: { content: "一只猫" } }] }), { status: 200 });
		}) as typeof fetch;

		const tool = createVisionToolDefinition({ cwd: dir, settings, fetchImpl: fakeFetch });
		const result = await tool.execute("t", { path: "photo.png" }, undefined, undefined, undefined as never);

		expect(result.content[0]).toEqual({ type: "text", text: "一只猫" });
		expect(body?.model).toBe(settings.model);
		const messages = body?.messages as Array<{ content: Array<{ type: string; image_url?: { url: string } }> }>;
		expect(messages[0].content[1].image_url?.url.startsWith("data:image/png;base64,")).toBe(true);
	});

	it("缺少密钥时给出配置提示", async () => {
		await expect(describeImageFile({ ...settings, apiKey: undefined }, join(dir, "photo.png"))).rejects.toThrow(
			/视觉模型密钥/,
		);
	});

	it("拒绝非图片扩展名", async () => {
		writeFileSync(join(dir, "note.txt"), "x");
		await expect(describeImageFile(settings, join(dir, "note.txt"))).rejects.toThrow(/不支持的图片格式/);
	});
});
