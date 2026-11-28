import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachmentKind, feishuFileType, inspectAttachment } from "../src/gateway/feishu/attachments.ts";
import { createSendFileToolDefinition } from "../src/gateway/feishu/send-file-tool.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-attach-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("出站附件", () => {
	it("按扩展名区分图片与文件，并映射飞书 file_type", () => {
		expect(attachmentKind("a.PNG")).toBe("image");
		expect(attachmentKind("a.pdf")).toBe("file");
		expect(feishuFileType("a.docx")).toBe("doc");
		expect(feishuFileType("a.zip")).toBe("stream");
	});

	it("校验存在性、空文件与大小上限", () => {
		const file = join(dir, "note.txt");
		writeFileSync(file, "hello");
		expect(inspectAttachment("note.txt", dir).kind).toBe("file");

		expect(() => inspectAttachment("missing.txt", dir)).toThrow(/文件不存在/);
		const empty = join(dir, "empty.txt");
		writeFileSync(empty, "");
		expect(() => inspectAttachment("empty.txt", dir)).toThrow(/空文件/);
		expect(() => inspectAttachment("note.txt", dir, undefined, { maxFileBytes: 2 })).toThrow(/超过飞书上限/);
	});

	it("工具发送成功后返回可读结果", async () => {
		writeFileSync(join(dir, "report.pdf"), "pdf");
		const sent: Array<{ chatId: string; name: string; kind: string }> = [];
		const tool = createSendFileToolDefinition({
			cwd: dir,
			chatId: "chat-1",
			sendFile: async (chatId, attachment) => {
				sent.push({ chatId, name: attachment.name, kind: attachment.kind });
			},
		});

		const result = await tool.execute("t", { path: "report.pdf" }, undefined, undefined, undefined as never);
		expect(sent).toEqual([{ chatId: "chat-1", name: "report.pdf", kind: "file" }]);
		expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("已发送文件") });
	});
});
