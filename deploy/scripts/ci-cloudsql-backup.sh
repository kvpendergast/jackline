#!/usr/bin/env bash
# Create a Cloud SQL on-demand backup before app deploy, then prune old on-demand
# backups so pre-deploy snapshots do not accumulate without bound.
#
# Modes:
#   (default)  create, wait, prune — same blocking behavior as before
#   start      create with --async and write the operation name to BACKUP_OP_FILE
#   wait       wait for that operation, then prune
#
# Required env:
#   GCP_PROJECT_ID
#   CLOUD_SQL_INSTANCE_NAME   e.g. jackline-db (from pulumi stack output)
#
# Optional:
#   GIT_SHA                              included in backup description
#   JACKLINE_CLOUDSQL_ON_DEMAND_KEEP     on-demand backups to retain (default: 7)
#   BACKUP_OP_FILE                       required for start/wait
#   JACKLINE_CLOUDSQL_BACKUP_TIMEOUT     wait ceiling in seconds (default: 600)
set -euo pipefail

: "${GCP_PROJECT_ID:?GCP_PROJECT_ID is required}"
: "${CLOUD_SQL_INSTANCE_NAME:?CLOUD_SQL_INSTANCE_NAME is required}"

KEEP="${JACKLINE_CLOUDSQL_ON_DEMAND_KEEP:-7}"
TIMEOUT="${JACKLINE_CLOUDSQL_BACKUP_TIMEOUT:-600}"
MODE="${1:-all}"
DESC="pre-deploy"
if [[ -n "${GIT_SHA:-}" ]]; then
  DESC="pre-deploy ${GIT_SHA}"
fi

prune_backups() {
  echo "Pruning on-demand backups (keeping newest ${KEEP})…"
  mapfile -t ON_DEMAND < <(
    gcloud sql backups list \
      --project="${GCP_PROJECT_ID}" \
      --instance="${CLOUD_SQL_INSTANCE_NAME}" \
      --filter="type=ON_DEMAND" \
      --sort-by="~endTime" \
      --format="value(id)" 2>/dev/null || true
  )

  if ((${#ON_DEMAND[@]} > KEEP)); then
    local id
    for id in "${ON_DEMAND[@]:KEEP}"; do
      [[ -z "${id}" ]] && continue
      echo "Deleting old on-demand backup ${id}"
      gcloud sql backups delete "${id}" \
        --project="${GCP_PROJECT_ID}" \
        --instance="${CLOUD_SQL_INSTANCE_NAME}" \
        --quiet
    done
  else
    echo "On-demand backup count ${#ON_DEMAND[@]} — nothing to prune"
  fi
}

start_backup() {
  local async="$1"
  echo "Cloud SQL on-demand backup (${DESC})"
  if [[ "${async}" == "1" ]]; then
    : "${BACKUP_OP_FILE:?BACKUP_OP_FILE is required for async backup start}"
    local op
    op="$(
      gcloud sql backups create \
        --project="${GCP_PROJECT_ID}" \
        --instance="${CLOUD_SQL_INSTANCE_NAME}" \
        --description="${DESC}" \
        --async \
        --format="value(name)"
    )"
    if [[ -z "${op}" ]]; then
      echo "error: Cloud SQL backup did not return an operation name" >&2
      exit 1
    fi
    printf '%s\n' "${op}" >"${BACKUP_OP_FILE}"
    echo "Cloud SQL backup started"
    return 0
  fi

  gcloud sql backups create \
    --project="${GCP_PROJECT_ID}" \
    --instance="${CLOUD_SQL_INSTANCE_NAME}" \
    --description="${DESC}" \
    --quiet
  echo "Cloud SQL backup complete"
}

wait_backup() {
  : "${BACKUP_OP_FILE:?BACKUP_OP_FILE is required for backup wait}"
  if [[ ! -f "${BACKUP_OP_FILE}" ]]; then
    echo "error: backup operation file ${BACKUP_OP_FILE} is missing" >&2
    exit 1
  fi
  local op
  op="$(tr -d '\r\n' <"${BACKUP_OP_FILE}")"
  if [[ -z "${op}" ]]; then
    echo "error: backup operation name is empty" >&2
    exit 1
  fi
  echo "Waiting for Cloud SQL backup to finish (timeout ${TIMEOUT}s)"
  if ! gcloud sql operations wait "${op}" \
    --project="${GCP_PROJECT_ID}" \
    --timeout="${TIMEOUT}"; then
    echo "error: Cloud SQL backup failed or did not finish within ${TIMEOUT}s" >&2
    exit 1
  fi
  echo "Cloud SQL backup complete"
}

case "${MODE}" in
  start)
    start_backup 1
    ;;
  wait)
    wait_backup
    prune_backups
    ;;
  all)
    start_backup 0
    prune_backups
    ;;
  *)
    echo "error: unknown backup mode ${MODE} (want start, wait, or all)" >&2
    exit 1
    ;;
esac
