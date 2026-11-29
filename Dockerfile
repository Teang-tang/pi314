FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc biome.json tsconfig.json tsconfig.base.json vitest.base.ts ./
COPY packages ./packages
COPY scripts ./scripts
RUN npm ci --no-audit --no-fund
# 模型目录数据已随仓库提供，构建不需要联网。
RUN npm run build:offline

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
EXPOSE 8787
# 监听 0.0.0.0 时必须设置 PI_SERVER_TOKEN，否则 serve 会拒绝启动。
CMD ["node", "--import", "./packages/coding-agent/src/experimental/source-resolver.ts", "./packages/coding-agent/src/cli/serve.ts", "--host", "0.0.0.0", "--port", "8787"]
