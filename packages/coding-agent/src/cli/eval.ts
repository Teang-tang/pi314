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

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { errorMessage } from "@earendil-works/pi-ai";
import { ModelRuntime } from "../core/model-runtime.ts";
import { validateSessionFile } from "../eval/replay.ts";
import { compareRuns, formatReport, runEval, summarize } from "../eval/runner.ts";
import { getEvalTasks } from "../eval/tasks.ts";

type SuiteArg = "smoke" | "agentic" | "deep" | "all";

interface Args {
	model?: string;
	tasks: string[];
	suite: SuiteArg;
	repeat: number;
	replay?: string;
	keep: boolean;
	out?: string;
	timeoutMs?: number;
	compare?: string;
}

function parseArgs(argv: readonly string[]): Args {
	const args: Args = { tasks: [], keep: false, suite: "all", repeat: 1 };
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		switch (arg) {
			case "--model":
				args.model = argv[++index];
				break;
			case "--task":
				args.tasks.push(argv[++index]);
				break;
			case "--suite": {
				const value = argv[++index];
				if (value !== "smoke" && value !== "agentic" && value !== "deep" && value !== "all") {
					throw new Error("--suite 只能是 smoke、agentic、deep 或 all");
				}
				args.suite = value;
				break;
			}
			case "--repeat":
				args.repeat = Math.max(1, Math.floor(Number(argv[++index])));
				break;
			case "--compare":
				args.compare = argv[++index];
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
  npm run eval -- --model provider/model [--suite smoke|agentic|deep|all] [--task id ...] [--repeat N]
                  [--compare previous.json] [--keep] [--out result.json] [--timeout 秒]
  npm run eval -- --replay .pi/sessions/xxx.jsonl

--model 必填（会产生真实费用）。缺省跑全部任务；--repeat 用于观察 pass^k 稳定性。`);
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
	const bySuite = args.suite === "all" ? allTasks : allTasks.filter((task) => task.suite === args.suite);
	const selected = args.tasks.length > 0 ? bySuite.filter((task) => args.tasks.includes(task.id)) : bySuite;
	if (selected.length === 0) {
		throw new Error(`没有匹配的任务。可用：${allTasks.map((task) => `${task.id}(${task.suite})`).join(", ")}`);
	}

	console.log(
		`模型：${args.model}；套件：${args.suite}；任务：${selected.length} 个；重复：${args.repeat}；开始评测…\n`,
	);
	const results = await runEval({
		tasks: selected,
		model,
		modelRuntime,
		repeat: args.repeat,
		keepWorkspaces: args.keep,
		...(args.timeoutMs ? { timeoutMs: args.timeoutMs } : {}),
	});
	console.log(formatReport(results));

	if (args.compare) {
		const previous = JSON.parse(readFileSync(args.compare, "utf-8")) as Parameters<typeof compareRuns>[0];
		console.log("");
		console.log(compareRuns(previous, results).join("\n"));
	}

	if (args.out) {
		const target = args.out.includes("/") || args.out.includes("\\") ? args.out : join("eval", "results", args.out);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(
			target,
			`${JSON.stringify(
				{
					generatedAt: new Date().toISOString(),
					model: args.model,
					suite: args.suite,
					repeat: args.repeat,
					results,
					summary: summarize(results),
				},
				null,
				2,
			)}\n`,
			"utf-8",
		);
		console.log(`\n已写入 ${target}`);
	}

	process.exitCode = results.every((result) => result.pass) ? 0 : 1;
}

main().catch((error: unknown) => {
	console.error(errorMessage(error));
	process.exitCode = 1;
});
