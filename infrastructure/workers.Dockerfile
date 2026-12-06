FROM node:22-bookworm-slim AS base
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY prisma ./prisma
COPY shared/package.json ./shared/
COPY backend/package.json ./backend/
COPY workers/package.json ./workers/
COPY frontend/package.json ./frontend/

RUN npm ci --workspace=shared --workspace=workers --include-workspace-root
RUN npx playwright install chromium --with-deps

COPY shared ./shared
COPY workers ./workers

RUN npx prisma generate --schema=prisma/schema.prisma
RUN npm run build --workspace=shared && npm run build --workspace=workers

ENV NODE_ENV=production
EXPOSE 4010
CMD ["node", "workers/dist/worker.js"]
