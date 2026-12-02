
FROM node:24-alpine AS builder

WORKDIR /app

COPY package*.json ./

RUN npm ci

COPY . .

ENV DATABASE_URL="mysql://build:build-only@localhost:3306/build_db"

RUN npx prisma generate

RUN npm run build


# Production stage
FROM node:24-alpine AS production
LABEL org.opencontainers.image.source="https://github.com/rubel6610/Slimza-backend"
WORKDIR /app

ENV NODE_ENV=production PORT=5173

COPY package*.json ./

RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder --chown=node:node /app/dist ./dist
COPY --chown=node:node prisma ./prisma
COPY --chown=node:node prisma.config.ts ./
# Uploaded files live in MinIO (S3_*), not on disk.

USER node

EXPOSE 5173

HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:5173/health || exit 1

CMD ["sh", "-c", "npx prisma migrate deploy && node dist/main.js"]