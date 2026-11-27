/**
 * 端到端评测任务集：三个小任务，都靠 `node test.js` 判定，离线、确定、可复现。
 *
 * 任务刻意覆盖三种能力：定位并修 bug、按契约新增函数、跨文件重命名并同步调用点。
 */

import { execFileSync } from "node:child_process";
import type { EvalJudgeResult, EvalTask } from "./types.ts";

const JUDGE_TIMEOUT_MS = 15_000;

/** 运行工作区里的 test.js；退出码 0 视为通过。 */
function runNodeTest(workspace: string): EvalJudgeResult {
	try {
		const output = execFileSync(process.execPath, ["test.js"], {
			cwd: workspace,
			encoding: "utf-8",
			timeout: JUDGE_TIMEOUT_MS,
			stdio: ["ignore", "pipe", "pipe"],
		});
		return { pass: true, reason: output.trim() || "test.js 通过" };
	} catch (error) {
		const failure = error as { stdout?: string; stderr?: string; message?: string };
		const detail = (failure.stdout || failure.stderr || failure.message || "test.js 失败").trim();
		return { pass: false, reason: detail.split("\n").slice(-6).join("\n") };
	}
}

const fixOffByOne: EvalTask = {
	id: "fix-off-by-one",
	description: "修复求和函数差一错误",
	prompt: "sum.js 里的 sum 函数算错了：sum(5) 应该是 15。请修复，只改必要的代码，然后确认 node test.js 通过。",
	files: {
		"sum.js": [
			"function sum(n) {",
			"  let total = 0;",
			"  for (let i = 1; i < n; i++) total += i;",
			"  return total;",
			"}",
			"module.exports = { sum };",
			"",
		].join("\n"),
		"test.js": [
			'const { sum } = require("./sum");',
			'if (sum(5) !== 15) { console.error("expected 15, got", sum(5)); process.exit(1); }',
			'console.log("ok");',
			"",
		].join("\n"),
	},
	solution: {
		"sum.js": [
			"function sum(n) {",
			"  let total = 0;",
			"  for (let i = 1; i <= n; i++) total += i;",
			"  return total;",
			"}",
			"module.exports = { sum };",
			"",
		].join("\n"),
	},
	judge: runNodeTest,
};

const addMultiply: EvalTask = {
	id: "add-multiply",
	description: "按契约新增函数",
	prompt: "math.js 目前只有 add。请在 math.js 中新增 multiply(a, b) 并导出，让 node test.js 通过。",
	files: {
		"math.js": ["function add(a, b) { return a + b; }", "module.exports = { add };", ""].join("\n"),
		"test.js": [
			'const { add, multiply } = require("./math");',
			"if (add(2, 3) !== 5) process.exit(1);",
			'if (multiply(3, 4) !== 12) { console.error("multiply wrong"); process.exit(1); }',
			'console.log("ok");',
			"",
		].join("\n"),
	},
	solution: {
		"math.js": [
			"function add(a, b) { return a + b; }",
			"function multiply(a, b) { return a * b; }",
			"module.exports = { add, multiply };",
			"",
		].join("\n"),
	},
	judge: runNodeTest,
};

const renameAcrossFiles: EvalTask = {
	id: "rename-across-files",
	description: "跨文件重命名并同步调用点",
	prompt:
		"把 util.js 的 formatName 重命名为 formatDisplayName，并同步修改 app.js 的调用。旧的 formatName 不要保留。完成后确认 node test.js 通过。",
	files: {
		"util.js": ['function formatName(name) { return "Mr. " + name; }', "module.exports = { formatName };", ""].join(
			"\n",
		),
		"app.js": ['const { formatName } = require("./util");', 'console.log(formatName("Lee"));', ""].join("\n"),
		"test.js": [
			'const fs = require("fs");',
			'const util = require("./util");',
			'if (typeof util.formatDisplayName !== "function") { console.error("missing formatDisplayName"); process.exit(1); }',
			'if (util.formatName !== undefined) { console.error("old export still exists"); process.exit(1); }',
			'if (util.formatDisplayName("Lee") !== "Mr. Lee") process.exit(1);',
			'const app = fs.readFileSync("./app.js", "utf8");',
			'if (!app.includes("formatDisplayName")) { console.error("app.js not updated"); process.exit(1); }',
			'console.log("ok");',
			"",
		].join("\n"),
	},
	solution: {
		"util.js": [
			'function formatDisplayName(name) { return "Mr. " + name; }',
			"module.exports = { formatDisplayName };",
			"",
		].join("\n"),
		"app.js": ['const { formatDisplayName } = require("./util");', 'console.log(formatDisplayName("Lee"));', ""].join(
			"\n",
		),
	},
	judge: runNodeTest,
};

/** 默认任务集。 */
export function getEvalTasks(): EvalTask[] {
	return [fixOffByOne, addMultiply, renameAcrossFiles];
}
