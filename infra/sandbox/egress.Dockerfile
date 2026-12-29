# Egress proxy for sandbox runs (docs/sandbox.md). Build: pnpm sandbox:images
FROM node:26-alpine
RUN addgroup -S -g 10002 egress && adduser -S -D -H -u 10002 -G egress egress
WORKDIR /app
COPY egress-proxy.mjs /app/egress-proxy.mjs
USER 10002:10002
EXPOSE 3128
ENTRYPOINT ["node", "/app/egress-proxy.mjs"]
