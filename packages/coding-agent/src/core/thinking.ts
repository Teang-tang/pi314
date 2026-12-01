/**
 * Thinking level 的合法值与判定。
 *
 * 原先定义在 `cli/args.ts`，`core/model-resolver.ts` 为了用这个纯函数反向依赖 cli。
 * 移到 core 后依赖方向恢复为 cli → core。
 */

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

export const VALID_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export function isValidThinkingLevel(level: string): level is ThinkingLevel {
	return VALID_THINKING_LEVELS.includes(level as ThinkingLevel);
}
