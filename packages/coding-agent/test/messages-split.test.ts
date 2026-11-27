import { describe, expect, it } from "vitest";
import { splitChatText } from "../src/gateway/feishu/messages.ts";

describe("splitChatText 多条短消息", () => {
	it("短回复保持一条", () => {
		expect(splitChatText("好的，已记下。", 500)).toEqual(["好的，已记下。"]);
	});

	it("按空行分段，每段一条", () => {
		const paragraphA = "第一段内容。".repeat(60); // 360 字
		const paragraphB = "第二段内容。".repeat(60);
		const chunks = splitChatText(`${paragraphA}\n\n${paragraphB}`, 500);
		expect(chunks).toHaveLength(2);
		expect(chunks[0]).toContain("第一段");
		expect(chunks[1]).toContain("第二段");
	});

	it("长段落按句子切分且不丢内容", () => {
		const sentence = "这是一个比较长的句子，用来测试按句子边界切分的效果。";
		const text = sentence.repeat(40); // 无空行
		const chunks = splitChatText(text, 120);
		expect(chunks.length).toBeGreaterThan(1);
		expect(chunks.join("")).toBe(text);
	});

	it("围栏代码块不被切开", () => {
		const code = "```ts\n" + "const a = 1;\n".repeat(30) + "```";
		const chunks = splitChatText(`说明：\n\n${code}`, 100);
		const codeChunk = chunks.find((chunk) => chunk.includes("```"));
		expect(codeChunk).toContain("const a = 1;");
		expect(codeChunk?.startsWith("```")).toBe(true);
	});

	it("条数超过上限时把尾部合并", () => {
		const text = Array.from({ length: 30 }, (_, index) => `第 ${index} 段：${"内容".repeat(100)}`).join("\n\n");
		const chunks = splitChatText(text, 300, 3000, 5);
		expect(chunks).toHaveLength(5);
	});
});
