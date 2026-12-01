/**
 * 非交互模式（`-p/--print`）：执行一条消息、打印最终回复、退出。
 *
 * 这是同一套 AgentSession，只是没有 TUI。与交互模式共用
 * `bootstrapAgentRuntime`，因此 `--session/--continue/--fork/--model/--thinking/
 * --api-key/--system-prompt/--tools/--models` 以及项目信任参数都会生效。
 */

import { contentText } from "@earendil-works/pi-ai";
import chalk from "chalk";
import { getAgentDir } from "../config.ts";
import { formatNoModelsAvailableMessage } from "../core/auth-guidance.ts";
import { applyHttpProxySettings, configureHttpDispatcher } from "../core/http-dispatcher.ts";
import { collectSettingsDiagnostics, deduplicateDiagnostics } from "../core/settings-diagnostics.ts";
import { SettingsManager } from "../core/settings-manager.ts";
import { builtInExtensions } from "../extensions/index.ts";
import { writeDiagnosticsToStderr } from "../modes/diagnostics-stderr.ts";
import { type Args, normalizeSessionName } from "./args.ts";
import { bootstrapAgentRuntime } from "./runtime-bootstrap.ts";
import {
	createSessionManager,
	resolveSessionDir,
	validateForkFlags,
	validateSessionIdFlags,
} from "./session-target.ts";

/** 返回进程退出码：0 成功，1 模型/执行失败，2 用法错误。 */
export async function runPrintMode(args: Args, cwd = process.cwd()): Promise<number> {
	const prompt = args.messages.join(" ").trim();
	if (!prompt) {
		console.error('print 模式需要一条消息：pi -p "…"');
		return 2;
	}

	validateForkFlags(args);
	validateSessionIdFlags(args);

	const agentDir = getAgentDir();
	// 先以“未信任”创建：真正的信任决策在 bootstrap 里按 trustStore / --approve 解析。
	const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
	applyHttpProxySettings(settingsManager.getGlobalSettings().httpProxy);
	configureHttpDispatcher(settingsManager.getHttpIdleTimeoutMs());

	const sessionDir = resolveSessionDir(args, settingsManager);
	const sessionManager = await createSessionManager(args, cwd, sessionDir, settingsManager, {
		allowPicker: false,
	});
	if (args.name !== undefined) {
		const name = normalizeSessionName(args.name);
		if (name === undefined) {
			console.error(chalk.red("Error: --name requires a non-empty value"));
			return 2;
		}
		sessionManager.appendSessionInfo(name);
	}

	const { runtime, runtimeDiagnostics } = await bootstrapAgentRuntime({
		parsed: args,
		cwd,
		agentDir,
		sessionManager,
		startupSettingsManager: settingsManager,
		extensionFactories: [...builtInExtensions],
		appMode: "print",
		trustPromptMode: "print",
	});
	const startupDiagnostics = deduplicateDiagnostics([
		...collectSettingsDiagnostics(settingsManager),
		...runtimeDiagnostics,
	]);
	writeDiagnosticsToStderr(startupDiagnostics);

	// print 模式没有 TUI 生命周期：与旧行为一致地只释放会话，并等待凭证写入落盘。
	const dispose = async (): Promise<void> => {
		runtime.session.dispose();
		await runtime.services.modelRuntime.settleCredentialWrites();
	};

	if (runtime.diagnostics.some((diagnostic) => diagnostic.type === "error")) {
		await dispose();
		return 1;
	}
	const session = runtime.session;
	if (!session.model) {
		console.error(chalk.red(formatNoModelsAvailableMessage()));
		await dispose();
		return 1;
	}

	try {
		await session.prompt(prompt, { expandPromptTemplates: true });
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		await dispose();
		return 1;
	}

	const lastAssistant = [...session.messages].reverse().find((message) => message.role === "assistant");
	const text = lastAssistant?.role === "assistant" ? contentText(lastAssistant.content).trim() : "";
	const failed = lastAssistant?.role === "assistant" && lastAssistant.stopReason === "error";
	if (failed) console.error(lastAssistant.errorMessage ?? "模型请求失败");
	console.log(text || "(没有产生文本回复)");

	await dispose();
	return failed ? 1 : 0;
}
