/**
 * Post-session reflection: distill a finished conversation into durable memories.
 * Reuses compaction's serialization, then writes extracted facts/preferences/lessons
 * into long-term memory. Best-effort: failures never surface to the caller.
 */

import type { AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";
import { contentText, normalizeContext } from "@earendil-works/pi-ai";
import type { Model, TranscriptContext } from "@earendil-works/pi-ai/compat";
import { serializeConversation } from "../compaction/utils.ts";
import { convertToLlm } from "../messages.ts";
import { type MemoryType, remember } from "./memory-store.ts";

const REFLECTION_SYSTEM_PROMPT =
	"You distill a finished conversation into durable memories for a personal agent. Extract only what is explicit, reusable and high-confidence.";

const REFLECTION_PROMPT =
	"下面是一段刚结束的对话。请从中提取值得长期记住的内容，每条单独一行，以「事实」「偏好」「教训」之一开头。只提取明确、可复用、高置信度的内容；没有值得记的就只输出「无」。";

function buildReflectionContext(promptText: string): TranscriptContext {
	return normalizeContext({
		systemPrompt: REFLECTION_SYSTEM_PROMPT,
		messages: [{ role: "user", content: [{ type: "text", text: promptText }], timestamp: Date.now() }],
	});
}

function classify(line: string): { type: MemoryType; content: string } {
	if (line.startsWith("偏好")) return { type: "preference", content: line };
	if (line.startsWith("教训")) return { type: "lesson", content: line };
	return { type: "fact", content: line };
}

/** Reflect on a finished conversation and write the extracted memories into long-term memory. */
export async function reflectOnSession(messages: AgentMessage[], model: Model<any>, streamFn: StreamFn): Promise<void> {
	const conversationText = serializeConversation(convertToLlm(messages));
	const promptText = `<conversation>\n${conversationText}\n</conversation>\n\n${REFLECTION_PROMPT}`;
	const stream = await streamFn(model, buildReflectionContext(promptText), { signal: AbortSignal.timeout(15_000) });
	const result = await stream.result();
	const text = contentText(result.content);
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed || trimmed === "无" || trimmed === "无。") continue;
		const { type, content } = classify(trimmed);
		remember(content, type);
	}
}
