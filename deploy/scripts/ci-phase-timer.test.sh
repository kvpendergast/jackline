#!/usr/bin/env bash
# Unit tests for ci-phase-timer.sh. No cloud credentials or SSH.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=deploy/scripts/ci-phase-timer.sh
source "${ROOT}/deploy/scripts/ci-phase-timer.sh"

fail=0
expect_contains() {
  local name="$1"
  local haystack="$2"
  local needle="$3"
  if [[ "${haystack}" != *"${needle}"* ]]; then
    echo "FAIL ${name}: missing [${needle}] in:" >&2
    echo "${haystack}" >&2
    fail=1
  else
    echo "ok ${name}"
  fi
}

out="$(
  CI_TIMING_READY=0
  ci_phase_begin alpha
  sleep 1
  ci_phase_end 0
  ci_phase_begin beta
  ci_phase_end 0
  ci_phase_summary
)"

expect_contains "group-begin" "${out}" "::group::alpha"
expect_contains "start-line" "${out}" "=== phase alpha start "
expect_contains "end-elapsed" "${out}" "elapsed="
expect_contains "end-utc" "${out}" "Z elapsed="
expect_contains "summary-header" "${out}" "=== phase summary "
expect_contains "summary-alpha" "${out}" "alpha"
expect_contains "summary-beta" "${out}" "beta"
expect_contains "summary-wall" "${out}" "deploy-app-on-vm"
expect_contains "endgroup" "${out}" "::endgroup::"

# Nested begin closes the previous phase instead of dropping it.
out="$(
  CI_TIMING_READY=0
  CI_PHASE_LOG=()
  CI_PHASE_NAME=""
  CI_DEPLOY_START=$SECONDS
  ci_phase_begin first
  ci_phase_begin second
  ci_phase_end 0
  ci_phase_summary
)"
expect_contains "nested-closes-first" "${out}" "=== phase first end "
expect_contains "nested-second" "${out}" "=== phase second end "

if [[ "${fail}" -ne 0 ]]; then
  echo "ci-phase-timer tests failed" >&2
  exit 1
fi
echo "ci-phase-timer tests passed"
