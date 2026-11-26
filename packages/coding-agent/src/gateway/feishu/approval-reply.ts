/**
 * Interprets a user's reply while an approval is pending. The gateway treats a
 * decision-like reply as the answer to the tool it just asked about, so this
 * parser is intentionally small and conservative: anything unrecognized is
 * `none` and the caller falls through to treating it as a new prompt.
 */

const CONFIRM_WORDS = new Set(["确认", "确定", "同意", "执行", "yes", "y", "ok", "好"]);
const DENY_WORDS = new Set(["取消", "否", "不", "拒绝", "算了", "no", "n"]);

export type ApprovalReply =
	| { kind: "allow-all" }
	| { kind: "allow-one" }
	| { kind: "confirm" }
	| { kind: "deny" }
	| { kind: "none" };

/**
 * Classify a reply while an approval is pending. Returns `{ kind: "none" }`
 * when the text is not a decision, in which case it should be handled as a
 * new user prompt.
 */
export function parseApprovalReply(text: string): ApprovalReply {
	const normalized = text.toLowerCase();
	// Accept both the old "本会话" and the corrected "本次运行" phrasing; the
	// allow-state only lives until the gateway process exits.
	const allowAll =
		normalized.startsWith("本会话允许全部") ||
		normalized.startsWith("本会话全部允许") ||
		normalized.startsWith("本次运行允许全部") ||
		normalized.startsWith("本次运行全部允许");
	if (allowAll) return { kind: "allow-all" };
	const allowOne = normalized.startsWith("本会话允许") || normalized.startsWith("本次运行允许");
	if (allowOne) return { kind: "allow-one" };
	if (CONFIRM_WORDS.has(normalized) || normalized.startsWith("确认") || normalized.startsWith("同意")) {
		return { kind: "confirm" };
	}
	if (DENY_WORDS.has(normalized) || normalized.startsWith("取消") || normalized.startsWith("拒绝")) {
		return { kind: "deny" };
	}
	return { kind: "none" };
}
