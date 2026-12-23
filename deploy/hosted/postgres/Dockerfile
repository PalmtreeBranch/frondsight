FROM postgres:17-bookworm
# The certificates are for the way to the storage, which is always encrypted.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates pgbackrest && rm -rf /var/lib/apt/lists/*
COPY --chmod=755 init.sh /docker-entrypoint-initdb.d/
COPY --chmod=755 backup.sh /usr/local/bin/backup
