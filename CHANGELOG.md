# Changelog

## 0.0.3 - 2026-11-28（首个公开快照）

### 新增

- **Agent 运行时**：agent loop（steering / follow-up 双队列）、循环守卫 `maxTurns`、截断 fail-fast、工具状态 diff
- **子代理**：`subagent` 上下文隔离、`delegate` 自主委派、运行时预算/超时/用量汇总、审批 hook 继承
- **三层记忆**：`core.md`（常驻）、`long-term.jsonl`（关键词 → 向量自适应检索）、会话归档；记忆以工具形式自我维护
- **上下文压缩**：token 预算、cut-point 检测、split-turn 摘要、文件操作追踪、迭代摘要
- **长任务**：`plan` 持久化与重新注入；`plan_execute`（DAG 并行、编排器独立验收、失败重规划）
- **主动任务**：零依赖 cron、调度器、`schedule_push` / `list_pushes` / `cancel_push`
- **飞书网关**：长连接、危险工具审批、图片三档降级、语音输入与回复、`send_file`、消息分片
- **评测**：L2 轨迹回放 + L3 端到端（smoke / agentic / deep 套件，隐藏测试）
- **服务化**：HTTP + SSE、内置聊天页、Docker、CI
- **成本与可靠性**：每日 token/成本预算闸门、usage 账本、会话单写者锁、保留策略、原子写与跨进程文件锁
- **视觉**：`describe_image`，主模型不支持图片时终端/网页也能看图
- **Schema**：补回官方 JSON-Schema-Test-Suite（draft 2020-12 / 7，8,747 例通过）

### 变更

- 主动任务下沉到扩展层，区分 `workflow`（零 LLM）与 `agent` 两种执行
- 记忆向量移出 JSONL，改为旁路存储，避免加一条记忆重写整份文件
- 模型目录数据入库，fresh clone 无需联网即可运行
- 系统提示增加 trust 段，声明工具输出/网页/MCP 返回是数据而非指令

### 修复

- 网页聊天页 delta 写入导致的 `textContent` 报错
- print 模式与网页模式下内置扩展未加载
- Plan-and-Execute 并行步骤修改同一文件的冲突
- Windows 下 schema conformance 测试的路径分隔符问题
- 定时任务测试改用本地时间构造，修复 CI（UTC）下的时区性失败
- 打包时 `files` 缺失导致 `dist` 未进入 npm artifact

### 工程

- CI：只读检查、离线构建、包安装冒烟、运行时冒烟
- 新增 `SECURITY.md`、`CONTRIBUTING.md`、`docs/upstream.md`、评测基线 `eval/results/baseline/`
- README 增加徽章、项目状态、配置参考、故障排查；新增 `check:readme` 校验本地链接与锚点
- 开发脚本归入 `scripts/dev/`
- 删除 11 个确认无引用的死文件/脚本（含上游 `core/index.ts` 聚合出口、`ai/utils/sleep.ts`），清理前后 `check:ci` 与全量测试保持通过
