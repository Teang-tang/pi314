/**
 * Entry point for `npm run dev:feishu`: load config, start the gateway, stop on signals.
 */

import { loadFeishuGatewayConfig } from "./config.ts";
import { startFeishuGateway } from "./index.ts";

const config = loadFeishuGatewayConfig();
const gateway = await startFeishuGateway(config);

console.log(`飞书网关已启动：cwd=${config.cwd}，允许 ${config.allowedOpenIds.size} 个用户。`);
if (config.allowedOpenIds.size === 0) {
	console.log("提示：允许列表为空，所有用户会被拒绝；给机器人发一条消息即可拿到自己的 open_id。");
}
console.log(`需确认的工具：${[...config.confirmTools].join(", ") || "(无)"}`);
console.log(
	`图片处理：${config.imageMode}（视觉模型 ${config.visionModel}，key ${config.visionApiKey ? "已配置" : "缺失，将直接走本地 OCR"}）`,
);

let stopping = false;
const shutdown = async (): Promise<void> => {
	if (stopping) return;
	stopping = true;
	console.log("正在关闭飞书网关…");
	await gateway.stop();
	process.exit(0);
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
