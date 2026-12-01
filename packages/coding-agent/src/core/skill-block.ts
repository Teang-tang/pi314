/**
 * 技能块解析：`<skill name="..." location="...">正文</skill>`。
 *
 * 从 agent-session.ts 抽出——它是纯字符串解析，不依赖会话状态，
 * TUI 也直接使用；放在 agent-session 里会让 6000 行文件再多一个与编排无关的关注点。
 */

/** Parsed skill block from a user message */
export interface ParsedSkillBlock {
	name: string;
	location: string;
	content: string;
	userMessage: string | undefined;
}

/**
 * Parse a skill block from message text.
 * Returns null if the text doesn't contain a skill block.
 */
export function parseSkillBlock(text: string): ParsedSkillBlock | null {
	const match = text.match(/^<skill name="([^"]+)" location="([^"]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]+))?$/);
	if (!match) return null;
	return {
		name: match[1],
		location: match[2],
		content: match[3],
		userMessage: match[4]?.trim() || undefined,
	};
}
