/**
 * Pure message helpers for the Feishu gateway: chunking, normalization, and
 * extracting content from the wire-format message JSON. Deliberately free of
 * Lark SDK imports so they can be unit-tested in isolation.
 */

export const MAX_MESSAGE_CHARS = 3000;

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
