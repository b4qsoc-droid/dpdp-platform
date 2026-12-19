# Operations tooling image: encrypted Postgres and object-store backups, restore, and the restore drill.
# Provider-neutral. Contains pg_dump / pg_restore 18 (matches the server), age (file encryption) and the
# AWS CLI (talks to any S3-compatible store). No application code. Runs as an unprivileged user.
#
#   docker build -f infrastructure/backup/Dockerfile -t dpdp-ops:local infrastructure/backup
ARG ALPINE_IMAGE=alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
FROM ${ALPINE_IMAGE}
# Exact versions (Alpine 3.25). Bump deliberately; the restore drill must pass after a bump.
RUN apk add --no-cache --upgrade \
      bash=5.3.9-r2 \
      coreutils=9.11-r3 \
      postgresql18-client=18.7-r1 \
      age=1.4.0-r0 \
      aws-cli=2.40.2-r0 \
      busybox=1.38.0-r13 \
      busybox-binsh=1.38.0-r13 \
      ssl_client=1.38.0-r13 \
 && addgroup -S -g 10001 ops && adduser -S -u 10001 -G ops ops \
 && mkdir -p /backups /ops && chown ops:ops /backups
COPY --chmod=0755 bin/ /ops/
ENV PATH="/ops:${PATH}"
USER ops
WORKDIR /backups
ENTRYPOINT ["/ops/ops"]
CMD ["help"]
