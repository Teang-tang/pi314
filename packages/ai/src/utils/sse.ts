/**
 * SSE frame 的 data 字段提取。
 *
 * pi-messages / mistral / codex 三个 adapter 各自写了「按行过滤 data:、去前缀、判断 [DONE]」，
 * 对 CRLF、前导空格的细节处理还不一致。这里统一，流循环仍留在各 adapter（边界/重连策略不同）。
 */

export const SSE_DONE = "[DONE]";

/** 取出一个 SSE frame 里的 data 行（已去掉 `data:` 前缀和可选的前导空格）。 */
export function sseDataLines(frame: string): string[] {
	return frame
		.split(/\r\n|\r|\n/u)
		.filter((line) => line.startsWith("data:"))
		.map((line) => line.slice(5).replace(/^ /, ""));
}

/** 拼接 data 行并去掉首尾空白；可能返回空串或 `[DONE]`。 */
export function sseData(frame: string): string {
	return sseDataLines(frame)
		.map((line) => line.trimStart())
		.join("\n")
		.trim();
}

/** 拼接 data 行并去掉首尾空白；空帧或 `[DONE]` 返回 undefined。 */
export function sseFrameData(frame: string): string | undefined {
	const data = sseData(frame);
	return data && data !== SSE_DONE ? data : undefined;
}
