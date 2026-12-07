# TypeScript / Node.js sandbox image (docs/sandbox.md). Build: pnpm sandbox:images
# Agents' install, build and test commands run here as an unprivileged user, read-only root.
ARG BASE_IMAGE=aiem/sandbox-base:1
FROM ${BASE_IMAGE}
ARG PNPM_VERSION=10.28.0
USER root
RUN npm install -g "pnpm@${PNPM_VERSION}" && npm cache clean --force
ENV PNPM_HOME=/home/sandbox/.pnpm
USER 10001:10001
