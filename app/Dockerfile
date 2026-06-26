FROM node:22-alpine AS builder
WORKDIR /build
COPY package.json pnpm-lock.yaml ./
RUN npm install -g pnpm@10.12.1
RUN pnpm install --frozen-lockfile
COPY src/ ./src/
COPY nest-cli.json tsconfig.json tsconfig.build.json ./
RUN pnpm run build

FROM node:22-alpine AS runner
WORKDIR /app
COPY --from=builder /build/node_modules ./node_modules
COPY --from=builder /build/dist ./dist
COPY package.json ./
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "dist/main"]
