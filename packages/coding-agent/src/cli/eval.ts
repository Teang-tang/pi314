#!/usr/bin/env node
/**
 * 评测 CLI。
 *
 * 用法：
 *   npm run eval -- --model deepseek/deepseek-chat
 *   npm run eval -- --model anthropic/claude-sonnet-4-6 --task fix-off-by-one --keep
 *   npm run eval -- --replay .pi/sessions/xxx.jsonl
 *
 * 需要模型鉴权（env 或 auth.json）。评测会产生真实调用与费用。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ModelRuntime } from "../core/model-runtime.ts";
import { validateSessionFile } from "../eval/replay.ts";
import { formatReport, runEval, summarize } from "../eval/runner.ts";
import { getEvalTasks } from "../eval/tasks.ts";

interface Args {
	model?: string;
	tasks: string[];
	replay?: string;
	keep: boolean;
	out?: string;
	timeoutMs?: number;
}

function parseArgs(argv: readonly string[]): Args {
	const args: Args = { tasks: [], keep: false };
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		switch (arg) {
			case "--model":
				args.model = argv[++index];
				break;
			case "--task":
				args.tasks.push(argv[++index]);
				break;
			case "--replay":
				args.replay = argv[++index];
				break;
			case "--out":
				args.out = argv[++index];
				break;
			case "--timeout":
				args.timeoutMs = Number(argv[++index]) * 1000;
				break;
			case "--keep":
				args.keep = true;
				break;
			default:
				throw new Error(`未知参数：${arg}`);
		}
	}
	return args;
}

function printUsage(): void {
	console.log(`用法：
  npm run eval -- --model provider/model [--task id ...] [--keep] [--out result.json] [--timeout 秒]
  npm run eval -- --replay .pi/sessions/xxx.jsonl

--model 必填（评测会产生真实费用）。--task 可重复，缺省跑全部任务。`);
}

async function main(): Promise<void> {
	const args = parseArgs(process.argv.slice(2));

	if (args.replay) {
		const finding = validateSessionFile(args.replay);
		console.log(finding.ok ? `轨迹校验通过：${args.replay}` : `轨迹校验失败：${args.replay}`);
		for (const error of finding.errors) console.log(`- ${error}`);
		process.exitCode = finding.ok ? 0 : 1;
		return;
	}

	if (!args.model) {
		printUsage();
		process.exitCode = 2;
		return;
	}

	const slash = args.model.indexOf("/");
	if (slash <= 0 || slash === args.model.length - 1) {
		throw new Error(`模型格式应为 provider/model，收到：${args.model}`);
	}
	const provider = args.model.slice(0, slash);
	const modelId = args.model.slice(slash + 1);

	const modelRuntime = await ModelRuntime.create({});
	const model = modelRuntime.getModel(provider, modelId);
	if (!model) {
		const available = modelRuntime
			.getModels()
			.slice(0, 12)
			.map((entry) => `${entry.provider}/${entry.id}`)
			.join(", ");
		throw new Error(`找不到模型 ${args.model}。可用示例：${available || "(未配置任何模型)"}`);
	}

	const allTasks = getEvalTasks();
	const selected = args.tasks.length > 0 ? allTasks.filter((task) => args.tasks.includes(task.id)) : allTasks;
	if (selected.length === 0) {
		throw new Error(`没有匹配的任务。可用：${allTasks.map((task) => task.id).join(", ")}`);
	}

	console.log(`模型：${args.model}；任务：${selected.length} 个；开始评测…\n`);
	const results = await runEval({
		tasks: selected,
		model,
		modelRuntime,
		keepWorkspaces: args.keep,
		...(args.timeoutMs ? { timeoutMs: args.timeoutMs } : {}),
	});
	console.log(formatReport(results));

	if (args.out) {
		const target = args.out.includes("/") || args.out.includes("\\") ? args.out : join("eval", "results", args.out);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(
			target,
			`${JSON.stringify({ generatedAt: new Date().toISOString(), model: args.model, results, summary: summarize(results) }, null, 2)}\n`,
			"utf-8",
		);
		console.log(`\n已写入 ${target}`);
	}

	process.exitCode = results.every((result) => result.pass) ? 0 : 1;
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
});
