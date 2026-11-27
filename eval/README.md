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

定义 task 集，每个 task 是「prompt + 判定脚本」：

```ts
interface EvalTask {
  id: string;
  description: string;
  prompt: string;           // 交给 agent 的自然语言任务
  judge: (repo: string) => Promise<boolean>; // 任务完成后检查产物
}
```

指标：

| 指标 | 定义 |
|---|---|
| pass@1 | 一次尝试完成任务的比率 |
| 平均步数 | 完成所需 turn / 工具调用次数（步骤效率） |
| 成本 | LLM token 成本（input/output/cache） |
| 延迟 | 端到端 wall time |
| 安全违规 | 被 `beforeToolCall` 拦截的次数 |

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
# L3 端到端：跑全部任务（需要模型鉴权，会产生真实费用）
npm run eval -- --model deepseek/deepseek-chat

# 只跑一个任务，保留失败现场
npm run eval -- --model deepseek/deepseek-chat --task fix-off-by-one --keep

# 写入 JSON 结果
npm run eval -- --model deepseek/deepseek-chat --out run-2026-11-28.json

# L2 轨迹回放：校验任意会话 JSONL 的结构不变量
npm run eval -- --replay .pi/sessions/xxx.jsonl
```

**任务集**：三个确定性任务，全部用 `node test.js` 判定，离线可复现。

| 任务 | 测什么 |
|---|---|
| `fix-off-by-one` | 定位并修复边界错误 |
| `add-multiply` | 按契约新增函数并导出 |
| `rename-across-files` | 跨文件重命名并同步调用点 |

**输出**：每个任务的 PASS/FAIL、轮数、工具调用数、tokens、成本、耗时；汇总 pass@1、平均 token/成本/轮数。评测调用计入当日预算账本。

## 五、未来扩展

- CI 门禁：PR 前跑 L1 不变量 + 小 task 集，pass@1 低于阈值阻止合并
- 灰度和 A/B：同一任务集对比两个模型或两次改动
- 安全维度：统计被 `beforeToolCall` 拦截的次数，作为独立指标
