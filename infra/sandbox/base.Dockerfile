# Shared sandbox base (MC-2, docs/sandbox.md). Every language image builds on it.
# Holds what every run needs: Node (for the Agent SDK and the runner), git, the unprivileged
# sandbox user and the runner itself. Build: pnpm sandbox:images
FROM node:26-bookworm-slim
# Pinned; at least 7 days old when chosen (supply-chain rule, same as minimumReleaseAge).
ARG CLAUDE_AGENT_SDK_VERSION=0.3.332
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 10001 sandbox \
 && useradd -u 10001 -g 10001 -d /home/sandbox -s /bin/sh sandbox \
 && mkdir -p /workspace /home/sandbox /opt/aiem \
 && chown 10001:10001 /workspace /home/sandbox \
 && cd /opt/aiem \
 && npm install --omit=dev --no-audit --no-fund --no-save \
      "@anthropic-ai/claude-agent-sdk@${CLAUDE_AGENT_SDK_VERSION}" \
 && npm cache clean --force
COPY agent-runner.mjs /opt/aiem/agent-runner.mjs
ENV HOME=/home/sandbox \
    npm_config_cache=/home/sandbox/.npm \
    CI=1
WORKDIR /workspace
USER 10001:10001
CMD ["sh"]
