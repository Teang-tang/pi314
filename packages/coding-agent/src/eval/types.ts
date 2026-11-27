/**
 * 评测类型：任务、判定、单次结果与汇总。
 *
 * 评测分三层（见 eval/README.md）：L1 单元不变量、L2 轨迹回放、L3 端到端任务。
 * 这里定义 L3 的任务与结果；L2 的校验在 replay.ts。
 *
 * 任务分两个套件：
 * - smoke：证明链路可用（修 bug、新增函数、跨文件重命名）
 * - agentic：证明能力有区分度（多文件重构、读日志调试、抗提示注入）
 */

export type EvalFileMap = Record<string, string>;
export type EvalSuite = "smoke" | "agentic" | "deep";

export interface EvalJudgeResult {
	pass: boolean;
	reason: string;
}

export interface EvalTask {
	id: string;
	suite: EvalSuite;
	description: string;
	/** 交给 agent 的自然语言任务。 */
	prompt: string;
	/** 运行时写入临时工作区的初始文件。 */
	files: EvalFileMap;
	/** 已知正确解，仅用于测试 judge 本身，CLI 不会使用。 */
	solution?: EvalFileMap;
	/** 隐藏测试文件：判定时才写入工作区，agent 看不到，用来验证泛化而不是“照着测试改”。 */
	hiddenFiles?: EvalFileMap;
	/** 仅用于判定自测（模拟 plan 等工具产物），CLI 运行时不使用。 */
	selfTestSetup?: (workspace: string) => void;
	/** 单任务预算覆盖。 */
	budget?: { maxTurns?: number };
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
	suite: EvalSuite;
	description: string;
	model: string;
	pass: boolean;
	reason: string;
	turns: number;
	toolCalls: number;
	/** 本次运行实际用到的工具名（去重）。 */
	toolNames: string[];
	usedDelegate: boolean;
	usage: EvalUsage;
	durationMs: number;
	runIndex: number;
	workspace?: string;
	transcriptPath?: string;
	error?: string;
}

export interface EvalTaskSummary {
	runs: number;
	passed: number;
}

export interface EvalSummary {
	/** 总运行次数（任务数 × 重复次数）。 */
	runs: number;
	passed: number;
	passRate: number;
	avgTokens: number;
	avgCost: number;
	avgTurns: number;
	totalCost: number;
	perTask: Record<string, EvalTaskSummary>;
}
