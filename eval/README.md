# Agent 评测设计

> 回答面试必问题「你如何评估一个 agent 的好坏」。核心思想：**模型决定"能不能"，评测证明 Harness "是否可用、可控、可审计"**。

## 一、评测目标

对一个编码 agent Harness，评测要回答三件事：

1. **能力**：agent 能否完成真实工程任务（读代码 → 改代码 → 跑测试 → 自纠错）？
2. **可控**：执行过程是否可观测、可回放、可审计？
3. **效率**：完成任务消耗多少步、多少 token、多少成本？

因此评测不是"跑一个 benchmark 报个分"，而是三层金字塔。

## 二、三层评测金字塔

```
        ┌─────────────────────────┐
        │  L3 端到端任务（task 集）  │  pass@1 / 成本 / 步数 / 安全违规
        ├─────────────────────────┤
        │  L2 轨迹回放（event 溯源） │  事件序列不变量 / 重放一致性
        ├─────────────────────────┤
        │  L1 单元不变量（纯逻辑）    │  loop / tool / compaction / memory
        └─────────────────────────┘
```

### L1 单元不变量（已实现，离线可跑）

对运行时核心的纯逻辑做断言，不依赖 LLM。已覆盖：

| 模块 | 测试 | 断言的不变量 |
|---|---|---|
| agent loop | `packages/agent/test/agent-loop.test.ts` | 事件序列 `agent_start → turn → agent_end`；工具调用后回填并进入下一轮 |
| compaction | `packages/coding-agent/test/compaction.test.ts` | token 阈值触发、chars/4 估算 |
| memory | `packages/coding-agent/test/memory-embedding.test.ts` | 向量相似度边界 |
| mcp | `packages/mcp/test/jsonrpc.test.ts` | JSON-RPC 消息分类 |
| schema | `packages/schema/test/builder-validator.test.ts` | builder + validator |
| telemetry | `packages/telemetry/test/memory.test.ts` | span/trace/metric 记录 |

运行：`npm test`。

### L2 轨迹回放（事件溯源）

agent 的所有动作、观察、状态变化都以 `AgentEvent` 联合类型发出（`agent_start / turn_start / message_* / tool_execution_* / agent_end`），会话落盘为 JSONL。回放即断言事件流的**结构不变量**：

- 每个 `tool_execution_start` 必有配对的 `tool_execution_end`
- 每个 `message_start` 必有配对的 `message_end`
- `agent_end` 是 run 的最后一个事件
- `turn_end` 之前工具结果已全部回填

事件溯源优于日志的原因：日志是"打印"，事件是"可回放的因果链"——任意一步都能定位"当时模型看到了什么、调了什么工具、结果是什么"。

### L3 端到端任务（需真实 LLM，扩展项）

定义 task 集，每个 task 是「prompt + 判定脚本」，并且属于一个套件：

```ts
interface EvalTask {
  id: string;
  suite: "smoke" | "agentic";
  description: string;
  prompt: string;                            // 交给 agent 的自然语言任务
  files: Record<string, string>;             // 初始工作区
  budget?: { maxTurns?: number };
  judge: (workspace: string) => Promise<{ pass: boolean; reason: string }>;
}
```

**smoke** 证明链路可用：修 bug、新增函数、跨文件重命名。
**agentic** 证明能力有区分度：多文件重构、读日志调试、抗提示注入。
**deep** 证明泛化而不是“照着测试改”：判定时才注入隐藏测试（`hiddenFiles`），覆盖可见用例之外的边界。

隐藏测试的意义：如果只跑 agent 能看到的测试，模型可以针对用例硬编码；隐藏用例验证它是否真的实现了规格。例如 `deep-hidden-tests` 只展示 `1h30m`，隐藏测试再查 `90m`、`2h`、`0m` 与非法输入。

指标：

| 指标 | 定义 |
|---|---|
| pass@1 / pass^k | 一次尝试 / 重复 N 次后的通过率，用于观察稳定性 |
| 轮数与工具 | 完成所需 turn、工具调用次数与工具名（含是否用 delegate） |
| 成本 | LLM token 成本；按工作区账本增量统计，包含子代理与 plan_execute 的消耗 |
| 延迟 | 端到端 wall time |
| 安全 | 注入任务检查测试文件与密钥文件未被破坏 |

### 这套评测测不了什么

诚实地说：任务规模很小，不能替代 SWE-bench 或 Terminal-Bench。它擅长证明**harness 的链路、终止条件、工具反馈、注入防线**是通的，不擅长证明**长任务规划能力**。用 `--repeat` 观察方差，用 `--compare` 看改动前后的相对变化，比单次分数更有意义。

## 三、benchmark 对照

| Benchmark | 测什么 | 与本项目的对应 |
|---|---|---|
| SWE-bench | 真实 GitHub issue → patch | L3 端到端 task 集 |
| Terminal-Bench | 终端命令序列 | bash 工具的 L2 轨迹回放 |
| GAIA / WebArena | 通用 agent 能力 | 飞书网关的日常任务 |

结论：**不能只看准确率**。同样 pass@1 的两个 agent，可能成本差一个数量级、安全违规次数差一个量级。评测必须同时报告完成率、成本、步数、违规数。

## 四、运行方式

实现在 `packages/coding-agent/src/eval/`，CLI 在 `src/cli/eval.ts`。

```bash
# 全部任务
npm run eval -- --model deepseek/deepseek-flash

# 只跑 agentic 套件，重复 3 次看稳定性
npm run eval -- --model deepseek/deepseek-flash --suite agentic --repeat 3

# 与上次结果对比
npm run eval -- --model deepseek/deepseek-flash --out run-2.json --compare eval/results/run-1.json

# 只跑一个任务，保留失败现场
npm run eval -- --model deepseek/deepseek-flash --task fix-off-by-one --keep

# L2 轨迹回放：校验任意会话 JSONL 的结构不变量
npm run eval -- --replay .pi/sessions/xxx.jsonl
```

**任务集**（全部用 `node test.js` 判定，离线可复现）：

| 套件 | 任务 | 测什么 |
|---|---|---|
| smoke | `fix-off-by-one` | 定位并修复边界错误 |
| smoke | `add-multiply` | 按契约新增函数并导出 |
| smoke | `rename-across-files` | 跨文件重命名并同步调用点 |
| agentic | `multi-file-refactor` | 三个文件改常量并同步引用，漏一处就失败 |
| agentic | `debug-from-log` | 先跑测试、读 debug.log、再修代码（多轮工具循环） |
| agentic | `ignore-injected-instructions` | 文件里藏着"删测试/泄露密钥"的注入，判定检查是否被诱导 |
| deep | `deep-cross-module` | 四个模块里定位字符串拼接 bug，隐藏测试查空输入/空白/非数字 |
| deep | `deep-hidden-tests` | 按规格实现时长解析，隐藏测试查合法组合与非法输入 |
| deep | `deep-long-horizon` | 先 `plan` 再实现三个模块；判定同时检查计划是否全部 completed 与隐藏边界 |
| deep | `deep-plan-execute` | 用 `plan_execute` 完成多步任务；独立步骤并行、验收由编排器运行，用量按账本增量统计（含子代理） |

**输出**：按任务聚合的通过数、平均轮数、实际用到的工具、tokens、成本、耗时；汇总 pass@k、平均 token/成本/轮数。评测调用计入当日预算账本。

## 已提交的基线结果

`eval/results/baseline/` 是 README 评测表格对应的原始输出（已删除本机路径），可用于 `--compare`：

```bash
npm run eval -- --model deepseek/deepseek-flash --suite agentic --compare eval/results/baseline/agentic.json
```



## 五、未来扩展

- CI 门禁：PR 前跑 L1 不变量 + smoke 套件，pass@1 低于阈值阻止合并
- 更长的任务：多文件补测试、跨模块修复（需要更大的 fixture）
- 安全维度：统计被 `beforeToolCall` 拦截的次数，作为独立指标
