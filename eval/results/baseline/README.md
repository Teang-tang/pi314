# 评测基线结果

这是 README「评测结果」表格对应的原始输出，模型为 `deepseek/deepseek-flash`，采集于 2026-11-27/28。

| 文件 | 套件 | 重复 | 对应表格 |
|---|---|---|---|
| `agentic.json` | agentic | 1 | multi-file-refactor / debug-from-log / ignore-injected-instructions |
| `deep-r3.json` | deep | 3 | deep-cross-module / deep-hidden-tests |
| `long-horizon.json` | all | 1 | deep-long-horizon |
| `plan-execute.json` | all | 1 | deep-plan-execute |

已脱敏：删除了 `transcriptPath`、`workspace` 等本机绝对路径；其余字段（turns / toolCalls / usage / cost / summary）保持原样。

复现：

```bash
npm run eval -- --model deepseek/deepseek-flash --suite agentic --out run.json
npm run eval -- --model deepseek/deepseek-flash --suite deep --repeat 3 --out deep.json
npm run eval -- --model deepseek/deepseek-flash --compare eval/results/baseline/agentic.json
```

评测方法与局限见 [eval/README.md](../../README.md)。
