# Go sandbox image (MC-3, docs/languages.md). Build: pnpm sandbox:images:go
# The Go toolchain from the official image, on the shared base: same unprivileged user,
# read-only root, no capabilities.
ARG BASE_IMAGE=aiem/sandbox-base:1
ARG GO_IMAGE=golang:1.27.4-bookworm
FROM ${GO_IMAGE} AS go
FROM ${BASE_IMAGE}
USER root
COPY --from=go /usr/local/go /usr/local/go
# The runner sets PATH itself (/usr/local/bin:/usr/bin:/bin), so the tools live there too.
RUN ln -s /usr/local/go/bin/go /usr/local/bin/go && ln -s /usr/local/go/bin/gofmt /usr/local/bin/gofmt
# Modules come only from the module proxy (checked against the checksum database), through the
# egress proxy, into the run's own home. No toolchain downloads, no C compiler.
ENV GOTOOLCHAIN=local \
    GOPROXY=https://proxy.golang.org \
    GOSUMDB=sum.golang.org \
    CGO_ENABLED=0 \
    GOPATH=/home/sandbox/go \
    GOCACHE=/home/sandbox/.cache/go-build \
    # /tmp and the home are mounted noexec; test binaries are built and run in the workspace
    # (outside the repository, removed afterwards).
    GOTMPDIR=/workspace \
    GOFLAGS=-modcacherw
WORKDIR /workspace
USER 10001:10001
# Build-time check, as the sandbox user: a module builds and tests without network.
RUN mkdir -p /tmp/check && cd /tmp/check \
 && printf 'module example.com/check\n\ngo 1.21\n' > go.mod \
 && printf 'package check\n\nfunc One() int { return 1 }\n' > check.go \
 && printf 'package check\n\nimport "testing"\n\nfunc TestOne(t *testing.T) {\n\tif One() != 1 {\n\t\tt.Fatal("one")\n\t}\n}\n' > check_test.go \
 && go test ./... \
 && cd / && rm -rf /tmp/check /home/sandbox/go /home/sandbox/.cache
