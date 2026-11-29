# 开发脚本

这些脚本不参与构建与 CI，是开发/分析时用的一次性工具，放在这里避免污染 `scripts/` 顶层。读取的都是本地会话数据，不联网。

| 脚本 | 用途 |
|---|---|
| `repro-5893-wsl-bash.mjs` | 复现 WSL / Git Bash 下命令转义问题的最小用例 |
| `edit-tool-stats.mjs` | 从本地会话 JSONL 统计 `edit` 工具调用 |
| `read-tool-stats.mjs` | 从本地会话 JSONL 统计 `read` 工具调用 |
| `session-context-stats.mjs` | 统计会话上下文增长与压缩触发情况 |
| `stats.ts` | 汇总会话的工具/上下文数据 |
| `tool-stats.ts` | 生成工具使用统计页并在浏览器打开 |
| `cost.ts` | 按会话/模型汇总 token 与成本 |

运行方式：`node scripts/dev/<file>`。
