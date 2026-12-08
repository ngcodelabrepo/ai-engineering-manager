# Python sandbox image (MC-3, docs/languages.md). Build: pnpm sandbox:images:python
# Python 3 from Debian, pytest, uv and ruff (MC-4 analysis), on the shared base: same unprivileged user, read-only
# root, no capabilities.
ARG BASE_IMAGE=aiem/sandbox-base:1
FROM ${BASE_IMAGE}
# Pinned; at least 7 days old when chosen (supply-chain rule).
ARG PYTEST_VERSION=8.3.4
ARG UV_VERSION=0.5.11
ARG RUFF_VERSION=0.8.4
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip python3-venv python-is-python3 \
 && rm -rf /var/lib/apt/lists/* \
 && python -m pip install --no-cache-dir --break-system-packages \
      "pytest==${PYTEST_VERSION}" "uv==${UV_VERSION}" "ruff==${RUFF_VERSION}"
# A run installs its packages into its own home (tmpfs), through the egress proxy:
# pip as a user install, uv into a project environment outside the repository.
ENV PIP_USER=1 \
    PIP_BREAK_SYSTEM_PACKAGES=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_CACHE_DIR=/home/sandbox/.cache/pip \
    PYTHONUSERBASE=/home/sandbox/.local \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTEST_ADDOPTS="-p no:cacheprovider" \
    UV_CACHE_DIR=/home/sandbox/.cache/uv \
    UV_PROJECT_ENVIRONMENT=/home/sandbox/.venv \
    UV_PYTHON_DOWNLOADS=never \
    UV_PYTHON_PREFERENCE=only-system
WORKDIR /workspace
USER 10001:10001
# Build-time check, as the sandbox user: the tools run without writing outside its home.
RUN python -m pytest --version && uv --version && ruff --version && rm -rf /home/sandbox/.cache /home/sandbox/.local
