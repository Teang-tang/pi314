#!/usr/bin/env node
/**
 * HTTP 服务入口：`npm run serve -- --model provider/model [--port 8787] [--host 127.0.0.1]`
 *
 * 鉴权：优先使用 PI_SERVER_TOKEN；未配置时为本次运行生成随机 token 并打印到终端，
 * 在内置页面粘贴即可。服务端不再接受“无 token”的运行方式。
 */

import { randomBytes } from "node:crypto";
import { errorMessage } from "@earendil-works/pi-ai";
import { ModelRuntime } from "../core/model-runtime.ts";
import { startServer } from "../server/server.ts";
import { listAvailableModels, resolveModelSpec } from "./model-spec.ts";

interface Args {
	model?: string;
	host?: string;
	port?: number;
}

function parseArgs(argv: readonly string[]): Args {
	const args: Args = {};
	for (let index = 0; index < argv.length; index++) {
		switch (argv[index]) {
			case "--model":
				args.model = argv[++index];
				break;
			case "--host":
				args.host = argv[++index];
				break;
			case "--port":
				args.port = Number(argv[++index]);
				break;
			default:
				throw new Error(`未知参数：${argv[index]}`);
		}
	}
	return args;
}

async function main(): Promise<void> {
	const args = parseArgs(process.argv.slice(2));
	const modelRuntime = await ModelRuntime.create({});
	const spec = args.model ?? process.env.PI_MODEL?.trim();
	const model = spec ? resolveModelSpec(modelRuntime, spec) : modelRuntime.getModels()[0];
	if (!model) {
		throw new Error(
			spec
				? `找不到模型 ${spec}。可用示例：${listAvailableModels(modelRuntime)}`
				: "没有可用模型：先登录、配置 API key，或设置 PI_MODEL。",
		);
	}

	const configuredToken = process.env.PI_SERVER_TOKEN?.trim();
	const token = configuredToken || randomBytes(24).toString("base64url");

	const server = await startServer({
		cwd: process.cwd(),
		modelRuntime,
		model,
		host: args.host,
		port: args.port,
		token,
	});

	if (!configuredToken) {
		console.log(`未配置 PI_SERVER_TOKEN，已生成本次运行的 token：${token}`);
		console.log("打开内置页面后，把它粘贴到底部的 token 输入框并保存（会记在浏览器 localStorage）。");
	}
	console.log(`pi agent 服务已启动：${server.url}（模型 ${model.provider}/${model.id}）`);
	console.log(`打开 ${server.url} 使用内置聊天页；健康检查 ${server.url}/health；指标 ${server.url}/metrics`);

	let closing = false;
	const shutdown = async (): Promise<void> => {
		if (closing) return;
		closing = true;
		console.log("\n正在关闭…");
		await server.close();
		process.exit(0);
	};
	process.on("SIGINT", () => void shutdown());
	process.on("SIGTERM", () => void shutdown());
}

main().catch((error: unknown) => {
	console.error(errorMessage(error));
	process.exitCode = 1;
});
