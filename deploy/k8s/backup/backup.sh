#!/bin/sh
# Dump Postgres, encrypt with OpenSSL AES-256-CBC (PBKDF2), write to /backup.
# Upload is a second container (see backup-cronjob.yaml).
set -eu

: "${DATABASE_URL:?DATABASE_URL is required}"
: "${BACKUP_ENCRYPTION_PASSPHRASE:?BACKUP_ENCRYPTION_PASSPHRASE is required}"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
dump="/backup/jackline-${stamp}.dump"
enc="${dump}.enc"

pg_dump --format=custom --no-owner --file="${dump}" "${DATABASE_URL}"
openssl enc -aes-256-cbc -pbkdf2 -salt \
  -in "${dump}" \
  -out "${enc}" \
  -pass env:BACKUP_ENCRYPTION_PASSPHRASE
rm -f "${dump}"
printf '%s\n' "${enc}" > /backup/LATEST
echo "wrote encrypted dump ${enc}"
