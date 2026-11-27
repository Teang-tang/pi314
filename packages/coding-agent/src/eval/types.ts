/**
 * 评测类型：任务、判定、单次结果与汇总。
 *
 * 评测分三层（见 eval/README.md）：L1 单元不变量、L2 轨迹回放、L3 端到端任务。
 * 这里定义 L3 的任务与结果；L2 的校验在 replay.ts。
 */

export type EvalFileMap = Record<string, string>;

export interface EvalJudgeResult {
	pass: boolean;
	reason: string;
}

export interface EvalTask {
	id: string;
	description: string;
	/** 交给 agent 的自然语言任务。 */
	prompt: string;
	/** 运行时写入临时工作区的初始文件。 */
	files: EvalFileMap;
	/** 已知正确解，仅用于测试 judge 本身，CLI 不会使用。 */
	solution?: EvalFileMap;
	judge: (workspace: string) => EvalJudgeResult | Promise<EvalJudgeResult>;
}

export interface EvalUsage {
	input: number;
	output: number;
	totalTokens: number;
	cost: number;
}

export interface EvalResult {
	taskId: string;
	description: string;
	model: string;
	pass: boolean;
	reason: string;
	turns: number;
	toolCalls: number;
	usage: EvalUsage;
	durationMs: number;
	workspace?: string;
	transcriptPath?: string;
	error?: string;
}

export interface EvalSummary {
	total: number;
	passed: number;
	passRate: number;
	avgTokens: number;
	avgCost: number;
	avgTurns: number;
	totalCost: number;
}
