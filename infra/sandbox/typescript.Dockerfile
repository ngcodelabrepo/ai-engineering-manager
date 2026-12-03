# TypeScript sandbox image (docs/sandbox.md). Build: pnpm sandbox:images
# Agents' install, build and test commands run here as an unprivileged user, read-only root.
FROM node:25-bookworm-slim
ARG PNPM_VERSION=10.28.0
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g "pnpm@${PNPM_VERSION}" \
 && npm cache clean --force \
 && groupadd -g 10001 sandbox \
 && useradd -u 10001 -g 10001 -d /home/sandbox -s /bin/sh sandbox \
 && mkdir -p /workspace /home/sandbox \
 && chown 10001:10001 /workspace /home/sandbox
ENV HOME=/home/sandbox \
    PNPM_HOME=/home/sandbox/.pnpm \
    npm_config_cache=/home/sandbox/.npm \
    CI=1
WORKDIR /workspace
USER 10001:10001
CMD ["sh"]
