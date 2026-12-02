# Stage 1: Build React + Vite frontend (embedded into Rust binary via rust-embed)
FROM node:22-alpine AS web-builder
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# Stage 2: Build compact static Rust binary for musl
FROM rust:1-alpine AS rust-builder
RUN apk add --no-cache build-base pkgconfig
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY src/ ./src/
COPY migrations/ ./migrations/
COPY --from=web-builder /app/web/dist ./web/dist
RUN cargo build --release --locked

# Stage 3: Minimal Alpine runtime (< 40 MB)
FROM alpine:3.21 AS runtime
RUN apk add --no-cache ca-certificates tzdata \
    && addgroup -S alblaster \
    && adduser -S -G alblaster alblaster \
    && mkdir -p /data/sessions \
    && chown -R alblaster:alblaster /data

COPY --from=rust-builder /app/target/release/al-blaster /usr/local/bin/al-blaster

ENV HOST=0.0.0.0 \
    PORT=16969 \
    DATABASE_URL=sqlite:///data/al-blaster.db?mode=rwc \
    SESSIONS_DIR=/data/sessions \
    RUNNING_IN_DOCKER=1

WORKDIR /data
VOLUME ["/data"]
EXPOSE 16969

USER alblaster

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1:16969/api/health >/dev/null || exit 1

CMD ["al-blaster"]
