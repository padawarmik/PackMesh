ARG BASE_REGISTRY=
FROM ${BASE_REGISTRY}node:24-bookworm-slim AS dashboard
WORKDIR /build/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build && test -s dist/index.html

FROM ${BASE_REGISTRY}rust:bookworm AS server
WORKDIR /build
COPY Cargo.toml Cargo.lock build.rs ./
COPY migrations/ migrations/
COPY src/ src/
RUN cargo build --release --locked --bin packmesh-server

FROM ${BASE_REGISTRY}debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# Renovate finds the release notes through this label.
LABEL org.opencontainers.image.source=https://github.com/padawarmik/PackMesh
WORKDIR /app
COPY --from=server /build/target/release/packmesh-server /usr/local/bin/packmesh-server
COPY --from=dashboard /build/web/dist/ /app/web/
ENV PACKMESH_BIND=0.0.0.0 PACKMESH_WEB_DIR=/app/web
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["packmesh-server"]
CMD ["serve", "8080"]
