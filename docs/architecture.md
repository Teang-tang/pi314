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

包与包之间是「基础库 → 运行时 → 应用」的依赖。**应用内部的纵向分层**（编排层 / 应用层 / 适配层）与新增能力的接入规则见 [layers.md](layers.md)：编排层不感知具体能力，新能力通过扩展、skill 或 MCP 接入。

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

## 7.1 主动任务（自然语言定时推送）

网关默认只被动响应。要支持"你说什么时候提醒，它就记下来并执行"，新增了一条完整的自进化链路：

```
用户在飞书说「每天早八点提醒我今天的日程」
  → agent 调 schedule_push（把自然语言换算成 cron）
  → 写入 .pi/proactive.json
  → ProactiveScheduler 每 30s 检查一次
  → 命中时通过 bridge.submit() 把任务包装成一个用户轮次
  → agent 正常执行并把结果发回原会话
```

设计要点：

| 机制 | 位置 | 说明 |
|---|---|---|
| cron 解析 | `extensions/proactive/cron.ts` | 零依赖 5 字段实现，支持步长、区间、列表；日与周同时受限取"或" |
| 持久化 | `extensions/proactive/store.ts` | `.pi/proactive.json`，损坏时报可读错误而不是静默清空 |
| 调度 | `extensions/proactive/scheduler.ts` | 同分钟去重、一次性任务触发后自动停用、单任务失败不影响其它任务 |
| 工具 | `extensions/proactive/tools.ts` | `schedule_push` / `list_pushes` / `cancel_push`，模型负责把"每天早八点"换算成 cron |
| 执行方式 | `mode: workflow / agent` | 固定提醒走 workflow（零 LLM）；需要推理才走 agent，且在干净会话里执行、只回传结果 |
| 网关接线 | `gateway/feishu/index.ts` | 默认发往最近的飞书会话，可用 `FEISHU_PROACTIVE_CHAT_ID` 指定 |

这也回答了面试里"agent 如何自进化"的一个具体例子：**能力不是硬编码在代码里，而是 agent 通过工具把自己的运行时配置写下来，再由 Harness 执行。**

## 7.2 飞书消息形态

长回复不再是一条 3000 字的长消息。[messages.ts](../packages/coding-agent/src/gateway/feishu/messages.ts) 的 `splitChatText` 按"空行 → 句子"分段，每段不超过 500 字，一条一段发出；代码块整体保留、不在内部切开；超过 10 段时把尾部合并，避免刷屏。

## 7.3 子代理

`delegate` 是编排层能力，主 agent 自己判断何时委派。子代理在独立 `Agent` 中运行，只把结构化结论带回主上下文；能力边界（工具白名单、模型、maxTurns、fresh/fork）由 `.pi/agents/*.md` 声明。并发上限 3、超时 120s、深度固定 1，写操作继承主会话审批门。完整设计见 [subagents.md](subagents.md)。

## 7.4 成本预算与长任务交互

- **账本**：每轮结束把 assistant usage 写入 `.pi/usage/YYYY-MM-DD.json`；读改写加锁、原子替换；子代理用量计入同一账本。
- **闸门**：发请求前检查当日预算，超限直接拒绝；每轮工具循环结束时再检查一次，超限返回 `{action:"end"}` 停止本次 run。参数：`PI_DAILY_TOKEN_BUDGET` / `PI_DAILY_COST_BUDGET`。
- **进度**：飞书任务超过 2.5 秒先回「收到，正在处理…」，之后按 3 秒节流推送当前工具、压缩或重试状态，最多 6 条。
- **取消**：`/stop` 或「停止」调用 `session.abort()`，同时拒绝待确认操作。
- **指令层级**：系统提示新增 `trust` 段，声明工具输出/网页/MCP 返回是数据而非指令。

## 7.45 长任务规划

反应式 loop 的天然缺陷是"只记得下一步"。本项目用一个持久化计划锚点补上：

1. `plan` 工具把步骤与状态写入 `.pi/plans/<sessionId>.json`（覆盖式更新、原子写）
2. 构建系统提示时读取计划，作为 `<plan>` 段注入
3. 压缩时把计划带进摘要指令，要求原样保留在 Progress/Next Steps
4. 评测 `deep-long-horizon` 检查计划是否被使用且全部标记 completed，再验证代码

这不是把规划"写进提示词"，而是把计划变成可持久化、可重新注入的状态。

### ReAct 与 Plan-and-Execute 的分工

默认 loop 仍是 ReAct：每轮由模型决定下一步。`plan` 是它的状态锚点，控制权不变。真正的 P&E 由 `plan_execute` 工具提供：

```
规划器（带 read/grep/find/ls 的子代理，可先看仓库） → 3–8 步，每步带验收命令与 dependsOn
  → 按依赖计算就绪步骤；独立步骤并行（默认上限 3），有依赖的等前置完成
  → 执行器（隔离上下文，只做当前步骤）
  → 编排器用同一套 bash 工具独立运行验收命令（走参数校验与审批门）
  → 通过 → 标记完成；失败 → 带分类证据重新规划剩余步骤（上限 2 次）
  → 全部完成或预算耗尽后返回结构化摘要
```

并行证据：一次真实运行的 3 步计划里，"实现 filter"与"实现 summary"声明 `dependsOn: []` 同批并行（`并行批次 1`），"跑测试"依赖前两步完成后才执行；3 步由编排器独立验收通过。

控制流的确定性测试：注入脚本化的规划器/执行器/验收结果，断言"首次失败 → 重规划 1 次 → 第二阶段通过、verified=1、计划文件无重复"，不依赖模型随机性。

验收不采信执行器自报：编排器通过 `runToolCall` 调用 bash 工具运行验收命令，按退出码与输出分类（`command_not_found` / `timeout` / `assertion` / `nonzero_exit` / `blocked`）。没有验收命令的步骤会明确标记为"未独立验证"，结果里给出 `verified` / `unverified` 计数。重规划器拿到的是分类后的证据，不是一句"失败了"。

成本与取舍：一个 3 步任务的实测消耗约 **6–7 万 tokens / $0.008–0.011**，是单 agent 视角的 4 倍多（规划器 + 执行器）。换来的是每步可独立验收、失败可重规划、过程可审计。简单任务不该用，工具描述里写明了适用边界。

## 7.5 会话可靠性与保留

- **单写者锁**：每个会话文件配 `${file}.writer`（PID）。第二个进程打开同一会话会直接报错；进程崩溃后按 PID 存活检测自动接管。
- **保留策略**：保留最近 `PI_SESSION_KEEP`（默认 200）个会话，且只清理超过 `PI_SESSION_MAX_AGE_DAYS`（默认 30 天）的；`PI_SESSION_RETENTION=0` 关闭。当前会话永远受保护。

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
