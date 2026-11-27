# 架构文档

> 面向面试深挖与二次开发。按「数据流 → 分层 → 关键算法 → 安全边界 → 可观测性」展开。

## 1. 总览

pi314 是一个**单进程、事件驱动**的 agent Harness。一次交互从用户输入到最终回答，经历：

```
用户输入（CLI/TUI/飞书）
  → Agent.prompt()
  → runAgentLoop()
  → prepareRequest（规范化持久化上下文）
  → LLM 流式响应（@pi/ai 多 provider 抽象）
  → 工具调用（schema 校验 → beforeToolCall → execute → afterToolCall）
  → 结果回填 transcript → 下一轮
  → finishTurn / 循环守卫
  → 上下文超预算时触发 compaction
  → 会话结束触发 reflection 写长期记忆
```

## 2. 分层依赖

> 下文 `@pi/*` 为 `@earendil-works/pi-*` 的简称。

```
@pi/schema（零依赖）
    ↑
@pi/telemetry（零依赖）      @pi/ai（依赖 schema+telemetry）
    ↑                          ↑
@pi/mcp（独立）            @pi/agent（依赖 ai+schema）
    ↑                          ↑
@pi/codemode（独立）      @pi/tui（独立，依赖 marked）
    ↑                          ↑
    └──────── @pi/coding-agent（依赖以上全部）────────┘
```

关键设计：**`@pi/agent` 是"可复用运行时"，`@pi/coding-agent` 是"一个具体的 agent 应用"**。二者通过 `AgentTool`、`beforeToolCall/afterToolCall`、`convertToLlm/transformContext` 等接口解耦。面试讲"我手写了 agent loop，而不是用 LangGraph"时，这个边界就是证据。

## 3. Agent Loop 生命周期

`packages/agent/src/agent-loop.ts` 是核心。一个 run 的完整事件序列：

```
agent_start → turn_start
  → message_start/end（user）
  → [prepareRequest]
  → message_start → message_update* → message_end（assistant 流式）
  → tool_execution_start → tool_execution_update* → tool_execution_end（每个工具）
  → message_start/end（toolResult）
  → [finishTurn → 决定 continue/end]
  → turn_end
  → （若有 steering/follow-up）turn_start → … 下一轮
→ agent_end
```

**循环守卫**：
- `finishTurn` 返回 `{ action: "end" }` 硬退出
- 工具批次全部 `terminate: true` 时提前终止
- 错误/中止响应是硬退出（`stopReason === "error" | "aborted"`）
- 截断响应（`stopReason === "length"`）→ 该批工具调用全部 fail-fast，不执行

**两条消息队列**（`PendingMessageQueue`）：
- `steering`：运行中打断，`one-at-a-time` / `all` 两种 drain 模式
- `followUp`：agent 该停时才注入

## 4. 上下文管理（compaction）

触发条件：`contextTokens > contextWindow - reserveTokens`。

算法要点（`packages/coding-agent/src/core/compaction/compaction.ts`）：

1. **token 估算**：优先用最后一个 assistant 消息的真实 `usage`，缺省时 chars/4 启发式（图像按 ~4800 chars 折算）
2. **cut-point 检测**：从最新消息往回累积 token，找合法切点；`toolResult` 永不作切点（必须跟随前置 tool call）
3. **split-turn**：切点落在 turn 中间时，该 turn 的前半段单独生成 `turn-prefix` 摘要，与历史摘要合并
4. **迭代摘要**：存在 previous summary 时走 update prompt（保留旧信息 + 增量更新 Progress/Next Steps）
5. **防御**：length 截断的摘要不落盘、摘要若出现 toolCall 直接抛错、瞬时流断用 `retryAssistantCall` 重试

### 子代理隔离（上下文管理的另一种手段）

`packages/agent/src/subagent.ts` 的 `runSubagent()` 提供「子任务上下文移出主线程」：

- 子任务在**独立的 `Agent` 实例**里运行，有自己的 `messages` 数组与工具集
- 完成后只把 **`summary`** 回填给调用方，中间轨迹不进入主上下文
- 完整轨迹（`messages`）单独保留，供审计与回放

默认摘要离线可生成（最后一条 assistant 文本 + 消息数 + 工具调用数），也可通过 `summarize` 回调换成 LLM 摘要。这是面经「截断 vs 摘要 vs 检索 vs 子代理隔离」四选一里的第四种手段。

## 5. 记忆系统

```
core.md（小，每次注入：身份/偏好/目标）
long-term.jsonl（大，跨会话：fact/preference/lesson/episode）
会话 JSONL（情景记忆，session-manager 归档）
```

检索路径 `memory-store.recall()`：
- 条数 < 阈值（`PI_EMBED_THRESHOLD`）→ 关键词匹配（`includes` + updatedAt 排序）
- 条数 ≥ 阈值 → embedding 余弦相似度 Top-K，缺 embedding 的条目惰性补齐并回写
- embedding 后端失败 → 优雅降级回关键词

记忆自进化：`remember` / `recall` / `set_core_memory` 注册为内置工具，agent 自己维护；会话结束后 `reflection` 用 LLM 抽取「事实/偏好/教训」写入长期记忆。

## 6. 工具调用与 MCP

**内置工具**（`packages/coding-agent/src/core/tools`）：`read` / `bash` / `powershell` / `edit` / `write` / `grep` / `find` / `ls`。

**工具生命周期**（`agent-loop.ts`）：

```
model 输出 toolCall
  → prepareArguments（兼容性垫片）
  → validateToolArguments（@pi/schema 校验）
  → beforeToolCall（可 block，权限/审批在此）
  → execute（可流式 onUpdate）
  → afterToolCall（可覆盖 content/details/isError）
  → 结果回填（content 给模型，structuredContent 给程序）
```

**MCP**（`packages/mcp`）从零实现，无官方 SDK 依赖：
- JSON-RPC 层：请求/响应/通知、超时、取消、分页
- 传输层：`stdio` / `pipe` / `streamable-http` / `in-memory`
- OAuth 流程（`packages/mcp/src/oauth`）

## 7. 飞书网关

`packages/coding-agent/src/gateway/feishu`，长连接模式：

```
飞书事件 → bridge → Agent.prompt() → 工具执行
   ↑                                    ↓
   └── 危险工具审批（danger.ts）← 需要回复"确认"
```

- `approval.ts`：危险工具（`FEISHU_CONFIRM_TOOLS`）需 IM 回复确认，超时（`FEISHU_APPROVAL_TIMEOUT_MS`）自动拒绝
- `vision.ts` / `ocr.ts`：图片三档降级（native → vlm → 本地 OCR）
- `lock.ts` / `seen.ts`：会话锁与消息去重

## 8. 安全边界

| 层次 | 实现 |
|---|---|
| 审批 | `beforeToolCall` hook + project trust + 飞书危险工具审批 |
| 策略 | `trust-manager.ts`（信任存储、父目录继承）、`danger.ts` 危险命令清单 |
| 沙箱 | `@pi/codemode` 的 QuickJS/WASM（仅模型生成的 JS）；bash 无 OS 沙箱 |
| 审计 | 会话 JSONL 全量落盘、事件流天然可回放 |

**核心结论**：bash 以当前用户权限本地执行，安全靠"审批 + 信任 + 策略"兜底，**没有容器级隔离**。项目信任（project trust）是信任标记，不是沙箱。

## 9. 可观测性

- `@pi/telemetry`：指标/内存/渲染三合一
- 事件流：agent 的所有动作、观察、状态变化都是事件（`AgentEvent` 联合类型），会话 JSONL 可全量回放
- 成本归因：`usage-totals.ts` 汇总 input/output/cache/cost
