/**
 * Pure message helpers for the Feishu gateway: chunking, normalization, and
 * extracting content from the wire-format message JSON. Deliberately free of
 * Lark SDK imports so they can be unit-tested in isolation.
 */

export const MAX_MESSAGE_CHARS = 3000;

/** 对话回复偏好的单条长度：超过就拆成多条短消息。 */
export const CHAT_MESSAGE_CHARS = 500;

/** 每轮最多发多少条，超出部分合并到最后一条，避免刷屏。 */
export const MAX_CHAT_CHUNKS = 10;

/** Split long text into chunks that each fit within Feishu's message limit. */
export function chunkText(text: string, maxChars: number = MAX_MESSAGE_CHARS): string[] {
	if (text.length <= maxChars) return [text];
	const chunks: string[] = [];
	let rest = text;
	while (rest.length > maxChars) {
		const window = rest.slice(0, maxChars);
		const cut = window.lastIndexOf("\n");
		const end = cut > maxChars / 2 ? cut : maxChars;
		chunks.push(rest.slice(0, end));
		rest = rest.slice(end).replace(/^\n/, "");
	}
	if (rest) chunks.push(rest);
	return chunks;
}

/**
 * 把一条 agent 回复拆成适合聊天阅读的多条短消息。
 *
 * 规则：先按空行分段（代码块整体保留），过长的段落再按句子切；
 * 相邻小段合并到不超过 softMax；条数超过 maxChunks 时把尾部合并。
 * 不丢内容，也不在代码块内部切开。
 */
export function splitChatText(
	text: string,
	softMax: number = CHAT_MESSAGE_CHARS,
	hardMax: number = MAX_MESSAGE_CHARS,
	maxChunks: number = MAX_CHAT_CHUNKS,
): string[] {
	const trimmed = text.trim();
	if (!trimmed) return [];
	if (trimmed.length <= softMax) return [trimmed];

	const pieces: string[] = [];
	for (const block of splitBlocks(trimmed)) {
		if (block.length <= softMax) {
			pieces.push(block);
		} else if (block.trimStart().startsWith("```")) {
			pieces.push(...chunkText(block, hardMax));
		} else {
			pieces.push(...splitSentences(block, softMax, hardMax));
		}
	}

	const chunks = mergePieces(pieces, softMax);
	if (chunks.length <= maxChunks) return chunks;
	return [...chunks.slice(0, maxChunks - 1), chunks.slice(maxChunks - 1).join("\n\n")];
}

/** 按空行分段；围栏代码块内部的空行不切分，代码块结束后自成一段。 */
function splitBlocks(text: string): string[] {
	const blocks: string[] = [];
	let current: string[] = [];
	let inFence = false;
	const flush = (): void => {
		const joined = current.join("\n").trim();
		if (joined) blocks.push(joined);
		current = [];
	};
	for (const line of text.split("\n")) {
		const isFenceLine = line.trimStart().startsWith("```");
		if (isFenceLine) inFence = !inFence;
		if (!inFence && line.trim() === "") {
			flush();
			continue;
		}
		current.push(line);
		if (isFenceLine && !inFence) flush();
	}
	flush();
	return blocks;
}

/** 在句子边界处按 softMax 切分；没有标点时按 hardMax 硬切。 */
function splitSentences(block: string, softMax: number, hardMax: number): string[] {
	const parts: string[] = [];
	let buffer = "";
	const flush = (): void => {
		const trimmed = buffer.trim();
		if (trimmed) parts.push(trimmed);
		buffer = "";
	};
	for (const char of block) {
		buffer += char;
		if ("。！？!?；;\n".includes(char) && buffer.length >= softMax) flush();
	}
	flush();

	const output: string[] = [];
	for (const part of parts) {
		if (part.length > hardMax) output.push(...chunkText(part, hardMax));
		else output.push(part);
	}
	return output;
}

/** 合并相邻小段，尽量让每条消息接近 softMax 而不超过它。 */
function mergePieces(pieces: string[], softMax: number): string[] {
	const chunks: string[] = [];
	let current = "";
	for (const piece of pieces) {
		if (current.length === 0) {
			current = piece;
			continue;
		}
		const combined = `${current}\n\n${piece}`;
		if (combined.length <= softMax) {
			current = combined;
			continue;
		}
		chunks.push(current);
		current = piece;
	}
	if (current) chunks.push(current);
	return chunks;
}

/** Collapse all whitespace so an echoed reply compares equal to what was sent. */
export function normalizeForCompare(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

/** `image_key` of an image message's JSON content, or undefined when absent or malformed. */
export function extractImageKey(content: string): string | undefined {
	try {
		const parsed: unknown = JSON.parse(content);
		if (typeof parsed === "object" && parsed !== null && "image_key" in parsed) {
			const key = (parsed as { image_key?: unknown }).image_key;
			return typeof key === "string" && key.length > 0 ? key : undefined;
		}
	} catch {
		// Malformed content: treated as a missing key.
	}
	return undefined;
}

/** Plain text of a message's JSON content, with @mention keys removed. */
export function extractTextContent(content: string, mentions: ReadonlyArray<{ key?: string }>): string {
	try {
		const parsed: unknown = JSON.parse(content);
		const text = typeof parsed === "object" && parsed !== null && "text" in parsed ? parsed.text : undefined;
		if (typeof text !== "string") return "";
		let cleaned = text;
		for (const mention of mentions) {
			if (mention.key) cleaned = cleaned.split(mention.key).join("");
		}
		return cleaned.trim();
	} catch {
		return "";
	}
}
