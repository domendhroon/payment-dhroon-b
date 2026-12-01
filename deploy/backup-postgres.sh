#!/usr/bin/env bash
set -euo pipefail

# Hostinger VPS (Ubuntu 24.04) PostgreSQL Encrypted/Compressed Backup Script
BACKUP_DIR="${BACKUP_DIR:-/var/backups/payledger}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/payledger_${TIMESTAMP}.sql.gz"

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

docker exec payledger-postgres pg_dump -U "${POSTGRES_USER:-payledger}" -d "${POSTGRES_DB:-payledger}" --no-owner --clean --if-exists | gzip > "${OUT_FILE}"
chmod 600 "${OUT_FILE}"

find "${BACKUP_DIR}" -type f -name "payledger_*.sql.gz" -mtime +"${RETENTION_DAYS}" -delete
echo "Backup completed: ${OUT_FILE}"
