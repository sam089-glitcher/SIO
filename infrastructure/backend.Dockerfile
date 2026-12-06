FROM node:22-bookworm-slim AS base
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY prisma ./prisma
COPY shared/package.json ./shared/
COPY backend/package.json ./backend/
COPY workers/package.json ./workers/
COPY frontend/package.json ./frontend/

RUN npm ci --workspace=shared --workspace=backend --include-workspace-root
RUN npx playwright install chromium --with-deps

COPY shared ./shared
COPY backend ./backend

RUN npx prisma generate --schema=prisma/schema.prisma
RUN npm run build --workspace=shared && npm run build --workspace=backend

ENV NODE_ENV=production
EXPOSE 4000
CMD ["sh", "-c", "npx prisma db push --schema=prisma/schema.prisma && npx tsx prisma/seed.ts && node backend/dist/server.js"]
