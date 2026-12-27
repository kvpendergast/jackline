#!/usr/bin/env bash
# Timing helper tests for remote-deploy.sh. No Docker daemon.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="${ROOT}/deploy/scripts/remote-deploy.sh"
LIB="$(mktemp)"
trap 'rm -f "${LIB}"' EXIT

if ! grep -q '^# BEGIN deploy-timing$' "${SCRIPT}" || ! grep -q '^# END deploy-timing$' "${SCRIPT}"; then
  echo "missing deploy-timing markers in ${SCRIPT}" >&2
  exit 1
fi
sed -n '/^# BEGIN deploy-timing$/,/^# END deploy-timing$/p' "${SCRIPT}" >"${LIB}"
# shellcheck source=/dev/null
source "${LIB}"

fail=0
expect_contains() {
  local name="$1"
  local haystack="$2"
  local needle="$3"
  if [[ "${haystack}" != *"${needle}"* ]]; then
    echo "FAIL ${name}: missing [${needle}]" >&2
    echo "${haystack}" >&2
    fail=1
  else
    echo "ok ${name}"
  fi
}

DEPLOY_START=$SECONDS
PHASE_LOG=()
PHASE_NAME=""
# These are read by the sourced timing helpers.
: "${DEPLOY_START}" "${PHASE_NAME}" "${PHASE_LOG[*]-}"
out="$(
  phase_begin pull
  sleep 1
  phase_end
  phase_begin migrate
  phase_end 0
  span_begin pull-api
  span_end pull-api "${SECONDS}" 0
  print_phase_summary
)"

expect_contains "group" "${out}" "::group::phase pull"
expect_contains "start" "${out}" "=== phase pull start "
expect_contains "elapsed" "${out}" "elapsed="
expect_contains "span" "${out}" "=== span pull-api start "
expect_contains "summary" "${out}" "=== phase summary "
expect_contains "summary-pull" "${out}" "pull"
expect_contains "summary-migrate" "${out}" "migrate"
expect_contains "wall" "${out}" "remote-deploy"

if [[ "${fail}" -ne 0 ]]; then
  echo "deploy-timing tests failed" >&2
  exit 1
fi
echo "deploy-timing tests passed"
