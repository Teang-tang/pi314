# 子代理：设计、触发与成本

> 目标：让 agent 自己判断何时把有界子任务交给独立上下文，并且这件事可控、可审计、成本可预期。

## 一、为什么是 agent-as-tool，不是 handoff

业界有两种子代理形态：

| | Handoff（交接） | Agent-as-tool（工具化） |
|---|---|---|
| 上下文 | 子代理继承完整对话 | 子代理全新上下文，只拿任务简报 |
| 控制权 | 交给子代理，它直接回答用户 | 主 agent 保持控制，只取回结果 |
| 适用 | 专家接管、分流 | 有界子任务、聚合多个结果 |

本项目选 **agent-as-tool**：主 agent 始终持有最终回答的控制权，子代理只做一个有界动作。这样上下文隔离与成本控制都能成立。

## 二、触发：什么时候该用

`delegate` 是常驻工具，模型根据描述自行判断。三个准入条件应同时成立：

1. **任务可拆分**：子任务能独立完成，不依赖主对话里的逐步结果
2. **上下文装不下**：大量文件/搜索结果只需要结论，中间过程会污染主上下文
3. **价值高于成本**：子代理 token 通常是普通对话的 3–15 倍

不该用的场景（写进工具描述，作为反例）：

- 简单问题：直接做更快
- 需要修改文件：除非 profile 明确允许写工具
- 任务之间强依赖，必须逐步查看每一步结果
- 低价值探索

## 三、Profile：能力与预算的声明

内置两个只读 profile：`explore`、`reviewer`。项目可在 `.pi/agents/*.md` 覆盖或新增：

```markdown
---
name: security-reviewer
description: 只读安全审查，找权限、注入、密钥泄露问题
tools: read, grep, find, ls
model: anthropic/claude-sonnet-4-6
maxTurns: 15
context: fresh
---
你是只读安全审查子代理……
```

| 字段 | 说明 | 默认 |
|---|---|---|
| `name` | 小写字母/数字/连字符 | 文件名 |
| `description` | 模型选择依据，必填 | — |
| `tools` | 白名单，未知名字忽略 | `read, grep, find, ls` |
| `model` | `provider/model`，覆盖主模型 | 跟随主 agent |
| `maxTurns` | 单任务轮数上限（上限 30） | 12 |
| `context` | `fresh` 或 `fork` | `fresh` |

## 四、预算与并发

| 限制 | 默认 | 可配置 |
|---|---|---|
| 单任务轮数 | profile `maxTurns`，硬上限 30 | profile |
| 单任务超时 | 120s | `PI_SUBAGENT_TIMEOUT_MS` |
| 并行子代理 | 3（硬上限 6） | `PI_MAX_CONCURRENT_SUBAGENTS` |
| 委派深度 | 1（子代理工具集不含 `delegate`） | 固定 |

Anthropic 的生产经验：3–5 个并行 worker 最优，上限 6；简单问题开出大量子代理是典型翻车方式，所以并发上限在代码里强制，不靠提示词。

## 五、上下文与结果契约

- 默认 `fresh`：子代理只拿到 `task` 简报，必须自包含
- `fork`：继承主对话，但超过模型窗口 60% 直接拒绝，避免把"隔离"变成"复制"
- 子代理输出格式固定：结论 → 证据（path:line）→ 未确认项
- 父代理拿到的是**原始结论**，不是父代理的二次转述，避免"传话游戏"导致的信息衰减（LangGraph 实践中该问题会让效果下降约 50%）

工具返回 `structuredContent`：`agent / model / summary / turns / toolCalls / durationMs / stopReason / tracePath`，程序侧可直接消费。

## 六、权限

- 默认只读：没有写工具的子代理不会污染工作区
- 若 profile 显式放开 `bash/edit/write`，子代理的工具调用会**继承主会话的 `beforeToolCall` 审批门**，飞书里仍需要确认，不能绕过
- 子代理永远拿不到 `delegate` 自身，深度固定为 1

## 七、可观测性

每次委派写一份轨迹：`.pi/subagents/<uuid>.jsonl`

```
{"type":"meta","agent":"explore","model":"...","task":"...","turns":3,"toolCalls":7,"usage":{...},"stopReason":"stop"}
{"type":"message","message":{...}}
...
```

轨迹只追加一次、原子写；文件按需归档，默认被 gitignore。工具结果里同时带 `tracePath`，出错时可以直接回查。

## 八、成本参考

| 形态 | 相对普通对话 token |
|---|---|
| 单 agent | 约 4 倍 |
| 多 agent（3–5 worker） | 约 15 倍 |

实践结论：强 orchestrator + 便宜 worker，可在约 96% 的质量下把成本降到约 46%。所以 `delegate` 允许每次调用覆盖 `model`：搜索、抄录、格式转换用便宜模型，需要判断才用强模型。

## 九、失败模式与对策

| 失败模式 | 对策 |
|---|---|
| 简单问题也委派 | 工具描述写反例；并发上限；maxTurns 限制 |
| 子任务边界重叠、重复劳动 | 简报必须写清范围与不做什么 |
| worker 过度研究 | maxTurns + 结果契约要求先给结论 |
| 父代理二次转述丢信息 | 返回原始结论 + 结构化字段 |
| 成本失控 | 并发上限 3、单任务超时、模型覆盖 |
| 子代理绕过审批 | 继承主会话 `beforeToolCall` |
| 任务卡死 | 超时中止并标记 `timedOut` |

## 十、来源

- [Claude Code 自定义子代理](https://code.claude.com/docs/en/sub-agents)
- [Anthropic: How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)
- [OpenAI Agents SDK: Orchestration and handoffs](https://developers.openai.com/api/docs/guides/agents/orchestration)
- [AgentPatterns: Agent as Tool vs Handoff](https://agentpatterns.ai/patterns/agent-design/agent-as-tool-vs-handoff/)
