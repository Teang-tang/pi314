/**
 * 非交互模式（`-p/--print`）：执行一条消息、打印最终回复、退出。
 *
 * 这是同一套 AgentSession，只是没有 TUI。适用于脚本、CI、以及没有终端的
 * 环境（管道、后台任务）。与交互模式共享设置、扩展、技能和项目信任。
 */

import { contentText } from "@earendil-works/pi-ai";
import { getAgentDir } from "../config.ts";
import { ModelRuntime } from "../core/model-runtime.ts";
import { DefaultResourceLoader } from "../core/resource-loader.ts";
import { createAgentSession } from "../core/sdk.ts";
import { getDefaultSessionDir, SessionManager } from "../core/session-manager.ts";
import { SettingsManager } from "../core/settings-manager.ts";
import type { Args } from "./args.ts";

function resolveModel(runtime: ModelRuntime, spec: string) {
	const slash = spec.indexOf("/");
	if (slash > 0 && slash < spec.length - 1) {
		return runtime.getModel(spec.slice(0, slash), spec.slice(slash + 1));
	}
	return runtime.getModels().find((model) => model.id === spec || model.name === spec);
}

/** 返回进程退出码：0 成功，1 模型/执行失败，2 用法错误。 */
export async function runPrintMode(args: Args, cwd = process.cwd()): Promise<number> {
	const prompt = args.messages.join(" ").trim();
	if (!prompt) {
		console.error('print 模式需要一条消息：pi -p "…"');
		return 2;
	}

	const modelRuntime = await ModelRuntime.create({});
	const model = args.model ? resolveModel(modelRuntime, args.model) : modelRuntime.getModels()[0];
	if (!model) {
		console.error(
			args.model
				? `找不到模型：${args.model}。格式 provider/model，例如 deepseek/deepseek-flash。`
				: "没有可用模型：先登录（pi auth login）或配置 API key。",
		);
		return 2;
	}

	const settingsManager = SettingsManager.create(cwd, getAgentDir(), { projectTrusted: true });
	const resourceLoader = new DefaultResourceLoader({ cwd, agentDir: getAgentDir(), settingsManager });
	await resourceLoader.reload();
	const sessionManager = SessionManager.create(cwd, getDefaultSessionDir(cwd));

	const { session } = await createAgentSession({
		cwd,
		modelRuntime,
		settingsManager,
		resourceLoader,
		sessionManager,
		model,
		...(args.tools ? { tools: args.tools } : {}),
		...(args.excludeTools ? { excludeTools: args.excludeTools } : {}),
	});

	try {
		await session.prompt(prompt, { expandPromptTemplates: true });
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		session.dispose();
		return 1;
	}

	const lastAssistant = [...session.messages].reverse().find((message) => message.role === "assistant");
	const text = lastAssistant?.role === "assistant" ? contentText(lastAssistant.content).trim() : "";
	const failed = lastAssistant?.role === "assistant" && lastAssistant.stopReason === "error";
	if (failed) console.error(lastAssistant.errorMessage ?? "模型请求失败");
	console.log(text || "(没有产生文本回复)");

	session.dispose();
	return failed ? 1 : 0;
}
