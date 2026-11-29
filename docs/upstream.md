# 上游基线与增量清单

> 这个仓库基于 [earendil-works/pi](https://github.com/earendil-works/pi)（MIT）重构，不是从零实现。本文给出基线、增量与未导入部分，评审时可直接核对「哪些是我做的」。

## 1. 上游基线

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/earendil-works/pi |
| 许可 | MIT（见 [LICENSE](../LICENSE)；二次开发部分版权归本仓库作者） |
| 基线提交 | `45a3cb6067`（2026-11-24 20:16 UTC） |
| 等价提交 | `642a705e11`（与本仓库文件无差异） |
| 包版本 | 本地统一为 `1.0.0`，根包 `0.0.3`；上游基线为 `1.6.0`。本仓库不发包，版本仅用于本地快照 |
| 包名 | 沿用上游 `@earendil-works/*` scope 以示 provenance |

本仓库的 git 历史按依赖顺序重建，不是上游历史的 fork/merge，因此不能直接 `git diff upstream/main`。基线是通过逐文件比对确定的：对 `packages/*/src` 下 **602 个 TS 文件**计算 git blob SHA，与上游 tree 对照，**515 个完全一致**。

另外删除了 2 个确认无引用的上游文件（`packages/coding-agent/src/core/index.ts` 聚合出口、`packages/ai/src/utils/sleep.ts`），因此文件总数从 604 变为 602。

## 2. 增量

### 2.1 新增源码（48 个文件，约 6,700 行）

行数按 `git show HEAD:<path> | wc -l` 计，含空行。

| 模块 | 主要文件 | 约行数 |
|---|---|---|
| 子代理运行时 | `agent/src/subagent.ts`、`core/tools/subagent-tools.ts`、`core/agents/profiles.ts` | 408 |
| 计划持久化 | `core/plans/plan-store.ts`、`core/tools/plan.ts` | 140 |
| Plan-and-Execute | `core/tools/plan-execute.ts` | 519 |
| 三层记忆 | `core/memory/*`（store / embedding / reflection / tools） | 484 |
| 主动任务 | `extensions/proactive/*`（cron / store / scheduler / tools） | 560 |
| 飞书网关 | `gateway/feishu/*`（bridge / approval / vision / ocr / audio / messages 等） | 1,917 |
| HTTP + SSE 服务 | `server/server.ts`、`server/ui.ts` | 477 |
| 评测 harness | `eval/*`、`cli/eval.ts` | 1,240 |
| 成本账本 | `core/cost/usage-ledger.ts` | 153 |
| 视觉工具 | `extensions/vision/*` | 154 |
| 存储基础设施 | `utils/atomic-write.ts`、`file-lock.ts`、`writer-lock.ts`、`core/session-retention.ts` | 210 |
| CLI 补充 | `cli/serve.ts`、`cli/model-spec.ts` | 101 |

另有 1 个上游文件被移动：`modes/print-mode.ts` → `cli/print-mode.ts`（内容也有修改）。

### 2.2 新增测试（43 个文件，约 3,000 行）

集中在增量模块：compaction、memory、plan、plan-execute、delegate、proactive、gateway、server、usage-ledger、approval、layering 等。

此外补回了上游 `packages/schema/test` 的 8 个测试文件、`suite.ts` 加载器与 192 个 fixture（官方 JSON-Schema-Test-Suite）。唯一改动是 `suite.ts` 增加 Windows 路径分隔符归一化，否则 `draft7/optional/format/*` 的 format 选项不会生效。当前 schema 测试：9 个文件，8,747 例通过、9 例 expected fail、2 例跳过。

### 2.3 修改的上游文件（38 个）

<details>
<summary>展开完整清单</summary>

**agent（4）**

- `packages/agent/src/agent-loop.ts`
- `packages/agent/src/agent.ts`
- `packages/agent/src/index.ts`
- `packages/agent/src/types.ts`

**ai（6）**

- `packages/ai/src/auth/oauth/load.ts`
- `packages/ai/src/bun-oauth.ts`
- `packages/ai/src/env-api-keys.ts`
- `packages/ai/src/lazy-oauth.ts`
- `packages/ai/src/models.generated.ts`
- `packages/ai/src/providers/all.ts`

**coding-agent（28）**

- `packages/coding-agent/src/cli/project-trust.ts`
- `packages/coding-agent/src/cli/startup-ui.ts`
- `packages/coding-agent/src/config.ts`
- `packages/coding-agent/src/core/agent-session-runtime.ts`
- `packages/coding-agent/src/core/agent-session.ts`
- `packages/coding-agent/src/core/auth-storage.ts`
- `packages/coding-agent/src/core/extensions/loader.ts`
- `packages/coding-agent/src/core/extensions/types.ts`
- `packages/coding-agent/src/core/model-runtime.ts`
- `packages/coding-agent/src/core/package-manager.ts`
- `packages/coding-agent/src/core/project-trust.ts`
- `packages/coding-agent/src/core/resource-loader.ts`
- `packages/coding-agent/src/core/sdk.ts`
- `packages/coding-agent/src/core/session-manager.ts`
- `packages/coding-agent/src/core/settings-manager.ts`
- `packages/coding-agent/src/core/skills.ts`
- `packages/coding-agent/src/core/system-prompt.ts`
- `packages/coding-agent/src/core/tools/read.ts`
- `packages/coding-agent/src/core/trust-manager.ts`
- `packages/coding-agent/src/extensions/index.ts`
- `packages/coding-agent/src/index.ts`
- `packages/coding-agent/src/main.ts`
- `packages/coding-agent/src/modes/index.ts`
- `packages/coding-agent/src/modes/interactive/components/first-time-setup.ts`
- `packages/coding-agent/src/modes/interactive/components/index.ts`
- `packages/coding-agent/src/modes/interactive/components/pi-logo.ts`
- `packages/coding-agent/src/modes/interactive/interactive-mode.ts`
- `packages/coding-agent/src/modes/interactive/program-status-reporter.ts`

</details>

修改集中在：agent loop 的 `maxTurns` 守卫与工具状态声明、系统提示的分层与信任段、会话语义、read 工具、交互模式的状态上报、扩展加载。

## 3. 未导入的上游内容（取舍）

上游在基线提交下的测试规模与本地保留量：

| 包 | 上游 `.test.ts` | 本地保留 |
|---|---|---|
| agent | 5 | 2 |
| ai | 195 | 1 |
| codemode | 6 | 1 |
| coding-agent | 375 | 36 |
| mcp | 16 | 1 |
| schema | 8 | 9（补回上游 8 + 自写 1） |
| telemetry | 6 | 1 |
| tui | 49 | 0 |

未导入的还包括与个人 agent 无关的 `apps/p2`、`apps/p3`、`packages/chord`、`packages/evals`、`packages/durable` 等包，以及上游 `examples/`。

**代价**：上游核心中目前只有 `schema` 恢复了上游测试覆盖；`ai`、`coding-agent`、`tui`、`mcp` 等包的正确性仍依赖上游自身测试背书。

**后续补回顺序（按性价比）**：

1. `packages/mcp/test` 的传输层往返与断连用例；
2. `packages/tui/test` 的渲染快照；
3. `packages/ai/test` 与 `packages/coding-agent/test` 中不依赖未导入 fixture 的子集。

## 4. 复核方法

```bash
# 本地基线比对：输出 match / diff / missing
node --input-type=module -e '
import { execFileSync } from "node:child_process";
const sha = "45a3cb6067";
const tree = await (await fetch(`https://api.github.com/repos/earendil-works/pi/git/trees/${sha}?recursive=1`)).json();
const up = new Map(tree.tree.filter((e) => e.type === "blob").map((e) => [e.path, e.sha]));
const lines = execFileSync("git", ["ls-tree", "-r", "HEAD", "packages"], { encoding: "utf8" }).split("\n").filter(Boolean);
let match = 0, diff = 0, missing = 0;
for (const line of lines) {
  const m = line.match(/^\d+ blob ([0-9a-f]+)\t(.+)$/);
  if (!m || !/^packages\/[^/]+\/src\/.*\.ts$/.test(m[2])) continue;
  const u = up.get(m[2]);
  if (u === undefined) missing++;
  else if (u === m[1]) match++;
  else diff++;
}
console.log({ match, diff, missing });
'
```

在提交后的仓库上运行，预期输出：`{ match: 515, diff: 38, missing: 49 }`（49 = 48 个新增源码 + 1 个移动文件）。
