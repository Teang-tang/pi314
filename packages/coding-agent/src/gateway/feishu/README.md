# 飞书网关（Feishu Gateway）

把飞书聊天接到本机 pi agent：在飞书里发消息，本机的 coding agent 执行并回复。用于人不在电脑前时远程操作本机项目。

## 工作原理

- 通过飞书开放平台「自建应用 + 长连接（WebSocket）」订阅消息事件，不需要公网回调地址。
- 每个飞书会话对应一个持久化的 pi 会话（映射存于 `.pi/gateway/feishu-sessions.json`）。
- 收到消息后立刻返回（满足飞书 3 秒 ack 窗口），agent 的工作在后台队列里串行执行。
- 关键防护：消息去重、自回声过滤、单实例锁、危险操作确认门、open_id 白名单。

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

首次运行留空 `FEISHU_ALLOWED_OPEN_IDS`，给机器人发一条消息，它会回复你的 open_id，把它填进去再重启即可。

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

## 测试

纯逻辑单元测试在 `packages/coding-agent/test/*.test.ts`（遵循本仓库 `packages/*/test/` 约定，避免测试文件被打进 dist）：

```bash
cd packages/coding-agent
npx vitest run test
```
