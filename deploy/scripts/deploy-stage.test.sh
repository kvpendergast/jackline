#!/usr/bin/env bash
# Stage and disk-guard checks for remote-deploy.sh. No Docker daemon.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="${ROOT}/deploy/scripts/remote-deploy.sh"

fail=0
expect() {
  local name="$1"
  local got="$2"
  local want="$3"
  if [[ "${got}" != "${want}" ]]; then
    echo "FAIL ${name}: got [${got}] want [${want}]" >&2
    fail=1
  else
    echo "ok ${name}"
  fi
}

if ! grep -q 'JACKLINE_DEPLOY_STAGE' "${SCRIPT}"; then
  echo "FAIL missing JACKLINE_DEPLOY_STAGE" >&2
  fail=1
else
  echo "ok stage-env"
fi

if grep -q 'docker image prune -af >/dev/null' "${SCRIPT}" && grep -q 'free_disk_for_pull' "${SCRIPT}"; then
  echo "ok aggressive-prune-still-present-for-low-disk"
else
  echo "FAIL aggressive prune helper missing" >&2
  fail=1
fi

if grep -q 'docker image prune -f' "${SCRIPT}" && grep -q 'IMAGE_KEEP_HOURS' "${SCRIPT}"; then
  echo "ok post-roll-prune"
else
  echo "FAIL post-roll prune missing" >&2
  fail=1
fi

# Invalid stage must fail before any deploy work.
set +e
out="$(JACKLINE_DEPLOY_STAGE=nope bash "${SCRIPT}" 2>&1)"
rc=$?
set -e
expect "bad-stage-exit" "${rc}" "1"
if [[ "${out}" != *"JACKLINE_DEPLOY_STAGE=nope"* ]]; then
  echo "FAIL bad-stage-message: ${out}" >&2
  fail=1
else
  echo "ok bad-stage-message"
fi

BACKUP="${ROOT}/deploy/scripts/ci-cloudsql-backup.sh"
set +e
out="$(GCP_PROJECT_ID=example CLOUD_SQL_INSTANCE_NAME=example bash "${BACKUP}" nope 2>&1)"
rc=$?
set -e
expect "bad-backup-mode-exit" "${rc}" "1"
if [[ "${out}" != *"unknown backup mode"* ]]; then
  echo "FAIL bad-backup-mode-message: ${out}" >&2
  fail=1
else
  echo "ok bad-backup-mode"
fi

if [[ "${fail}" -ne 0 ]]; then
  echo "deploy-stage tests failed" >&2
  exit 1
fi
echo "deploy-stage tests passed"
