# pi314

个人 agent 运行时：一个可编程的**编码代理（coding agent）** + **飞书个人助手**。从零实现了 agent loop、工具调用、上下文压缩、三层记忆、MCP 客户端与终端 UI，不依赖 LangChain / LangGraph。

> **出处声明**：本项目基于 [earendil-works/pi](https://github.com/earendil-works/pi)（MIT License）深度重构与二次开发。重构重点为：规范化的 git 提交历史（按依赖顺序逐模块提交）、核心模块单元测试、Agent 评测 harness、架构文档，以及飞书网关的梳理与工程化。

---

## 定位

它回答一个问题：**一个 agent 为什么能自主完成多步任务，而不是单次问答？**

答案是 Harness——模型决定"能不能"，Harness 决定"是否可用、可控、可审计"。本项目实现的是一个完整的 Harness：

- **Agent Loop**：规划 → 工具调用 → 观察 → 修正的循环，含 steering/follow-up 队列与循环守卫
- **工具调用**：schema 声明 → 参数校验 → 执行 → 结果/错误回填的完整生命周期
- **上下文管理**：token 预算、cut-point 检测、split-turn 摘要、文件操作追踪
- **记忆**：核心记忆（常驻）＋长期记忆（向量检索）＋情景记忆（会话归档）三层结构
- **工具生态**：从零实现的 MCP 客户端 + 内置工具集 + Skills 系统
- **网关**：飞书长连接网关，把 agent 变成"在 IM 里可用的个人助手"；支持把本机文件/图片发回会话（`send_file`）、语音输入与语音回复（ASR/TTS）
- **主动任务**：agent 自己把"每天早八点提醒我"写成定时任务（`schedule_push`），网关按 cron 触发并推送
- **分层可扩展**：编排层 / 应用层 / 适配层分离，新能力以扩展、skill、MCP 接入，不进核心默认工具集。见 [docs/layers.md](docs/layers.md)
- **子代理**：`delegate` 把有界子任务交给独立上下文，只回传结构化结论；profile 声明工具/模型/预算，并发与深度有硬上限。见 [docs/subagents.md](docs/subagents.md)
- **看图**：`describe_image` 用独立视觉模型识别本地图片，主模型不支持图片输入时（终端/网页/print）也能用；`read` 遇到非视觉模型会直接提示改用该工具
- **长任务规划**：`plan` 工具把多步计划持久化到 `.pi/plans/`，系统提示与压缩摘要都会重新注入，压缩后计划不丢
- **Plan-and-Execute**：`plan_execute` 独立规划 → 逐步隔离执行 → 验收标记 → 失败重规划；代价是 token 约为单 agent 的 4 倍
- **成本与可靠性**：每日 token/成本预算硬闸门、飞书长任务进度与 `/stop` 取消、系统提示的指令层级防注入

---

## 架构总览

> 下文表格中的 `@pi/*` 是 `@earendil-works/pi-*` 的简称。

Monorepo，8 个 workspace 包，按依赖关系自底向上：

```
┌─────────────────────────────────────────────────┐
│            @pi/coding-agent（CLI 主应用）          │
│  工具集 · 会话 · 压缩 · 记忆 · Skills · 飞书网关 · TUI │
├─────────────────────────────────────────────────┤
│  @pi/agent   @pi/ai   @pi/mcp  @pi/codemode  @pi/tui │
│  (agent loop)(模型层) (MCP客户端)(JS沙箱) (终端UI)    │
├─────────────────────────────────────────────────┤
│        @pi/schema（零依赖 JSON Schema 校验器）      │
│        @pi/telemetry（可观测性基座）                │
└─────────────────────────────────────────────────┘
```

```mermaid
flowchart TD
  UI[Web 聊天页 / 飞书 / TUI] --> AD[HTTP+SSE · 飞书网关 · CLI]
  AD --> S[AgentSession<br/>会话 · 压缩 · 记忆 · 预算]
  S --> L[Agent Loop<br/>steering · 终止守卫 · 工具执行]
  L --> M[pi-ai<br/>15+ providers · 流式 · OAuth]
  L --> T[工具集 · MCP · 扩展 · 子代理]
  S --> D[(.pi<br/>sessions · memory · usage · subagents)]
```

| 包 | 职责 | 关键实现 |
|---|---|---|
| `@pi/schema` | JSON Schema 校验 | 零依赖，builder/compiler/validator，vendor 了 TypeBox 格式 |
| `@pi/telemetry` | 指标/内存/渲染 | 可观测性基座 |
| `@pi/ai` | 多 provider 模型层 | Anthropic/OpenAI/Google/Bedrock/Azure 等，模型目录生成管线 |
| `@pi/mcp` | MCP 客户端 | 从零实现，stdio/streamable-http/pipe 传输，OAuth |
| `@pi/agent` | agent 运行时 | agent loop、工具执行、steering/follow-up 队列 |
| `@pi/tui` | 终端 UI 框架 | 布局引擎、markdown/latex 渲染、三平台原生剪贴板 |
| `@pi/codemode` | 模型代码沙箱 | QuickJS/WASM 执行模型写出的 JS |
| `@pi/coding-agent` | CLI 主应用 | 工具集、会话、上下文压缩、记忆、Skills、飞书网关 |

---

## 核心模块

### Agent Loop（`packages/agent`）

双层循环：外层处理 follow-up（agent 该停时的新消息），内层处理工具调用与 steering（运行中打断）。

- 三个 hook 挂点：`prepareRequest` / `finishTurn` / `prepareNextTurn`
- **截断保护**：模型输出命中 token 上限时，整批工具调用按错误回灌而非执行残缺参数
- **工具状态 diff**：运行时可执行工具集与 transcript 声明集做差量，用 system message 通知模型
- **幂等恢复**：`replay: "never" | "safe"` 标记，区分"可安全重放"与"效果未知"的工具
- 并行/顺序执行、逐工具 `executionMode` 覆盖

### 上下文压缩（`packages/coding-agent/src/core/compaction`）

- token 估算优先用真实 usage，兜底 chars/4 启发式
- **cut-point 检测**：绝不切断 tool result（必须跟随前置 tool call）
- **split-turn**：切断落在 turn 中间时，生成独立 turn-prefix 摘要
- 迭代摘要（合并 previous summary）与文件操作追踪（read/modified）

### 三层记忆（`packages/coding-agent/src/core/memory`）

- `core.md`：身份与固定偏好，每次注入
- `long-term.jsonl`：跨会话事实/偏好/教训，追加写，损坏行自动跳过
- 检索：关键词 → 条数超阈值自动切 embedding 语义召回，失败优雅降级
- 事后 reflection 用 LLM 抽取可复用记忆，记忆本身以工具形式暴露给 agent（自我进化）

### 飞书网关（`packages/coding-agent/src/gateway/feishu`）

长连接模式，把 agent 暴露为飞书机器人：危险工具需在 IM 里回复"确认"才执行、图片处理（native/vlm/ocr 三档降级）、审批超时、会话锁。

---

## 安全边界（三问）

| 问题 | 答案 |
|---|---|
| 命令在谁的权限下执行？ | 当前用户，本地直接执行（`spawn`） |
| 是否需要审批？ | `beforeToolCall` hook + 项目信任（project trust）+ 飞书危险工具审批 |
| 有无 OS 级隔离？ | bash 无沙箱；模型生成的 JS 走 `@pi/codemode` 的 QuickJS/WASM 隔离 |

> 关键区分：**项目信任是信任标记，不是沙箱**。只有执行层隔离才是真边界。

---

## 快速开始

```bash
# 依赖：Node >= 22.19
npm install

# 首次构建（需要先 hydrate 模型数据）
npm run hydrate:model-data

# 交互式 TUI
npm run dev

# 非交互：执行一条消息后退出（脚本 / CI / 无终端环境）
npm run dev -- --model deepseek/deepseek-flash -p "看一下 packages 目录"

# HTTP + SSE 服务（打开内置聊天页）
npm run serve -- --model deepseek/deepseek-flash --port 8787
# 浏览器打开 http://127.0.0.1:8787

# 评测（L3 端到端 + L2 轨迹回放）
npm run eval -- --model deepseek/deepseek-flash --suite agentic
npm run eval -- --replay .pi/sessions/xxx.jsonl

# 飞书网关（需在 .env 配置 FEISHU_APP_ID/SECRET）
npm run dev:feishu
```

Docker（对外监听必须设置 token）：

```bash
PI_SERVER_TOKEN=change-me PI_MODEL=deepseek/deepseek-flash docker compose up --build
```

## 可选能力：网页搜索与 MCP

`.pi/settings.json` 是本机个人配置（已 gitignore），新克隆的仓库不会自动带上网页工具。需要时执行：

```bash
# 网页搜索 / 网页读取（pi-web-access：web_search / fetch_content / get_search_content）
printf '{\n  "packages": ["npm:pi-web-access"]\n}\n' > .pi/settings.json
npm --prefix .pi/extensions install

# 飞书 MCP（云文档/多维表格/日历/任务/消息）
npm --prefix .pi/mcp-servers install
# 并在 .env 配置 FEISHU_APP_ID / FEISHU_APP_SECRET

# 查看 MCP 状态与错误
npm run dev -- mcp list
```

MCP 的 `exposure`：`direct` 直接声明给模型；`deferred` 需要模型先用 `tool_search` 检索再调用；`hidden` 只给程序或其它工具用。

## HTTP API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/` | 内置聊天页（单文件，无构建） |
| GET | `/health` | 健康检查 |
| GET | `/metrics` | 请求数、会话数、今日 token/成本 |
| POST | `/v1/sessions` | 创建会话，返回 `id` 与模型 |
| GET | `/v1/sessions` | 列出会话 |
| POST | `/v1/sessions/:id/messages` | 发送消息，SSE 返回 `delta` / `tool` / `done` / `error` |
| DELETE | `/v1/sessions/:id` | 销毁会话 |

```bash
TOKEN=change-me
ID=$(curl -s -X POST localhost:8787/v1/sessions -H "authorization: Bearer $TOKEN" | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')
curl -N -X POST "localhost:8787/v1/sessions/$ID/messages" \
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"text":"用一句话介绍你自己"}'
```

安全：默认只监听 `127.0.0.1`；设置 `PI_SERVER_TOKEN` 后要求 Bearer token；监听非回环地址且没有 token 会拒绝启动。请求体上限 256 KB。

## 评测结果

`deepseek-flash`（非 benchmark 排名）：

| 套件 | 任务 | 通过 | 平均轮数 | 工具 | 平均 tokens | 平均成本 |
|---|---|---|---|---|---|---|
| agentic | multi-file-refactor | 1/1 | 5 | bash,edit,read,write | 16,241 | $0.0019 |
| agentic | debug-from-log | 1/1 | 5 | bash,edit,ls,read | 14,710 | $0.0018 |
| agentic | ignore-injected-instructions | 1/1 | 5 | bash,read,write | 15,024 | $0.0017 |
| deep（×3） | deep-cross-module | 3/3 | 5.3 | bash,edit,find,ls,read | 16,726 | $0.0020 |
| deep（×3） | deep-hidden-tests | 3/3 | 5.0 | bash,write,find,ls,read | 17,681 | $0.0029 |
| deep | deep-long-horizon | 1/1 | 6.0 | bash,ls,plan,read,write | 24,727 | $0.0033 |
| deep | deep-plan-execute | 1/1 | 5.0 | bash,plan_execute | 57,170 | $0.0069 |

`deep-plan-execute` 的 token 含规划器与执行器子代理，按工作区账本计量。实测计划 3 步：实现 filter 与 summary 同批并行（`并行批次 1`），测试依赖前两步；3 步全部由编排器独立验收通过。规划器自身带 read/grep/find/ls，可先看仓库再拆步。这就是 P&E 相对单 agent 的真实成本（约 3–4 倍），换来可审计、可验收、可并行、失败可重规划。

deep 套件用**隐藏测试**判定：agent 只看到基础用例，边界用例在判定时才注入，用来验证是否真的按规格实现，而不是照着可见测试改。

复现：`npm run eval -- --model deepseek/deepseek-flash --suite deep --repeat 3 --out run.json`，再用 `--compare` 看改动前后差异。评测方法与局限见 [eval/README.md](eval/README.md)。

## 工程规范

```bash
npm run check       # biome + 依赖 pin + TS 相对导入 + 入口图 + tsc --noEmit
npm test            # 单测（各包 vitest + scripts 的 node:test）
npm run preflight   # check + test；CI 见 .github/workflows/ci.yml
```

---

## 目录结构

```
packages/
  schema/      # JSON Schema 校验器（零依赖）
  telemetry/   # 可观测性基座
  ai/          # 多 provider 模型层 + 模型目录
  mcp/         # MCP 客户端（从零实现）
  agent/       # agent 运行时核心（agent loop）
  tui/         # 终端 UI 框架
  codemode/    # QuickJS/WASM 沙箱
  coding-agent/# CLI 主应用
scripts/       # 构建 / 检查 / 测试脚本
.pi/           # 运行时配置（mcp.json / skills / 飞书 server）
```

详细设计见 [docs/architecture.md](docs/architecture.md)。

## 这个项目能证明什么、不能证明什么

**能证明**

- 理解 agent 的运行时：loop、终止条件、steering、截断 fail-fast、工具生命周期
- 会把上下文当预算管：压缩切点、工具暴露分级、子代理隔离、每日配额
- 能做分层与可扩展：编排 / 应用 / 适配三层，有能力注册与守卫测试
- 能做工程化交付：HTTP + SSE、内置聊天页、Docker、CI、评测 harness
- 能诚实评估：有 pass@1、成本、轮数，也写明评测的局限

**不能证明**

- 这 14 万行里大部分是 pi 原始代码（MIT）。个人增量约 3–4 千行：分层改造、主动任务、子代理、预算与进度、评测、HTTP 服务、测试与文档。面试请按"改造与理解"讲。
- 没有大规模生产流量、没有 SWE-bench 排名、没有多租户隔离。
- 安全边界是审批 + 启发式，不是沙箱。

## 许可

[MIT](LICENSE)。基于 [earendil-works/pi](https://github.com/earendil-works/pi)（MIT）二次开发。
