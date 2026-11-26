/**
 * Memory tools for the personal agent: let it read and write its own memory.
 * Registered as built-in tools so the agent can self-evolve its memory without editing AGENTS.md.
 */

import { Type } from "typebox";
import type { ToolDefinition } from "../extensions/types.ts";
import { type MemoryEntry, recall, remember, setCoreMemory } from "./memory-store.ts";

const setCoreMemorySchema = Type.Object({
	text: Type.String({ description: "The complete new core memory (name, fixed preferences, current goals)." }),
});

const setCoreMemoryTool: ToolDefinition<typeof setCoreMemorySchema> = {
	name: "set_core_memory",
	label: "Set core memory",
	description:
		"Replace the core memory wholesale. Use this to update your own name, the user's fixed preferences, or current goals. Pass the complete new core memory as plain text.",
	parameters: setCoreMemorySchema,
	execute: async (_toolCallId, params) => {
		setCoreMemory(params.text);
		return { content: [{ type: "text", text: "核心记忆已更新。" }], details: {} };
	},
};

const rememberSchema = Type.Object({
	content: Type.String({ description: "What to remember." }),
	type: Type.Optional(
		Type.Union([Type.Literal("fact"), Type.Literal("preference"), Type.Literal("lesson"), Type.Literal("episode")]),
	),
	tags: Type.Optional(Type.Array(Type.String())),
});

const rememberTool: ToolDefinition<typeof rememberSchema, MemoryEntry> = {
	name: "remember",
	label: "Remember",
	description: "Write one fact, preference, lesson or episode to long-term memory.",
	parameters: rememberSchema,
	execute: async (_toolCallId, params) => {
		const entry = remember(params.content, params.type ?? "fact", params.tags ?? []);
		return { content: [{ type: "text", text: `已记住：${entry.content}` }], details: entry };
	},
};

const recallSchema = Type.Object({
	keyword: Type.String({ description: "Keyword to search long-term memory for." }),
});

const recallTool: ToolDefinition<typeof recallSchema, MemoryEntry[]> = {
	name: "recall",
	label: "Recall",
	description: "Search long-term memory by keyword. Returns matching entries, most recent first.",
	parameters: recallSchema,
	execute: async (_toolCallId, params) => {
		const result = await recall(params.keyword);
		const modeLabel = result.mode === "embedding" ? "(embedding 语义检索)" : "(关键词检索)";
		const body =
			result.entries.length > 0 ? result.entries.map((entry) => `- ${entry.content}`).join("\n") : "(无匹配记忆)";
		return { content: [{ type: "text", text: `${modeLabel}\n${body}` }], details: result.entries };
	},
};

/** All memory tools, keyed by tool name. */
export function createMemoryToolDefinitions(): Record<string, ToolDefinition<any, any>> {
	return {
		set_core_memory: setCoreMemoryTool,
		remember: rememberTool,
		recall: recallTool,
	};
}
