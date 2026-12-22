# Backup runner: pg_dump of the same major version as the server, the AWS CLI
# for off-site copies, and openssl for optional encryption at rest.
FROM pgvector/pgvector:pg16
RUN apt-get update \
 && apt-get install -y --no-install-recommends awscli openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY scripts/backup.sh scripts/restore-drill.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/backup.sh /usr/local/bin/restore-drill.sh
ENTRYPOINT ["/usr/local/bin/backup.sh", "--daemon"]
