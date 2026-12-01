# 贡献指南

## 环境

- Node >= 22.19（`node -v`）
- `npm install`
- 模型目录数据已随仓库提供（`packages/ai/src/providers/data`），clone 后可直接运行；只有更新模型列表时才需要 `npm run hydrate:model-data`

## 常用命令

```bash
npm run dev                    # 交互式 TUI
npm run check                  # 本地检查（会写回格式）
npm run check:ci               # CI 同款：biome 只读 + 工程检查 + 浏览器包冒烟 + 模型数据 + tsc
npm test                       # 单测
npm run build:offline          # 离线构建
npm run check:package-install  # 8 个包分别打包并在隔离目录安装
```

## 提交前

1. `npm run check:ci`
2. `npm test`
3. 新增逻辑带单测。改 schema 时跑 `npm --prefix packages/schema test`（含官方 JSON-Schema-Test-Suite）
4. 不提交 `.env`、`.pi/` 个人数据、`eval/results/` 的原始输出（只提交 `eval/results/baseline/` 下脱敏后的基线）

## 提交规范

- Conventional Commits：`feat(scope): ...`、`fix(scope): ...`、`test(scope): ...`、`docs: ...`、`chore: ...`
- subject 用中文，写"做了什么"而不是"改了几个文件"
- 一个提交只做一件事；跨包的机械改动单独成一个提交

## 代码约定

- 新增代码不用 `any`（`biome.json` 的 `noExplicitAny` 目前为 `off`，只表示不拦截存量代码，评审仍以本条为准）；用 tagged union，不要用 `in` 判断类型
- 不用内联 `import`
- 改代码前先读完整文件；不要删看起来有意的功能
- 安全边界相关改动（审批、trust、网关）请在 PR 描述里写明影响面

## 上游关系

本仓库基于 [earendil-works/pi](https://github.com/earendil-works/pi)（MIT）。新增/修改/未导入文件的清单与基线 commit 见 [docs/upstream.md](docs/upstream.md)。
