// Verifies the configured vision endpoint: reads .env, sends one small image,
// and prints the model's answer or the provider error. Run: npm run check:vision
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
try {
	process.loadEnvFile(`${root}/.env`);
} catch {
	// No .env: fall through to defaults and report a missing key.
}

const url = process.env.VISION_API_URL?.trim() || "https://api.siliconflow.cn/v1/chat/completions";
const model = process.env.VISION_MODEL?.trim() || "Qwen/Qwen3-VL-8B-Instruct";
const key = process.env.VISION_API_KEY?.trim() || process.env.EMBEDDING_API_KEY?.trim();

if (!key) {
	console.error("缺少 VISION_API_KEY / EMBEDDING_API_KEY。");
	process.exit(1);
}

const buffer = readFileSync(`${root}/packages/coding-agent/src/modes/interactive/assets/clankolas.png`);
console.log(`endpoint: ${url}`);
console.log(`model:    ${model}`);

const response = await fetch(url, {
	method: "POST",
	headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
	body: JSON.stringify({
		model,
		max_tokens: 60,
		messages: [
			{
				role: "user",
				content: [
					{ type: "text", text: "用一句话描述这张图片" },
					{ type: "image_url", image_url: { url: `data:image/png;base64,${buffer.toString("base64")}` } },
				],
			},
		],
	}),
	signal: AbortSignal.timeout(90_000),
});

const body = await response.text();
console.log(`status:   ${response.status}`);
if (!response.ok) {
	console.error(body.slice(0, 300));
	process.exit(1);
}

const data = JSON.parse(body);
const text = data.choices?.[0]?.message?.content?.trim();
console.log(`answer:   ${text ?? "(空)"}`);
