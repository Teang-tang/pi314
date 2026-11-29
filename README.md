# pi314

[![ci](https://github.com/Teang-tang/pi314/actions/workflows/ci.yml/badge.svg)](https://github.com/Teang-tang/pi314/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22.19-brightgreen)](package.json)

个人 agent 运行时：**编码代理** + **飞书个人助手**。8 包 monorepo，在上游 pi 的基础上重构 agent loop、工具调用、上下文压缩、三层记忆、MCP 客户端与 TUI，不依赖 LangChain / LangGraph。

**核心问题**：LLM 是无状态单次问答；真实任务需要多步执行、失败自纠、跨会话记忆与可控成本。差距在 Harness，不在模型。

**一分钟版**

- 做了什么：在上游 15 万行代码上改 38 个文件、新增 48 个源码文件，重点补运行时护栏、记忆、飞书网关、评测与 CI
- 最难的三个点：压缩切点不切断 tool 配对、工具声明与运行时的 diff、多模态网关的降级链
- 怎么验证：`npm run demo`（无 key）、`npm test`、`eval/results/baseline/` 的脱敏结果

**项目状态**

| 项 | 值 |
|---|---|
| 版本 | 0.0.3（仓库快照，不发布 npm） |
| 状态 | 个人项目，单用户本地优先；非生产级多租户 |
| 运行环境 | Node >= 22.19；Windows / macOS / Linux |
| 数据 | 本地 `.pi/`，已 gitignore |
| 许可 | MIT（基于 pi） |

> 基于 [earendil-works/pi](https://github.com/earendil-works/pi)（MIT）深度重构。基线、增删清单见 [docs/upstream.md](docs/upstream.md)。

## 导读

| 目标 | 阅读路径 | 时间 |
|---|---|---|
| 直接用 | [你能得到什么体验](#一你能得到什么体验) → [快速开始](#快速开始) | 3 分钟 |
| 评估工程能力 | [工程文档](#二工程文档) → [源码研读](#三源码研读与改造) → [技术选型](#四技术选型) | 10 分钟 |
| 只看实现 | [核心代码地图](#核心代码地图) → [关键实现](#关键实现) → [附录](#附录源码研读笔记) | 5 分钟 |

[架构](#架构总览) · [可选能力](#可选能力) · [HTTP API](#http-api) · [评测](#评测结果) · [工程规范](#工程规范) · [能证明与不能证明](#能证明与不能证明)

## 一、你能得到什么体验

**终端**：`npm run dev`。

```text
你：这个测试为什么挂？
它：跑测试 → 读日志 → 打开源码 → 定位边界 → 改 → 再跑 → 通过
```

读代码、改文件、跑命令、失败自纠；长任务先落 `plan`，上下文快满自动压缩。

**飞书**：`npm run dev:feishu`。

```text
你：每天早八点提醒我今天的日程
它：已创建定时任务（cron: 0 8 * * *）
```

- 日程、待办、笔记、提醒、信息查询
- 发语音 → 转写；回复可按原样用语音回（`mirror`）
- 发图片 → 主模型能看就看，否则视觉模型描述，再不行本地 OCR
- `send_file` 发本机文件；需确认，图片 ≤10MB、其它 ≤30MB
- 危险命令和发文件需 IM 回复"确认"；长任务推进度；`/stop` 取消

**浏览器**：`npm run serve` 打开 `http://127.0.0.1:8787`，流式输出、工具 chip、用量。

| 你关心 | 做法 |
|---|---|
| 乱花钱 | 每日 token / 成本硬闸门 |
| 乱执行 | `beforeToolCall` + 项目信任 + 飞书确认 |
| 数据在哪 | 本地 `.pi/`，已 gitignore |
| 能否追查 | 事件流 JSONL 可回放 |
| 换模型 | Anthropic / OpenAI / Google / Bedrock / Azure / DeepSeek 等 |

**产品判断**

| 场景 | 选择 | 为什么 |
|---|---|---|
| 飞书长回复 | 拆成 ≤500 字多条，代码块不切 | IM 里长文难读；代码切开就无法复制 |
| 语音回复 | 长文只念摘要 | 听 180 字以上很累；全文仍以文字发出 |
| 危险操作 | 超时 / 新请求默认拒绝 | 失败方向要关闭，而不是放行 |
| bash 审批 | 只问危险模式 | 每条都问会产生确认疲劳，最后用户无脑确认 |
| 进度推送 | 2.5s 后才回、3s 节流 | 太快刷屏，太慢以为卡死 |
| 图片 | 四档降级 | 不同模型能力不同，不能要求用户换模型 |
| 数据 | 本地 `.pi/` | 个人助手默认不该上传会话 |

```bash
npm install
npm run demo     # 无 API key
npm run dev      # 需要模型密钥，见 .env.example
```

## 二、工程文档

看五件事：循环怎么停、上下文怎么省、历史怎么查、记忆怎么留、外部世界怎么接。

### 1. Agent Loop

`agent-loop.ts`：双层循环（外层 follow-up，内层 steering）+ 三个 hook（`prepareRequest` / `finishTurn` / `prepareNextTurn`）。四个护栏：

- 截断 fail-fast：`stopReason === "length"` 时整批工具调用按错误回灌
- `maxTurns` 硬上限
- 工具状态 diff：运行时工具集与 transcript 声明集做差量
- `replay: "never" | "safe"` 区分可安全重放

默认 ReAct；需要确定性时用 `plan_execute`。

### 2. 上下文管理

`core/compaction/`：token 优先用真实 usage，缺省 chars/4（图像按 ~4800 chars）。

- cut-point：从最新往回累积，`toolResult` 永不作为切点
- split-turn：切在 turn 中间时，前半段单独生成 turn-prefix 摘要再合并
- 迭代摘要：保留旧 summary，增量更新 Progress / Next Steps
- 文件操作追踪；length 截断的摘要不落盘；摘要若调工具直接抛错
- 计划不丢：压缩摘要带上 `plan`，压缩后重新注入

取舍：摘要天然有损，用计划持久化、记忆召回、子代理隔离对冲。

### 3. 历史管理

所有动作都是 `AgentEvent`，会话是 JSONL 事件日志；`SessionProjection` 派生上下文，支持压缩、上下文编辑、分支摘要。

- 单写者锁：`${file}.writer`（PID），崩溃后按 PID 存活接管
- 保留：最近 N 个 + 超过 M 天（`PI_SESSION_KEEP` / `PI_SESSION_MAX_AGE_DAYS`）
- 回放：`npm run eval -- --replay <session.jsonl>` 校验结构不变量

取舍：全量落盘换可审计，体积靠 retention；JSONL 牺牲查询效率换追加写。

### 4. 记忆管理

| 层 | 存储 | 注入 |
|---|---|---|
| 核心 | `.pi/memory/core.md` | 每次请求 |
| 长期 | `.pi/memory/long-term.jsonl` | 按需召回 |
| 情景 | 会话 JSONL | 归档 |

- 条数 < 50 用关键词；超过切 embedding 余弦 Top-K；接口失败退回关键词
- 向量旁路 `.bin` + 索引，`remember()` 只重写纯文本
- `remember` / `recall` / `set_core_memory` 是工具；会话结束 `reflection` 用 LLM 抽取事实 / 偏好 / 教训

取舍：核心记忆必须小；大段事实走长期记忆。

### 5. 网关

`gateway/feishu/`：长连接；事件 → bridge → `Agent.prompt()` → 工具 → 回复。

- 审批：只有 `FEISHU_CONFIRM_TOOLS` 中的工具会问；bash / powershell 只在命中危险模式时问，send_file 等非 shell 工具每次问
- 图片：`native` / `auto` / `vlm` / `ocr`；`auto` 看模型是否声明 `input: image`；vlm 失败降级 tesseract
- 语音：opus → ASR（SenseVoice）；拒绝 opus 且有 ffmpeg 时转 mp3；回复 `off` / `mirror` / `always`，TTS opus 48k；长回复念摘要（>180 字），失败截断但全文仍发
- 文件：`send_file` 绑定当前 `chatId`，默认确认；路径绝对 / 相对 / `~`；空文件拒绝；图片 10MB、文件 30MB
- 消息分片 ≤500 字，代码块不切；会话锁与去重
- 主动任务：`schedule_push` 写 `.pi/proactive.json`，调度器每 30s 检查；固定提醒走零 LLM 的 workflow
- 进度与取消：>2.5s 回"处理中"，3s 节流；`/stop` 调 `session.abort()`

取舍：审批是启发式，不是沙箱；真正隔离只有 codemode 的 QuickJS/WASM。

### 6. 工具生态

- 生命周期：`prepareArguments` → schema 校验 → `beforeToolCall` → execute（可流式）→ `afterToolCall` → 回填
- MCP 从零实现：JSON-RPC、stdio / pipe / streamable-http / in-memory、超时 / 取消 / 分页 / OAuth；`exposure` 分 `direct` / `deferred` / `hidden`
- Skills 按需加载；子代理 `delegate` 独立上下文，只回传结论（并发 3、超时 120s、深度 1）
- `plan` 持久化；`plan_execute`：拆步（验收命令 + `dependsOn`）→ DAG 并行 → 编排器独立验收 → 失败带分类证据重规划（上限 2 次），token 约 4 倍

### 7. 可靠性与成本

原子写（temp + fsync + rename）+ 跨进程锁；用量账本 `.pi/usage/YYYY-MM-DD.json`；每日预算硬闸门；会话默认保留 200 个 / 30 天。

### 8. 安全边界

| 问题 | 答案 |
|---|---|
| 命令在谁的权限下执行？ | 当前用户，本地直接执行（`spawn`） |
| 是否需要审批？ | `beforeToolCall` + 项目信任 + 飞书危险工具审批 |
| 有无 OS 级隔离？ | bash 无沙箱；模型生成的 JS 走 QuickJS/WASM |

> **项目信任是信任标记，不是沙箱**。细节见 [SECURITY.md](SECURITY.md)。

飞书里执行危险命令、发文件等不可逆操作前，会按确认名单要求确认；超时或新请求默认拒绝。

### 9. 评测

- L1 单元不变量：loop / compaction / memory / mcp / schema
- L2 轨迹回放：会话 JSONL 的事件序列不变量
- L3 端到端：`smoke` / `agentic` / `deep`；`deep` 用**隐藏测试**，防止照着可见用例硬编码

指标同时报告 pass@1 / pass^k、轮数、工具、token、成本、耗时。详见 [eval/README.md](eval/README.md)。

## 三、源码研读与改造

按依赖顺序读完上游 8 个包，重点拆五条主线：

1. **消息边界**：`AgentMessage`（运行时）与 provider `Message`（网络）只在 `convertToLlm` 转换；会话可带 `bashExecution`、`compactionSummary`
2. **事件流**：`AgentEvent` 是唯一事实来源，projection 派生上下文
3. **压缩不变量**：`toolResult` 不切；split-turn；摘要可合并
4. **工具声明 diff**：运行时工具集与 transcript 声明做差量，工具集可动态变化且回放自洽
5. **模型目录是生成物**：`catalog/generate.ts` → `.models.ts` + `data/*.json`；`build` 联网，`build:offline` 不联网

三类改造：运行时能力（`maxTurns` / 子代理 / `plan` / P&E / 预算）；产品化（飞书 / 主动任务 / HTTP+SSE / Docker）；工程化（三层记忆 / 评测 / CI / 原子写 / 文档）。

**证据**：对基线 `45a3cb6067` 的 602 个源文件做 blob SHA 比对：**515 一致、38 修改、48 新增**；38 个修改集中在六类；上游 660 个测试里补回 `packages/schema` 的 8 个（含官方套件）。

## 四、技术选型

原则：控制流必须可见；单用户本地优先；核心依赖越少越好；每个选择都写代价。标「上游」是 pi 原有选择，标「本次」是我新增的决定。

### 为什么以 pi 为起点

| 备选 | 为什么不选 | pi 的优势 |
|---|---|---|
| 从零实现 | provider 怪癖、模型目录、TUI、压缩要重写很久；信号变成"重造轮子" | 已是完整 harness：loop、compaction、session projection、catalog、MCP、TUI、codemode |
| LangChain / LangGraph | 把要展示和修改的 loop/state 藏在抽象后面；依赖升级可能悄悄改行为 | 控制流可见、可直接改；MIT；TS monorepo；分层清晰 |
| Python 系 agent（Aider / OpenHands / SWE-agent） | 栈不同、产品形态重、嵌飞书和复用 TUI 成本高 | 同语言、可复用组件、容易产品化 |
| Claude Code SDK 等闭源 harness | 只能调用，改不了内部 | 全部源码可读、可改、可验证 |

代价：继承 15 万行、要跟上游漂移、必须证明增量。对应 [docs/upstream.md](docs/upstream.md) 的 SHA 基线、补充测试与评测。

### 具体决策

| 决策 | 选择 | 备选 | 为什么 | 代价 | 来源 |
|---|---|---|---|---|---|
| Agent loop | 手写双层循环 | LangGraph / Agents SDK | 终止、steering、截断、工具生命周期必须可见可改 | 自己维护循环语义 | 上游 + 本次 |
| 语言 | TypeScript / Node | Python | 8 包同语言；类型从 schema 贯穿到运行时 | 原生剪贴板 / 沙箱要适配 | 上游 |
| 会话存储 | JSONL 事件 + projection | SQLite / Postgres | 追加写、可读、可回放；压缩/编辑/分支都是追加事件 | 查询靠扫描 | 上游 |
| 记忆检索 | 关键词 → embedding + 旁路 bin | 向量数据库 | 规模小；无服务依赖；失败可降级 | 大规模检索不如专用库 | 本次 |
| Schema | 零依赖、编译成闭包 | ajv / zod | 热路径；不用 eval；错误信息可控 | 自己维护 conformance | 上游 |
| MCP | 从零实现 | 官方 SDK | 只需协议子集；传输/exposure 可定制 | 要跟协议演进 | 上游 |
| JS 沙箱 | QuickJS/WASM | Docker / isolated-vm / `vm` | 能力隔离、启动快、无容器依赖 | 不是 OS 级隔离 | 上游 |
| HTTP 服务 | `node:http` + SSE | Express / Hono / Fastify | 只有 7 个端点，无中间件需求 | 路由与校验自己写 | 本次 |
| 飞书接入 | 长连接 | Webhook | 无需公网回调/TLS，NAT 后可用 | 单进程长连接 | 本次 |
| TUI | 自研差分渲染 | Ink / blessed | 只重绘变化单元格；原生剪贴板 | 维护成本 | 上游 |
| 默认控制流 | ReAct | plan-first | 简单任务不付规划成本 | 长任务靠 `plan` 锚点 | 上游 + 本次 |
| 子代理 | 独立上下文 | 单上下文 | 只回传结论，不污染主上下文 | 摘要损失、额外 token | 本次 |
| 状态写入 | 原子写 + 跨进程锁 | 数据库事务 | 无 DB；崩溃不写坏；多进程安全 | 自己处理 stale lock | 本次 |

**主动放弃**：多租户 / SSO、Webhook 公网入口、向量数据库 / ORM、bash 容器沙箱（用审批 + 信任 + 审计替代，见 [SECURITY.md](SECURITY.md)）、npm 发布流程、前端框架。

---

## 架构总览

> `@pi/*` 是 `@earendil-works/pi-*` 的简称。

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

设计见 [docs/architecture.md](docs/architecture.md)、[docs/layers.md](docs/layers.md)、[docs/subagents.md](docs/subagents.md)。

## 核心代码地图

只列"读代码时真正要记住的位置"。

```text
packages/agent/src        agent-loop（双层循环/守卫/工具 diff）、agent、subagent、proxy、types
packages/ai/src           api/（provider 实现）、providers/（工厂 + 生成目录）、auth/、utils/、compat、catalog/
packages/mcp/src          protocol/、transports/、oauth/、client
packages/coding-agent/src core/（session/compaction/memory/tools/extensions）、gateway/feishu/、
                          extensions/（proactive/vision/codemode/mcp/tool-search）、server/、modes/interactive/、eval/、cli/
packages/schema/src       compiler/validator/checks、builders/types、coerce/resolver/explain、formats/、typebox-static
packages/tui/src          layout/terminal/tui、components/、keys/keybindings/autocomplete、latex/oklab/terminal-image
packages/codemode/src     runtime/、wasm/portable/cloudflare、identifier/source/declarations
packages/telemetry/src    metrics/memory/render/noop
scripts/  docs/  eval/  .pi/
```

## 关键实现

只挑五处能体现 agent 工程判断的代码。语音、文件、审批、cron 见网关章节。

### 1. 循环守卫：能自主，但不能无限循环

必须在**下一次请求模型之前**就停，而不是等结果回来再判断。

`packages/agent/src/agent-loop.ts`：

```ts
// 内层：达到上限时停止请求模型
if (config.maxTurns !== undefined && turnCount >= config.maxTurns) {
	hasMoreToolCalls = false;
	pendingMessages = [];
	break;
}

// 外层：达到上限后结束 run，不再消费 follow-up
if (config.maxTurns !== undefined && turnCount >= config.maxTurns) {
	break;
}
```

### 2. 记忆检索：小规模不算向量，失败就降级

关键词够用时不产生 embedding 成本；过阈值才切语义召回；接口失败退回关键词。

`packages/coding-agent/src/core/memory/memory-store.ts`：

```ts
export async function recall(keyword: string): Promise<RecallResult> {
	const entries = readLongTerm();
	if (entries.length < EMBED_THRESHOLD) return { entries: keywordRecall(entries, keyword), mode: "keyword" };

	const queryEmbedding = await embed(keyword);
	if (!queryEmbedding) return { entries: keywordRecall(entries, keyword), mode: "keyword" };

	const vectors = await ensureEmbeddings(entries);
	const query = new Float32Array(queryEmbedding);
	const matches = entries
		.map((entry) => {
			const vector = vectors.get(entry.id);
			return { entry, score: vector ? cosineSimilarity(query, vector) : 0 };
		})
		.sort((a, b) => b.score - a.score)
		.slice(0, EMBED_TOP_K)
		.map((item) => item.entry);
	return { entries: matches, mode: "embedding" };
}
```

### 3. 压缩切点：toolResult 永远不能切

切在 tool result 上，模型下一轮会看到没有对应 tool call 的结果。预算超出时回退到最近的合法切点。

`packages/coding-agent/src/core/compaction/compaction.ts`：

```ts
function isCutPointMessage(message: AgentMessage): boolean {
	switch (message.role) {
		case "user":
		case "assistant":
		case "bashExecution":
		case "custom":
		case "branchSummary":
		case "compactionSummary":
			return true;
		case "toolResult":
			return false;
	}
	return false;
}
```

### 4. Plan-and-Execute：重规划拿到的是证据

编排器自己跑验收命令并分类失败；重规划器据此决定怎么改。

`packages/coding-agent/src/core/tools/plan-execute.ts`：

```ts
export function classifyFailure(exitCode: number, output: string, isError: boolean): FailureClass {
	if (!isError && exitCode === 0) return "none";
	if (/blocked|已取消|未授权/i.test(output)) return "blocked";
	if (/timed out|timeout|ETIMEDOUT/i.test(output)) return "timeout";
	if (/aborted|已中止/i.test(output)) return "aborted";
	if (/command not found|is not recognized as an internal|ENOENT/i.test(output)) return "command_not_found";
	if (/AssertionError|expected .* got|FAIL|Error:/i.test(output)) return "assertion";
	return "nonzero_exit";
}
```

### 5. 图片分流：四档策略，失败逐级降级

`auto` 只在主模型声明图片输入时直传；否则先走视觉模型，失败再退本地 tesseract。

`packages/coding-agent/src/gateway/feishu/bridge.ts`：

```ts
private async prepareTurn(session: AgentSession, text: string, images: ImageContent[] | undefined): Promise<GatewayTurn> {
	if (!images || images.length === 0) return { text };
	const mode = this.config.imageMode;
	if (mode === "native") return { text, images };
	const supportsImage = session.model?.input.includes("image") === true;
	if (mode === "auto" && supportsImage) return { text, images };
	const block = await this.describeImages(images, mode);
	return { text: `${text}\n\n${block}` };
}
```

---

## 快速开始

**前提**：Node >= 22.19、npm；可选 ffmpeg（语音转写兜底）、tesseract 语言包（OCR 首次下载到 `.pi/ocr/`）。

```bash
npm install
npm run dev        # 交互式 TUI
npm run demo       # 无 API key
npm run dev -- --model deepseek/deepseek-flash -p "看一下 packages 目录"
npm run serve -- --model deepseek/deepseek-flash --port 8787
npm run eval -- --model deepseek/deepseek-flash --suite agentic
npm run eval -- --replay .pi/sessions/xxx.jsonl
npm run dev:feishu # 需在 .env 配置 FEISHU_APP_ID/SECRET
```

Docker（对外监听必须设置 token）：

```bash
PI_SERVER_TOKEN=change-me PI_MODEL=deepseek/deepseek-flash docker compose up --build
```

模型目录数据随仓库提供；更新模型列表才需要 `npm run hydrate:model-data`。

## 配置参考

完整默认值见 [.env.example](.env.example)。本机配置 `.pi/settings.json` / `.pi/mcp.json` 按需创建，已 gitignore。

| 分组 | 变量 | 作用 |
|---|---|---|
| 模型 | `DEEPSEEK_API_KEY`（或 `/login` 存 auth.json）、`PI_MODEL` | 模型凭据与默认模型 |
| 记忆 | `EMBEDDING_*`、`PI_EMBED_THRESHOLD` | 向量检索；失败降级关键词 |
| 飞书 | `FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`FEISHU_ALLOWED_OPEN_IDS`、`FEISHU_CONFIRM_TOOLS`、`FEISHU_APPROVAL_TIMEOUT_MS` | 网关凭据、白名单、审批 |
| 图片 | `FEISHU_IMAGE_MODE`、`VISION_API_URL`、`VISION_MODEL`、`VISION_API_KEY`、`FEISHU_OCR_LANGS` | native / auto / vlm / ocr |
| 语音 | `ASR_*`、`TTS_*`、`FEISHU_VOICE_REPLY`、`FEISHU_TTS_SUMMARY_*`、`FFMPEG_PATH` | 转写、合成、摘要 |
| 预算 | `PI_DAILY_TOKEN_BUDGET`、`PI_DAILY_COST_BUDGET` | 每日硬闸门 |
| 子代理 | `PI_MAX_CONCURRENT_SUBAGENTS`、`PI_SUBAGENT_TIMEOUT_MS` | 并发与超时 |
| 会话 | `PI_SESSION_KEEP`、`PI_SESSION_MAX_AGE_DAYS` | 保留策略 |
| 服务 | `PI_SERVER_TOKEN`、`PI_MODEL` | HTTP / Docker |

## 故障排查

| 现象 | 先查 |
|---|---|
| `npm run dev` 报模型数据缺失 | 确认 `packages/ai/src/providers/data/` 存在；更新模型跑 `npm run hydrate:model-data` |
| `npm run serve` 拒绝启动 | 监听非回环地址必须设置 `PI_SERVER_TOKEN` |
| 飞书不回消息 | `FEISHU_APP_ID/SECRET`、长连接是否建立、`FEISHU_ALLOWED_OPEN_IDS` 是否包含你 |
| 语音转写失败 | `ASR_API_KEY`；opus 转写被拒时安装 ffmpeg 并设置 `FFMPEG_PATH` |
| 图片识别失败 | `VISION_API_KEY`；OCR 首次会下载语言包到 `.pi/ocr/` |
| `npm test` 失败 | Node >= 22.19；先跑 `npm run check:ci` 定位类型/工程问题 |

## 可选能力

```bash
# 网页搜索 / 读取
printf '{\n  "packages": ["npm:pi-web-access"]\n}\n' > .pi/settings.json
npm --prefix .pi/extensions install

# 飞书 MCP（云文档/多维表格/日历/任务/消息）
npm --prefix .pi/mcp-servers install

# 查看 MCP 状态
npm run dev -- mcp list
```

MCP `exposure`：`direct` 直接给模型；`deferred` 需先 `tool_search`；`hidden` 只给程序或其它工具用。

## HTTP API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/` | 内置聊天页（单文件） |
| GET | `/health` | 健康检查 |
| GET | `/metrics` | 请求数、会话数、今日 token/成本 |
| POST | `/v1/sessions` | 创建会话 |
| GET | `/v1/sessions` | 列出会话 |
| POST | `/v1/sessions/:id/messages` | 发送消息，SSE 返回 `delta` / `tool` / `done` / `error` |
| DELETE | `/v1/sessions/:id` | 销毁会话 |

```bash
TOKEN=change-me
ID=$(curl -s -X POST localhost:8787/v1/sessions -H "authorization: Bearer $TOKEN" | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')
curl -N -X POST "localhost:8787/v1/sessions/$ID/messages" -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" -d '{"text":"用一句话介绍你自己"}'
```

默认只监听 `127.0.0.1`；非回环监听必须设置 `PI_SERVER_TOKEN`；请求体上限 256 KB。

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

`deep-plan-execute` 的 token 含规划器与执行器子代理；实测 3 步，两个独立步骤并行，测试依赖前两步，全部由编排器独立验收。成本约为单 agent 的 3–4 倍。

deep 套件用**隐藏测试**：agent 只看到基础用例，边界用例在判定时才注入。复现：`npm run eval -- --model deepseek/deepseek-flash --suite deep --repeat 3 --out run.json`，用 `--compare` 对比。方法见 [eval/README.md](eval/README.md)，脱敏原始输出见 [eval/results/baseline/](eval/results/baseline/)。

## 工程规范

```bash
npm run check          # biome（写回）+ 依赖 pin + TS 导入 + 入口图 + tsc
npm run check:ci       # biome（只读）+ 上述检查 + 浏览器冒烟 + 模型数据 + tsc
npm run build:offline  # 离线构建
npm run check:package-install  # 8 个包打包并在隔离目录安装
npm test
```

每道检查对应一种真实失败模式：

| 防线 | 防的是什么 |
|---|---|
| `biome check --error-on-warnings` | 风格漂移；CI 只读，不改文件 |
| `check:pinned-deps` | 依赖 `^` / `~` 导致版本漂移 |
| `check:runtime-deps` | 用了没在 `dependencies` 声明的包 |
| `check:ts-imports` | 相对导入漏扩展名 / 路径错误 |
| `check:entry-graphs` | 入口 bundle 悄悄膨胀 |
| `check:browser-smoke` | 浏览器产物误引入 Node 内置模块 |
| `check:model-data` | 生成的模型数据与代码不一致 |
| `tsc --noEmit` | 类型错误 |
| `check:package-install` | `dist` 未进入 npm artifact（这次抓到真实的 `files` 缺失） |
| `check:readme` | README 本地链接 / 目录锚点失效 |
| `npm test` | 行为回归 |

测试：51 个测试文件；`packages/schema` 补回官方 JSON-Schema-Test-Suite（8,747 例通过、9 例 expected fail）。其余上游测试未导入，见 [docs/upstream.md](docs/upstream.md)。

## 贡献与版本

- 流程见 [CONTRIBUTING.md](CONTRIBUTING.md)；变更见 [CHANGELOG.md](CHANGELOG.md)；安全策略见 [SECURITY.md](SECURITY.md)。
- 提交前：`npm run check:ci && npm test`。
- 本仓库不发布 npm 包；版本号仅用于本地快照。

## 附录：源码研读笔记

1. **会话是可投影的事件日志**：`session-manager.ts` 有 message / info / compaction / context_edit / branch summary；`buildSessionProjection()` 派生上下文。压缩保留尾部、编辑用 `context_edit` 表达，所以分支、编辑、回放都只是"追加一个条目"。
2. **压缩的难点是切点**：`toolResult` 不能切；切在 assistant 上要带走后续 tool result；切在 turn 中间要生成 turn-prefix 摘要。多数实现坏在切断了 tool call / result 配对。
3. **工具调用是五段式流水线**：prepareArguments → schema 校验 → `beforeToolCall` → execute → `afterToolCall`。`runToolCall` 让"工具调用工具"也走同一套 hook。
4. **模型目录是构建产物**：`catalog/generate.ts` 生成 `.models.ts` + `data/*.json`，`.manifest.json` 记录版本与 hash；`build` 联网，`build:offline` 不联网。
5. **TUI 是差分渲染**：终端是可 diff 的二维缓冲区，只输出变化单元格；直接写 stdout 会破坏渲染，所以状态上报走 `program-status`。
6. **分层是依赖方向**：编排层不感知具体能力；主动任务、vision、codemode、mcp 都是扩展，`test/layering.test.ts` 兜底。

## 能证明与不能证明

**能证明**

- 系统读过上游 8 个包：消息边界、事件流投影、压缩切点、工具声明 diff、模型目录管线
- 改动可复核：602 个源文件 SHA 比对，38 修改、48 新增，测试与评测基线都在仓库
- 理解 agent 运行时：loop、终止、steering、截断 fail-fast、工具生命周期
- 会把上下文当预算：压缩切点、工具暴露分级、子代理隔离、每日配额
- 能做分层与扩展：编排 / 应用 / 适配三层，有守卫测试
- 能做工程化交付：HTTP + SSE、聊天页、Docker、CI、评测 harness
- 能做技术选型并说明代价：为什么用 pi，为什么不用 LangChain / SQLite / 向量库 / 容器沙箱
- 能产品化：飞书审批、语音 ASR/TTS、图片四档降级、文件收发、主动任务
- 零依赖 schema 校验器通过官方套件（8,747 例）
- 能诚实评估：pass@1、成本、轮数，以及评测的局限

**不能证明**

- 15 万行里大部分是 pi 原始代码（MIT）。个人增量约 9.7 千行：48 个新增源码（约 6.7k 行）+ 43 个测试（约 3k 行），另有 38 个上游文件被修改。见 [docs/upstream.md](docs/upstream.md)。
- 上游 `test/` 大部分未导入：个人测试 43 个覆盖增量；补回了 schema 的 8 个，其余（ai / coding-agent / tui / mcp）仍未导入。
- 没有大规模生产流量、没有 SWE-bench 排名、没有多租户隔离。
- 安全边界是审批 + 启发式，不是沙箱。

**下一步**

- 补回 mcp / tui / ai 的上游测试（schema 已完成）
- 把评测接入 CI 门禁（当前需要模型密钥，只在本地跑）
- 远程部署时加执行隔离（当前只做单用户本地优先）

## 第三方与许可

- 本项目 [MIT](LICENSE)，基于 [earendil-works/pi](https://github.com/earendil-works/pi)（MIT）。
- `packages/schema`、`packages/mcp` 的第三方声明见各自 `THIRD_PARTY_NOTICES`。
- schema 测试包含官方 JSON-Schema-Test-Suite（MIT），夹具目录内附 LICENSE。
- 模型目录数据来自 models.dev / OpenRouter。
