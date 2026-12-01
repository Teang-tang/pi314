import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionToolContext } from "../src/core/extensions/types.ts";
import { createEditToolDefinition } from "../src/core/tools/edit.ts";
import { createReadToolDefinition } from "../src/core/tools/read.ts";
import { createWriteToolDefinition } from "../src/core/tools/write.ts";

const roots: string[] = [];

function makeRoot(): string {
	const root = mkdtempSync(join(tmpdir(), "pi-tools-"));
	roots.push(root);
	return root;
}

function ctxFor(root: string): ExtensionToolContext {
	return { cwd: root } as unknown as ExtensionToolContext;
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("文件工具", () => {
	it("write 自动创建父目录并写入", async () => {
		const root = makeRoot();
		const tool = createWriteToolDefinition(root);
		const result = await tool.execute(
			"call-1",
			{ path: "nested/a.txt", content: "hello" },
			undefined,
			undefined,
			ctxFor(root),
		);
		expect(result.content[0]).toMatchObject({ type: "text" });
		expect(readFileSync(join(root, "nested/a.txt"), "utf-8")).toBe("hello");
	});

	it("read 返回文件内容并支持 offset/limit", async () => {
		const root = makeRoot();
		await createWriteToolDefinition(root).execute(
			"call-1",
			{
				path: "lines.txt",
				content: "one\ntwo\nthree\n",
			},
			undefined,
			undefined,
			ctxFor(root),
		);
		const tool = createReadToolDefinition(root);
		const full = await tool.execute("call-2", { path: "lines.txt" }, undefined, undefined, ctxFor(root));
		expect(full.content[0]).toMatchObject({ type: "text", text: "one\ntwo\nthree\n" });
		const sliced = await tool.execute(
			"call-3",
			{ path: "lines.txt", offset: 2, limit: 1 },
			undefined,
			undefined,
			ctxFor(root),
		);
		const text = sliced.content[0]?.type === "text" ? sliced.content[0].text : "";
		expect(text).toContain("two");
		expect(text).not.toContain("one");
	});

	it("edit 替换匹配文本", async () => {
		const root = makeRoot();
		await createWriteToolDefinition(root).execute(
			"call-1",
			{ path: "a.txt", content: "const x = 1;\n" },
			undefined,
			undefined,
			ctxFor(root),
		);
		await createEditToolDefinition(root).execute(
			"call-2",
			{
				path: "a.txt",
				edits: [{ oldText: "const x = 1;", newText: "const x = 2;" }],
			},
			undefined,
			undefined,
			ctxFor(root),
		);
		expect(readFileSync(join(root, "a.txt"), "utf-8")).toBe("const x = 2;\n");
	});

	it("已 abort 的 signal 不会写入文件", async () => {
		const root = makeRoot();
		const controller = new AbortController();
		controller.abort();
		await expect(
			createWriteToolDefinition(root).execute(
				"call-1",
				{ path: "aborted.txt", content: "x" },
				controller.signal,
				undefined,
				ctxFor(root),
			),
		).rejects.toThrow("Operation aborted");
	});
});
