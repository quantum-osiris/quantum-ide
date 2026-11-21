# Hardened non-root container image for the OSIRIS Worker Fleet (Sprint 5 / S5-04)
# Runs:
#   - scripts/osiris-cli-worker.mjs       (sandboxed NDJSON CLI HTTP worker)
#   - scripts/osiris-queue-worker.mjs     (distributed async queue consumer)
#   - scripts/osiris-verifier-worker.mjs  (independent HMAC disposition verifier)
#   - scripts/osiris-oauth-refresh-worker.mjs (scheduled OAuth token refresher)
FROM node:24-alpine AS runtime

RUN addgroup -g 10001 -S osiris \
  && adduser -u 10001 -S -G osiris -h /home/osiris osiris \
  && mkdir -p /app /var/lib/osiris/workspaces \
  && chown -R osiris:osiris /app /var/lib/osiris

WORKDIR /app

COPY --chown=osiris:osiris package.json pnpm-lock.yaml ./
COPY --chown=osiris:osiris scripts/osiris-cli-worker.mjs scripts/osiris-queue-worker.mjs scripts/osiris-verifier-worker.mjs scripts/osiris-oauth-refresh-worker.mjs ./scripts/

ENV NODE_ENV=production \
    OSIRIS_CLI_WORKER_HOST=0.0.0.0 \
    OSIRIS_CLI_WORKER_PORT=8790 \
    OSIRIS_WORKSPACE_ROOT=/var/lib/osiris/workspaces

USER osiris
EXPOSE 8790

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.OSIRIS_CLI_WORKER_PORT||8790)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "scripts/osiris-cli-worker.mjs"]
