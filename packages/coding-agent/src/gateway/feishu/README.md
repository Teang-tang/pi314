# 飞书网关（Feishu Gateway）

把飞书聊天接到本机 pi agent：在飞书里发消息，本机的 coding agent 执行并回复。用于人不在电脑前时远程操作本机项目。

## 工作原理

- 通过飞书开放平台「自建应用 + 长连接（WebSocket）」订阅消息事件，不需要公网回调地址。
- 每个飞书会话对应一个持久化的 pi 会话（映射存于 `.pi/gateway/feishu-sessions.json`）。
- 收到消息后立刻返回（满足飞书 3 秒 ack 窗口），agent 的工作在后台队列里串行执行。
- 关键防护：消息去重、自回声过滤、单实例锁、危险操作确认门、open_id 白名单。
- 主动任务：agent 通过 `schedule_push` 把「每天早八点提醒我」写进 `.pi/proactive.json`，网关按 cron 触发并推送。
- 消息形态：长回复按「空行 → 句子」拆成多条短消息（每段 ≤ 500 字），代码块不切开。

## 前置条件

1. 在[飞书开放平台](https://open.feishu.cn/)创建自建应用，拿到 `App ID` 和 `App Secret`。
2. 开通「接收消息」事件订阅（长连接模式，`im.message.receive_v1`），并把机器人加进要用的群/单聊。
3. 在项目根 `.env` 填好配置（模板见根目录 `.env.example`）。

## 配置

全部走环境变量，secrets 只留在 `.env`（已 gitignore，永不提交）：

| 变量 | 说明 | 默认 |
|---|---|---|
| `FEISHU_APP_ID` / `FEISHU_APP_SECRET` | 自建应用凭据，必填 | — |
| `FEISHU_ALLOWED_OPEN_IDS` | 允许操作本机的用户 open_id，逗号分隔 | 空（拒绝所有人） |
| `FEISHU_CONFIRM_TOOLS` | 需要飞书里回复「确认」才执行的工具 | `bash,powershell` |
| `FEISHU_APPROVAL_TIMEOUT_MS` | 确认超时（超时自动取消） | `120000` |
| `FEISHU_IMAGE_MODE` | 图片处理：`auto` / `native` / `vlm` / `ocr` | `auto` |
| `VISION_API_URL` / `VISION_MODEL` / `VISION_API_KEY` | 视觉模型（把图片转文字），`VISION_API_KEY` 留空则复用 `EMBEDDING_API_KEY` | SiliconFlow / Qwen3-VL-8B |
| `FEISHU_OCR_LANGS` | 本地 OCR 语言包（视觉模型不可用时兜底） | `chi_sim+eng` |
| `FEISHU_PROACTIVE_CHAT_ID` | 主动任务发往哪个会话；留空则用最近的飞书会话 | 空 |
| `PI_FEISHU_PROGRESS` | 长任务进度提示，`0` 关闭 | `1` |
| `PI_DAILY_TOKEN_BUDGET` | 每日 token 上限；留空或 0 不限 | 空 |
| `PI_DAILY_COST_BUDGET` | 每日成本上限（美元）；留空或 0 不限 | 空 |
| `PI_MAX_CONCURRENT_SUBAGENTS` | 并行子代理上限（硬上限 6） | `3` |
| `PI_SUBAGENT_TIMEOUT_MS` | 单个子代理超时 | `120000` |

首次运行留空 `FEISHU_ALLOWED_OPEN_IDS`，给机器人发一条消息，它会回复你的 open_id，把它填进去再重启即可。

## 主动任务

网关默认只被动响应。要让它按你说的节奏主动推送，不需要改代码：

1. 用户在飞书里说「每天早上八点提醒我今天的日程」
2. agent 调用 `schedule_push`，把自然语言换算成 cron（`0 8 * * *`）
3. 任务写入 `.pi/proactive.json`，网关里的 `ProactiveScheduler` 每 30 秒检查一次
4. 命中时把任务包装成一个用户轮次交给 agent，结果发回原会话

一次性任务（「明天下午三点提醒我」）用 `at` 的 ISO 时间，触发后自动停用。用 `list_pushes` 查看、`cancel_push` 取消。这部分属于应用层能力，位于 [`extensions/proactive/`](../../extensions/proactive/)；网关只是适配层，负责把调度结果发到飞书。

设计取舍：调度器只负责「什么时候触发」，不关心消息怎么发；任务持久化在文件里，网关重启后继续有效。

## 语音

- **语音输入**：收到语音消息 → 下载 opus → `SenseVoiceSmall` 转写 → 作为本轮输入
- **语音回复**：`FEISHU_VOICE_REPLY=mirror`（默认，语音进语音出）/ `always` / `off`
- **长回复**：超过 `FEISHU_TTS_SUMMARY_THRESHOLD`（默认 180 字）先做口语摘要再念，完整文字仍会补发；摘要失败则截断
- **降级**：合成或发送失败自动改为文字，不会让用户收不到回复
- **格式**：合成直接请求 `opus` 48kHz，飞书语音消息可直接使用，不需要 ffmpeg
- **转写兜底**：优先直传 opus；失败且本机有 ffmpeg（或配置 `FFMPEG_PATH`）时转 mp3 重试

配置项：`ASR_API_URL` / `ASR_MODEL` / `ASR_API_KEY` / `TTS_API_URL` / `TTS_MODEL` / `TTS_VOICE` / `TTS_API_KEY`，缺省复用 `EMBEDDING_API_KEY` 指向的 SiliconFlow。临时语音不落盘到项目内，日志只记字节数与转写长度。

## 发送文件

在飞书里说「把 D:/docs/report.pdf 发给我」，agent 调用 `send_file` 把本机文件上传并发到当前会话：

- 图片（png/jpg/jpeg/gif/webp/bmp）以图片消息发送，上限 10MB
- 其它文件以附件发送，上限 30MB；空文件会被拒绝
- 路径支持绝对路径、相对项目根目录、`~` 主目录；可用 `name` 参数改显示名
- `send_file` 默认在确认门内：首次发送会先问，回复「确认」后才上传

安全提醒：`send_file` 能把本机任意可读文件发到会话。如果为了省事把 `FEISHU_CONFIRM_TOOLS` 置空，被注入的指令就可能诱导它外发密钥类文件。默认值把 `send_file` 放进了确认门。

## 会话命令与进度

- `停止` / `停下` / `中止` / `/stop`：中止当前任务（有待确认操作时，「取消」仍表示拒绝）
- `/cost` 或 `用量`：查看今日 token、成本与剩余预算
- 确认模式下：`确认` / `取消` / `本次运行允许` / `本次运行允许全部`

长任务超过 2.5 秒仍未完成，会先回一条「收到，正在处理…」；之后每当开始执行工具、压缩上下文或重试请求时，按 3 秒节流推送一次状态，最多 6 条。可用 `PI_FEISHU_PROGRESS=0` 关闭。

## 运行

开发模式（源码直接跑）：

```bash
npm run dev:feishu
```

作为 Windows 计划任务常驻（登录自启、崩溃重启、日志轮转）：

```bash
npm run service:install
npm run service:start
npm run service:status   # 日志在 .pi/logs/feishu-gateway.log
npm run service:stop
npm run service:uninstall
```

## 安全模型（重要）

飞书网关把 `bash` / `write` / `edit` 这类能力暴露到了聊天软件上，等于一个远程执行入口。防护是四层，但都不是绝对：

1. **open_id 白名单**：只接受 `FEISHU_ALLOWED_OPEN_IDS` 里的用户。
2. **确认门**：`FEISHU_CONFIRM_TOOLS` 里的工具，执行前要在飞书里回复「确认」；shell 命令只在命中危险模式时才问，其余（`ls`、`npm install`、`git push` 等）直接放行。
3. **危险命令黑名单**：[danger.ts](danger.ts) 的 `isDangerousShellCommand`，覆盖 `rm -rf`、`dd`、`mkfs`、`sudo`、`git push --force`、`curl … \| sh`、写 `~/.ssh/authorized_keys` 等。**这是启发式，不是沙箱，能被绕过**（比如换一种写法）。
4. **单实例锁 + 消息去重 + 自回声过滤**：防止重复应答和机器人自我对话。

「本次运行允许 / 允许全部」的放行状态只存在当前网关进程内存里，重启即失效——不是持久化的会话级授权。

`FEISHU_CONFIRM_TOOLS` 留空表示**任何工具都不再确认**，包括 `rm -rf`：此时整条确认链和被它调用的危险命令启发式都不生效。这只适合单人、可信、且能接受误操作的场景；默认值 `bash,powershell` 是更稳的选择，两者可以随时切换，无需改代码。

如果飞书账号或机器人被入侵，攻击者理论上能拿到本机 shell。**不要把这个网关暴露给不信任的人，别在 `FEISHU_ALLOWED_OPEN_IDS` 里放不熟的人。** 更稳的做法是把 `bash`/`powershell` 也设成「一律确认」，或只开放只读工具。

## 目录结构

| 文件 | 职责 |
|---|---|
| `index.ts` | 长连接接入、消息分片、回声过滤、事件分发 |
| `bridge.ts` | 会话桥接、后台队列、确认门 |
| `approval.ts` | 待确认注册表（超时 / 替换 / 清理） |
| `approval-reply.ts` | 把用户的回复解析成确认决策 |
| `messages.ts` | 消息纯函数：分片、规范化、提取文本/图片 key |
| `config.ts` | 环境变量读取与校验 |
| `danger.ts` | 危险 shell 命令启发式 |
| `lock.ts` | 单实例锁 |
| `seen.ts` | 消息去重（持久化） |
| `vision.ts` / `ocr.ts` | 图片转文字（视觉模型 / 本地 OCR） |
| `../../extensions/proactive/*` | 主动任务（应用层能力）：cron、任务存储、调度器、agent 工具 |

## 测试

纯逻辑单元测试在 `packages/coding-agent/test/*.test.ts`（遵循本仓库 `packages/*/test/` 约定，避免测试文件被打进 dist）：

```bash
cd packages/coding-agent
npx vitest run test
```
