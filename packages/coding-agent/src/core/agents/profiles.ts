/**
 * 子代理 profile：`.pi/agents/*.md` 自动发现，frontmatter 声明能力与预算，正文是系统提示。
 *
 * 设计参考 Claude Code 的 subagents：名称 + 描述是模型选择依据，tools 是白名单，
 * model 可覆盖，maxTurns 限制失控，context 决定是否继承主对话。
 * 默认只读：没有写工具权限的子代理不会污染工作区。
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { CONFIG_DIR_NAME } from "../../config.ts";
import { parseFrontmatter } from "../../utils/frontmatter.ts";

export type SubagentContextMode = "fresh" | "fork";

export interface AgentProfile {
	name: string;
	description: string;
	/** 子代理的系统提示正文。 */
	systemPrompt: string;
	/** 工具白名单；未知名字会被忽略。 */
	tools: string[];
	/** 覆盖模型，格式 provider/model。缺省跟随主 agent。 */
	model?: string;
	/** 单个子任务的模型轮数上限。 */
	maxTurns: number;
	/** fresh：只给任务简报；fork：继承主对话（token 显著增加）。 */
	context: SubagentContextMode;
	sourcePath?: string;
}

/** 默认只读工具集：不会写文件、不会执行命令。 */
export const DEFAULT_AGENT_TOOLS: readonly string[] = ["read", "grep", "find", "ls"];

const MAX_TURNS_LIMIT = 30;
const NAME_PATTERN = /^[a-z0-9-]+$/;

export const BUILTIN_AGENT_PROFILES: readonly AgentProfile[] = [
	{
		name: "explore",
		description: "只读探索代码库：定位实现、追踪调用链、回答“X 在哪、怎么工作”。适合大范围搜索而只关心结论的任务。",
		systemPrompt:
			"你是只读探索子代理。只用 read/grep/find/ls 查看代码，不修改任何文件。优先定位文件与行号，不要通读无关文件。",
		tools: [...DEFAULT_AGENT_TOOLS],
		maxTurns: 12,
		context: "fresh",
	},
	{
		name: "reviewer",
		description: "只读代码审查：找 bug、边界条件、与项目约定的冲突，并给出证据行号。",
		systemPrompt:
			"你是只读代码审查子代理。只指出有证据的问题，按严重度排序；每条给出 path:line 与失败场景；不要改代码。",
		tools: [...DEFAULT_AGENT_TOOLS],
		maxTurns: 12,
		context: "fresh",
	},
];

function parseToolList(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim());
	}
	if (typeof value === "string") {
		return value
			.split(",")
			.map((entry) => entry.trim())
			.filter((entry) => entry.length > 0);
	}
	return [...DEFAULT_AGENT_TOOLS];
}

function parseMaxTurns(value: unknown): number {
	const parsed = typeof value === "number" ? value : Number(value);
	if (!Number.isInteger(parsed) || parsed <= 0) return 12;
	return Math.min(parsed, MAX_TURNS_LIMIT);
}

function parseContext(value: unknown): SubagentContextMode {
	return value === "fork" ? "fork" : "fresh";
}

function parseProfile(content: string, filePath: string): { profile: AgentProfile | undefined; diagnostics: string[] } {
	const diagnostics: string[] = [];
	const { frontmatter, body } = parseFrontmatter<Record<string, unknown>>(content);

	const rawName = typeof frontmatter.name === "string" ? frontmatter.name.trim() : basename(filePath, ".md");
	if (!NAME_PATTERN.test(rawName)) {
		diagnostics.push(`${filePath}: name 必须是小写字母、数字或连字符：${rawName}`);
		return { profile: undefined, diagnostics };
	}
	const description = typeof frontmatter.description === "string" ? frontmatter.description.trim() : "";
	if (!description) {
		diagnostics.push(`${filePath}: 缺少 description，模型无法判断何时使用`);
		return { profile: undefined, diagnostics };
	}

	const model =
		typeof frontmatter.model === "string" && frontmatter.model.trim() ? frontmatter.model.trim() : undefined;
	const systemPrompt = body.trim() || description;

	return {
		profile: {
			name: rawName,
			description,
			systemPrompt,
			tools: parseToolList(frontmatter.tools),
			...(model ? { model } : {}),
			maxTurns: parseMaxTurns(frontmatter.maxTurns),
			context: parseContext(frontmatter.context),
			sourcePath: filePath,
		},
		diagnostics,
	};
}

/** 读取 `.pi/agents/*.md`，与内置 profile 合并；同名时项目文件优先。 */
export function loadAgentProfiles(cwd = process.cwd()): { profiles: AgentProfile[]; diagnostics: string[] } {
	const byName = new Map<string, AgentProfile>(BUILTIN_AGENT_PROFILES.map((profile) => [profile.name, profile]));
	const diagnostics: string[] = [];
	const dir = join(cwd, CONFIG_DIR_NAME, "agents");

	if (existsSync(dir)) {
		let entries: string[] = [];
		try {
			entries = readdirSync(dir).filter((name) => name.endsWith(".md"));
		} catch (error) {
			diagnostics.push(`${dir}: 无法读取：${error instanceof Error ? error.message : String(error)}`);
		}
		for (const name of entries) {
			const filePath = join(dir, name);
			try {
				const parsed = parseProfile(readFileSync(filePath, "utf-8"), filePath);
				diagnostics.push(...parsed.diagnostics);
				if (parsed.profile) byName.set(parsed.profile.name, parsed.profile);
			} catch (error) {
				diagnostics.push(`${filePath}: 读取失败：${error instanceof Error ? error.message : String(error)}`);
			}
		}
	}

	return { profiles: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)), diagnostics };
}

/** 生成给模型看的 profile 列表，用于 delegate 工具描述。 */
export function formatProfilesForDescription(profiles: readonly AgentProfile[]): string {
	return profiles
		.map((profile) => {
			const model = profile.model ? `，模型 ${profile.model}` : "";
			const context = profile.context === "fork" ? "，继承主对话" : "";
			return `- ${profile.name}：${profile.description}（工具 ${profile.tools.join("/")}${model}${context}）`;
		})
		.join("\n");
}
