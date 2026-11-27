# 分层架构：编排层 / 应用层 / 适配层

> 目标：新增能力时只加「适配层或应用层」的一个模块，不动编排层。编排层必须稳定、不知道任何具体能力。

## 一、三层职责

| 层 | 目录 | 负责 | 依赖方向 |
|---|---|---|---|
| 编排层 | `packages/agent`、`core/agent-session.ts`、`core/compaction`、`core/session-manager.ts` | 循环、上下文、工具调度、权限钩子、状态与恢复 | 只依赖接口，不依赖具体能力 |
| 应用层 | `core/tools`、`core/memory`、`extensions/*`、`.pi/skills`、`.pi/mcp.json` | 能力本体：读、写、记忆、主动任务、代码执行 | 可依赖编排层接口 |
| 适配层 | `gateway/feishu`、`modes/interactive`、`cli`、MCP transports、AI providers | 把能力接到具体通道和模型 | 可依赖应用层与编排层 |

依赖只能自上而下：**适配层 → 应用层 → 编排层**。反向 import 一律视为架构违规。

## 二、关键边界

1. **编排层只认识 `ToolDefinition` 接口**，不认识 `schedule_push`、`mcp__*` 这类具体名字。
   `delegate`、`plan`、`plan_execute` 是例外中的例外：它们属于**编排能力**（何时交给独立上下文、如何维护长任务状态、何时用 Plan-and-Execute），因此常驻默认面；子代理的能力边界由应用层配置（`.pi/agents/*.md`）决定，见 [subagents.md](subagents.md)。
2. **应用层不 import 适配层**：`extensions/proactive` 不知道飞书存在，只暴露调度器与任务文件。
3. **适配层做注入**：飞书网关实现发送通道，通过 `ProactiveScheduler` 的 `run` 回调注入。这是端口-适配器模式，不是应用层反向依赖。

```ts
// 应用层定义端口
new ProactiveScheduler({ run: (job, chatId) => sender(job, chatId), ... });
// 适配层提供实现
const scheduler = new ProactiveScheduler({ run: (job, chatId) => bridge.submit(...) });
```

## 三、能力的接入路径

| 能力形态 | 放哪里 | 加载方式 |
|---|---|---|
| 每轮都用的核心工具 | `core/tools` + `createAllToolDefinitions` | 常驻 |
| 代码能力（长尾） | `src/extensions/<name>` + `builtInExtensions` | 自动加载，`registerTool` |
| 项目/第三方扩展与包 | `.pi/extensions`、settings 的 `extensions` / `packages` | 自动发现/安装 |
| 流程性知识 | `.pi/skills/<name>/SKILL.md` | 只注入 name+description，正文按需读 |
| 外部服务 | `.pi/mcp.json` | `direct` 或 `deferred` |

## 四、工具暴露级别：控制上下文预算

`ToolExposure`：`direct` / `model-only` / `codemode` / `deferred` / `hidden`。

### 能力形态：agent 还是 workflow

新增能力前先回答一个问题：**这件事需要现场推理吗？**

| 特征 | 选择 | 成本 |
|---|---|---|
| 输入固定、步骤确定、无需判断（固定提醒、固定文案、定时执行某条命令） | workflow | 零 LLM 调用，结果确定 |
| 需要读实时状态、跨来源汇总、做判断（"汇总今天日程并排出优先级"） | agent | 一次 LLM 调用，使用干净上下文 |

原则是**把智能放在设计时**：workflow 把"做什么"写进任务定义，运行时只执行；只有必须现场推理时才升级为 agent。主动任务默认 `mode: "workflow"`，需要时才用 `mode: "agent"`（见 `extensions/proactive` 与 `bridge.runIsolated`）。

经验规则：

- **direct**：`read`、`bash`、`edit`、`write`、记忆三件套、`tool_search`
- **deferred**：长尾能力（如 `schedule_push`），模型需要时用 `tool_search` 检索加载
- **hidden**：只给程序或其它工具调用，不对模型声明

不是所有工具都该 deferred：每轮都用的核心工具 deferred 会多一次检索跳转。可持续的含义是**能力可插拔 + 默认面最小 + 长尾按需**。

## 五、新增能力检查表

- [ ] 能用 skill 表达吗？能 → 写 `.pi/skills`，不写代码
- [ ] 需要执行代码？→ 写 `src/extensions/<name>` 或项目扩展
- [ ] 是外部服务？→ 配 MCP
- [ ] 每轮都用？是 → direct；否 → deferred
- [ ] 改了 `DEFAULT_TOOL_NAMES` 吗？**不应该改**（只有核心工具和 `tool_search` 在里面）
- [ ] 编排层 import 了这个能力吗？**不应该**
- [ ] 有测试与文档吗？

## 六、反例：本项目实际踩过的坑

第一版把 `schedule_push` / `list_pushes` / `cancel_push` 直接加进 `DEFAULT_TOOL_NAMES` 和 `agent-session` 的默认列表。后果：

- 编排层知道了具体能力；
- 每个会话（包括终端）都背着这三个工具；
- 能力每增加一个，默认提示就多一段。

修正：工具移入 `extensions/proactive`，注册为 `deferred`，`tool_search` 常驻；编排层回到「只认识接口」。

## 七、如何守住这条线

1. 单元测试锁定默认工具集：`test/layering.test.ts` 断言 `DEFAULT_TOOL_NAMES` 只含核心工具与 `tool_search`。
2. `npm run check` 的 entry-graphs 检查控制入口依赖规模。
3. Code review 检查两个 grep：
   - `grep -rn "gateway/" packages/coding-agent/src/extensions` 应为空
   - `grep -rn "proactive" packages/coding-agent/src/core` 应为空
