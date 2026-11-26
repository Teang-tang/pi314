import { describe, expect, it } from "vitest";
import { chunkText, extractImageKey, extractTextContent, normalizeForCompare } from "../src/gateway/feishu/messages.ts";

describe("chunkText", () => {
	it("returns the text unchanged when it fits", () => {
		expect(chunkText("hello", 10)).toEqual(["hello"]);
	});

	it("splits at a newline near the boundary", () => {
		const text = `${"a".repeat(20)}\n${"b".repeat(20)}`;
		expect(chunkText(text, 30)).toEqual(["a".repeat(20), "b".repeat(20)]);
	});

	it("hard-cuts when there is no newline", () => {
		const text = "a".repeat(50);
		const chunks = chunkText(text, 20);
		expect(chunks.join("")).toBe(text);
		expect(chunks).toHaveLength(3);
	});
});

describe("normalizeForCompare", () => {
	it("collapses whitespace and trims", () => {
		expect(normalizeForCompare("  a\tb\nc  ")).toBe("a b c");
	});
});

describe("extractImageKey", () => {
	it("returns the image_key from valid JSON", () => {
		expect(extractImageKey(JSON.stringify({ image_key: "img_123" }))).toBe("img_123");
	});

	it("returns undefined for missing or non-string keys", () => {
		expect(extractImageKey(JSON.stringify({}))).toBeUndefined();
		expect(extractImageKey(JSON.stringify({ image_key: "" }))).toBeUndefined();
		expect(extractImageKey(JSON.stringify({ image_key: 42 }))).toBeUndefined();
	});

	it("returns undefined for malformed JSON", () => {
		expect(extractImageKey("not json")).toBeUndefined();
	});
});

describe("extractTextContent", () => {
	it("returns the text field", () => {
		expect(extractTextContent(JSON.stringify({ text: "hello" }), [])).toBe("hello");
	});

	it("removes mention keys", () => {
		const content = JSON.stringify({ text: "@_user_1 你好" });
		expect(extractTextContent(content, [{ key: "@_user_1" }])).toBe("你好");
	});

	it("returns empty for missing text or malformed JSON", () => {
		expect(extractTextContent(JSON.stringify({}), [])).toBe("");
		expect(extractTextContent("not json", [])).toBe("");
		expect(extractTextContent("", [])).toBe("");
	});
});
