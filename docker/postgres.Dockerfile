# Example: --build-arg POSTGRES_BASE=postgres:15-bookworm@sha256:REVIEWED_DIGEST
# Match the source server's major before selecting the base image.
ARG POSTGRES_BASE
FROM ${POSTGRES_BASE}
COPY --chmod=755 docker/postgres-init.sh /docker-entrypoint-initdb.d/10-botlog.sh
