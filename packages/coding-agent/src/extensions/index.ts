import type { InlineExtension } from "../core/extensions/types.ts";
import codemodeExtension from "./codemode/index.ts";
import llamaExtension from "./llama/index.ts";
import mcpExtension from "./mcp/index.ts";
import proactiveExtension from "./proactive/index.ts";
import toolSearchExtension from "./tool-search/index.ts";
import visionExtension from "./vision/index.ts";

export const builtInExtensions: InlineExtension[] = [
	{ name: "llama.cpp", factory: llamaExtension, builtin: true },
	// Replaceable: an extension that registers `codemode`, `tool_search`, or `/mcp` (such as a third-party
	// MCP extension) takes over instead of running alongside the built-in one.
	{ name: "codemode", factory: codemodeExtension, replaceable: true, builtin: true },
	{ name: "tool-search", factory: toolSearchExtension, replaceable: true, builtin: true },
	{ name: "mcp", factory: mcpExtension, replaceable: true, builtin: true },
	// 主动任务工具以 deferred 暴露注册，靠 tool_search 按需加载，不占用默认提示面。
	{ name: "proactive", factory: proactiveExtension, builtin: true },
	// 非视觉主模型也能看图：describe_image 走独立的视觉模型。
	{ name: "vision", factory: visionExtension, builtin: true },
];
