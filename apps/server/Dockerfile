# The JellyMind server. Build from the repository's root:
#   docker build -f apps/server/Dockerfile -t jellymind-server .
# The image holds the embeddings model (Gemma Terms of Use; see its Notice.txt in /app/models).
ARG NODE=24
FROM node:${NODE}-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages packages
COPY apps/server apps/server
COPY scripts scripts
RUN pnpm install --frozen-lockfile --prod --filter @jellymind/server...
RUN node scripts/fetch-model.ts && node packages/store-duckdb/scripts/fetch-fts.ts

FROM node:${NODE}-slim
ENV NODE_ENV=production JELLYMIND_SERVER_HOST=0.0.0.0 JELLYMIND_INDEX_FILE=/data/jellymind.duckdb
WORKDIR /app
COPY --from=build /app /app
RUN mkdir /data && chown node /data
USER node
VOLUME /data
EXPOSE 8765
HEALTHCHECK CMD node -e "fetch('http://127.0.0.1:8765/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "apps/server/src/main.ts"]
