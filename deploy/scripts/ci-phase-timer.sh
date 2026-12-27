#!/usr/bin/env bash
# Phase timer for the Deploy prod "Deploy app on VM" step.
# Source this file; do not execute it. Prints UTC timestamps and elapsed
# seconds. Does not change deploy commands, retries, or sleeps.
#
# Usage:
#   source deploy/scripts/ci-phase-timer.sh
#   ci_timing_init
#   ci_phase_begin cloudsql-backup
#   ...
#   ci_phase_end

ci_utc() {
  date -u +%Y-%m-%dT%H:%M:%SZ
}

ci_timing_init() {
  CI_PHASE_NAME=""
  CI_PHASE_START=0
  CI_PHASE_LOG=()
  CI_DEPLOY_START=$SECONDS
  CI_TIMING_READY=1
  trap 'ci_timing_on_exit' EXIT
}

ci_phase_begin() {
  local name="$1"
  if [[ -n "${CI_PHASE_NAME:-}" ]]; then
    ci_phase_end 0
  fi
  CI_PHASE_NAME="${name}"
  CI_PHASE_START=$SECONDS
  echo "::group::${CI_PHASE_NAME}"
  echo "=== phase ${CI_PHASE_NAME} start $(ci_utc) ==="
}

ci_phase_end() {
  local rc="${1:-0}"
  local elapsed
  if [[ -z "${CI_PHASE_NAME:-}" ]]; then
    return 0
  fi
  elapsed=$((SECONDS - CI_PHASE_START))
  echo "=== phase ${CI_PHASE_NAME} end $(ci_utc) elapsed=${elapsed}s exit=${rc} ==="
  CI_PHASE_LOG+=("${CI_PHASE_NAME}:${elapsed}")
  echo "::endgroup::"
  CI_PHASE_NAME=""
  CI_PHASE_START=0
}

ci_phase_summary() {
  local entry name elapsed total=0 wall
  echo "::group::phase-summary"
  echo "=== phase summary $(ci_utc) ==="
  printf '%-28s %8s\n' "phase" "seconds"
  for entry in "${CI_PHASE_LOG[@]+"${CI_PHASE_LOG[@]}"}"; do
    [[ -z "${entry}" ]] && continue
    name="${entry%%:*}"
    elapsed="${entry##*:}"
    printf '%-28s %8s\n' "${name}" "${elapsed}"
    total=$((total + elapsed))
  done
  wall=$((SECONDS - ${CI_DEPLOY_START:-$SECONDS}))
  printf '%-28s %8s\n' "sum-of-phases" "${total}"
  printf '%-28s %8s\n' "deploy-app-on-vm" "${wall}"
  echo "::endgroup::"
}

ci_timing_on_exit() {
  local rc=$?
  if [[ "${CI_TIMING_READY:-0}" != "1" ]]; then
    exit "${rc}"
  fi
  if [[ -n "${CI_PHASE_NAME:-}" ]]; then
    ci_phase_end "${rc}" || true
  fi
  ci_phase_summary || true
  exit "${rc}"
}
