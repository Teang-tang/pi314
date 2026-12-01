/**
 * Usage 累加工具。
 *
 * 调用方（plan-execute、subagent、server SSE）原本各写一份 `EMPTY_USAGE` 与逐字段累加，
 * 字段一旦变化（例如新增 cacheWrite1h）就会漏算。这里集中在 pi-ai，保持原有计数字段不变。
 */

import type { Usage } from "../types.ts";

/** 全零 usage；每次返回新对象，可直接修改。 */
export function emptyUsage(): Usage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

/** 把 `usage` 累加到 `total` 上（原地修改）。 */
export function addUsage(total: Usage, usage: Usage): void {
	total.input += usage.input;
	total.output += usage.output;
	total.cacheRead += usage.cacheRead;
	total.cacheWrite += usage.cacheWrite;
	total.totalTokens += usage.totalTokens;
	total.cost.input += usage.cost.input;
	total.cost.output += usage.cost.output;
	total.cost.cacheRead += usage.cost.cacheRead;
	total.cost.cacheWrite += usage.cost.cacheWrite;
	total.cost.total += usage.cost.total;
}

/** 求和一组 usage。 */
export function sumUsage(usages: Iterable<Usage>): Usage {
	const total = emptyUsage();
	for (const usage of usages) addUsage(total, usage);
	return total;
}
