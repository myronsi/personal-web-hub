# syntax=docker/dockerfile:1
FROM node:24.19.0-trixie-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /repo
COPY . .
RUN corepack pnpm install --frozen-lockfile --filter @hub/auth... \
  && corepack pnpm --filter @hub/auth... build \
  && corepack pnpm --filter @hub/auth deploy --prod /app

FROM node:24.19.0-trixie-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app ./
USER node
CMD ["node", "dist/main.js"]
