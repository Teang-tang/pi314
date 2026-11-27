import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getEvalTasks } from "../src/eval/tasks.ts";
import type { EvalFileMap } from "../src/eval/types.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-eval-task-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

function writeFiles(workspace: string, files: EvalFileMap): void {
	for (const [path, content] of Object.entries(files)) {
		const target = join(workspace, path);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content, "utf-8");
	}
}

describe("评测任务与判定", () => {
	for (const task of getEvalTasks()) {
		it(`${task.id}：初始文件不通过，应用已知解后通过`, async () => {
			const workspace = join(dir, task.id);
			mkdirSync(workspace, { recursive: true });

			writeFiles(workspace, task.files);
			const before = await task.judge(workspace);
			expect(before.pass).toBe(false);

			if (!task.solution) throw new Error(`${task.id} 缺少 solution，无法自测判定`);
			writeFiles(workspace, task.solution);
			task.selfTestSetup?.(workspace);
			const after = await task.judge(workspace);
			expect(after.pass).toBe(true);
		});
	}
});
