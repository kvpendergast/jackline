#!/usr/bin/env bash
# Update Jackline on a VM (CI via gcloud compute ssh / scp, or manual).
#
# Default mode: pull every service image in parallel, then rolling cutover.
# Fallback:     JACKLINE_BUILD_ON_VM=1 builds images locally (slow on small VMs).
#
# Running containers keep serving during the pull. A service is not restarted
# when its image ID (config digest, not the registry manifest digest) matches
# the pulled image AND its effective compose config hash matches the label
# dev.jackline.effective-config-sha on the running container. That hash covers
# the rendered Compose service JSON plus the contents of bind-mounted host
# files (Caddyfile, otel-collector config, …). Compose JSON only records the
# mount path, and git replaces those files with a new inode, so a path-only
# hash would skip the recreate and leave the container on the stale inode.
# Manifest digests change every build because OCI annotations carry the git
# SHA; image IDs do not, once images are built reproducibly. Compose's own
# com.docker.compose.config-hash cannot be used for this: it includes the
# image tag, and .env.prod injects JACKLINE_*_IMAGE=…:sha-<commit> into
# api/gateway/migrate, so that hash changes on every deploy.
#
# Migrations are one-shot (`compose run --rm` leaves nothing to label). The
# last successful image ID and config hash are stored in
# ${ROOT}/.jackline-migrate-state. Migrations run when that record is missing
# or either value changed.
#
# Rolling cutover (services that did change) — the live container is never
# replaced in place:
#   1. Pull (or build) new images. Running containers keep serving the old image.
#   2. `compose up --scale=2 --no-recreate` starts a *second* replica from the
#      new image. Compose will not recreate the existing replica.
#   3. Wait until Docker health (compose/Dockerfile HEALTHCHECK) is `healthy`
#      on that new replica. Caddy's active checks skip it until /health is OK.
#   4. Only then stop/remove the old replica.
# If the new replica never becomes healthy, it is deleted and the old replica
# keeps serving. A cancelled CI SSH session cannot SIGKILL the deploy: the
# script re-execs under systemd-run (unit=jackline-deploy). Stdout stays on
# the journal — do not add systemd-run --pipe; a dropped SSH session closes
# the pipe and can SIGPIPE the unit. The parent follows the journal so CI
# still sees phase timings.
#
# Skip decision tests (no Docker): bash deploy/scripts/deploy-skip.test.sh
#
# Env:
#   JACKLINE_ROOT       Install directory (default: /opt/jackline)
#   GIT_REPO            Clone URL if ROOT is not yet a git checkout (required then)
#   GIT_SHA             Commit to check out (preferred in CI)
#   GIT_REF             Branch/ref when GIT_SHA is unset (default: main)
#   GITHUB_TOKEN_FILE   Optional path to a token file (read once, then shredded)
#   GITHUB_TOKEN        Optional token in env (prefer TOKEN_FILE — avoids argv leaks)
#   ENV_PROD_SRC        Optional path to a rendered .env.prod to install at ROOT
#   JACKLINE_BUILD_ON_VM  Set to 1 to build images on the VM instead of pulling
#   JACKLINE_FORCE_ROLL Set to 1 to roll every service even when image and config match
#   JACKLINE_DEPLOY_INNER  Set by systemd-run re-exec (do not set manually)
#   JACKLINE_DEPLOY_STAGE  all (default) | pull | roll
#                          CI uses pull, waits for the Cloud SQL backup, then roll.
set -euo pipefail

ROOT="${JACKLINE_ROOT:-/opt/jackline}"
REF="${GIT_REF:-main}"
TOKEN=""
ASKPASS=""
COMPOSE_FILE="deploy/compose.prod.yml"
COMPOSE_OTEL_FILE="deploy/compose.otel.yml"
HEALTH_TIMEOUT="${JACKLINE_HEALTH_TIMEOUT:-240}"
DEPLOY_STAGE="${JACKLINE_DEPLOY_STAGE:-all}"
DISK_GUARD_KB="${JACKLINE_DISK_GUARD_KB:-2097152}"
IMAGE_KEEP_HOURS="${JACKLINE_IMAGE_KEEP_HOURS:-168}"

case "${DEPLOY_STAGE}" in
  all|pull|roll) ;;
  *)
    echo "error: JACKLINE_DEPLOY_STAGE=${DEPLOY_STAGE} (want all, pull, or roll)" >&2
    exit 1
    ;;
esac

# Re-exec under systemd so a cancelled CI SSH session does not SIGKILL docker builds.
if [[ -z "${JACKLINE_DEPLOY_INNER:-}" && -d /run/systemd/system ]] && command -v systemd-run >/dev/null 2>&1; then
  if systemctl is-active --quiet jackline-deploy.service 2>/dev/null; then
    echo "Another deploy is running; waiting for jackline-deploy.service to finish…"
    deadline=$((SECONDS + 7200))
    while systemctl is-active --quiet jackline-deploy.service 2>/dev/null; do
      if (( SECONDS >= deadline )); then
        echo "error: timed out waiting for jackline-deploy.service" >&2
        systemctl status jackline-deploy.service --no-pager >&2 || true
        journalctl -u jackline-deploy.service -n 200 --no-pager >&2 || true
        exit 1
      fi
      sleep 10
    done
  fi
  systemctl reset-failed jackline-deploy.service 2>/dev/null || true
  # Stale leftover unit can block a same-named transient start.
  systemctl stop jackline-deploy.service 2>/dev/null || true
  extra=()
  for k in GIT_SHA GIT_REPO GIT_REF ENV_PROD_SRC GITHUB_TOKEN_FILE GITHUB_TOKEN JACKLINE_ROOT JACKLINE_HEALTH_TIMEOUT JACKLINE_BUILD_ON_VM JACKLINE_FORCE_ROLL JACKLINE_DEPLOY_STAGE JACKLINE_DISK_GUARD_KB JACKLINE_IMAGE_KEEP_HOURS; do
    if [[ -n "${!k:-}" ]]; then
      extra+=(-E "${k}=${!k}")
    fi
  done
  echo "Re-executing under systemd-run (unit=jackline-deploy)…"
  set +e
  # No --pipe: it would forward stdout to this SSH session, and a cancelled
  # CI job would SIGPIPE the unit. Replay the journal after --wait so GitHub
  # Actions still sees phase timings. --collect unloads the unit, not the log.
  journal_since="$(date -u '+%Y-%m-%d %H:%M:%S UTC')"
  systemd_start=$SECONDS
  echo "=== span systemd-run start $(date -u +%Y-%m-%dT%H:%M:%SZ) ==="
  systemd-run --wait --collect --unit=jackline-deploy \
    --property=Type=oneshot \
    --property=TimeoutStartSec=2h \
    --property=KillMode=mixed \
    -E JACKLINE_DEPLOY_INNER=1 \
    "${extra[@]}" \
    /bin/bash "$(readlink -f "$0")"
  rc=$?
  echo "=== span systemd-run end $(date -u +%Y-%m-%dT%H:%M:%SZ) elapsed=$((SECONDS - systemd_start))s exit=${rc} ==="
  echo "=== jackline-deploy journal ==="
  journal_dump="$(journalctl -u jackline-deploy.service --since "${journal_since}" -o cat --no-pager 2>/dev/null || true)"
  if [[ -n "${journal_dump}" ]]; then
    printf '%s\n' "${journal_dump}"
  else
    journalctl -u jackline-deploy.service -n 2000 -o cat --no-pager || true
  fi
  set -e
  if [[ "${rc}" -ne 0 ]]; then
    echo "error: jackline-deploy.service failed (exit ${rc})" >&2
    systemctl status jackline-deploy.service --no-pager >&2 || true
    echo "=== jackline-deploy journal (last 200) ===" >&2
    journalctl -u jackline-deploy.service -n 200 --no-pager >&2 || true
    exit "${rc}"
  fi
  exit 0
fi

cleanup() {
  if [[ -n "${ASKPASS}" && -f "${ASKPASS}" ]]; then
    shred -u "${ASKPASS}" 2>/dev/null || rm -f "${ASKPASS}"
  fi
  unset TOKEN GITHUB_TOKEN GIT_ASKPASS GIT_TERMINAL_PROMPT || true
  # Pull stage leaves the token for the later roll stage in the same CI deploy.
  if [[ "${DEPLOY_STAGE}" != "pull" && -n "${GITHUB_TOKEN_FILE:-}" && -f "${GITHUB_TOKEN_FILE}" ]]; then
    shred -u "${GITHUB_TOKEN_FILE}" 2>/dev/null || rm -f "${GITHUB_TOKEN_FILE}"
  fi
}
# BEGIN deploy-timing
# PHASE_NAME is set only while a timed phase is in progress. On failure,
# set -e exits before phase_end; this trap still records the elapsed time.
PHASE_NAME=""
PHASE_START=0
PHASE_LOG=()
SUMMARY_PRINTED=0
utc_now() {
  date -u +%Y-%m-%dT%H:%M:%SZ
}

print_phase_summary() {
  local entry name elapsed total=0 wall
  echo "::group::phase-summary"
  echo "=== phase summary $(utc_now) ==="
  printf '%-28s %8s\n' "phase" "seconds"
  for entry in "${PHASE_LOG[@]+"${PHASE_LOG[@]}"}"; do
    [[ -z "${entry}" ]] && continue
    name="${entry%%:*}"
    elapsed="${entry##*:}"
    printf '%-28s %8s\n' "${name}" "${elapsed}"
    total=$((total + elapsed))
  done
  wall=0
  if [[ -n "${DEPLOY_START:-}" ]]; then
    wall=$((SECONDS - DEPLOY_START))
  fi
  printf '%-28s %8s\n' "sum-of-phases" "${total}"
  printf '%-28s %8s\n' "remote-deploy" "${wall}"
  echo "::endgroup::"
}

phase_begin() {
  PHASE_NAME="$1"
  PHASE_START=$SECONDS
  echo "::group::phase ${PHASE_NAME}"
  echo "=== phase ${PHASE_NAME} start $(utc_now) ==="
}

phase_end() {
  local rc="${1:-0}"
  local elapsed
  if [[ -z "${PHASE_NAME}" ]]; then
    return 0
  fi
  elapsed=$((SECONDS - PHASE_START))
  echo "=== phase ${PHASE_NAME} end $(utc_now) elapsed=${elapsed}s exit=${rc} ==="
  PHASE_LOG+=("${PHASE_NAME}:${elapsed}")
  echo "::endgroup::"
  PHASE_NAME=""
  PHASE_START=0
}

span_begin() {
  echo "=== span $1 start $(utc_now) ==="
}

span_end() {
  local name="$1"
  local start="$2"
  local rc="${3:-0}"
  echo "=== span ${name} end $(utc_now) elapsed=$((SECONDS - start))s exit=${rc} ==="
}
# END deploy-timing

on_exit() {
  local rc=$?
  if [[ -n "${PHASE_NAME}" ]]; then
    phase_end "${rc}" || true
  fi
  if [[ "${SUMMARY_PRINTED:-0}" != "1" ]]; then
    print_phase_summary || true
  fi
  cleanup || true
  exit "$rc"
}
trap on_exit EXIT

load_token() {
  if [[ -n "${GITHUB_TOKEN_FILE:-}" && -f "${GITHUB_TOKEN_FILE}" ]]; then
    TOKEN="$(tr -d '\r\n' <"${GITHUB_TOKEN_FILE}")"
  elif [[ -n "${GITHUB_TOKEN:-}" ]]; then
    TOKEN="$(printf '%s' "${GITHUB_TOKEN}" | tr -d '\r\n')"
  fi
  if [[ -n "${TOKEN}" ]]; then
    echo "GitHub token loaded (${#TOKEN} chars)"
  else
    echo "warning: no GitHub token available for private repo fetch" >&2
  fi
}

# Remove leftover credential rewrites from earlier deploys (expired tokens → "invalid credentials").
sanitize_git_config() {
  local key
  while IFS= read -r key; do
    [[ -z "${key}" ]] && continue
    git config --global --unset-all "${key}" 2>/dev/null || true
  done < <(git config --global --get-regexp '^url\..*\.insteadof$' 2>/dev/null | awk '{print $1}' || true)

  # Drop any helper that might inject stale creds.
  git config --global --unset-all credential.helper 2>/dev/null || true
}

# Prefer GIT_ASKPASS so the token never lands in remotes or insteadOf config.
setup_askpass() {
  if [[ -z "${TOKEN}" ]]; then
    return 0
  fi
  ASKPASS="$(mktemp)"
  chmod 700 "${ASKPASS}"
  cat >"${ASKPASS}" <<'EOF'
#!/bin/sh
case "$1" in
  *Username*) printf '%s\n' "x-access-token" ;;
  *Password*) printf '%s\n' "${JACKLINE_GIT_PASSWORD}" ;;
  *) printf '%s\n' "${JACKLINE_GIT_PASSWORD}" ;;
esac
EOF
  chmod 700 "${ASKPASS}"
  export JACKLINE_GIT_PASSWORD="${TOKEN}"
  export GIT_ASKPASS="${ASKPASS}"
  export GIT_TERMINAL_PROMPT=0
}

git_auth() {
  if [[ -n "${TOKEN}" ]]; then
    # Disable interactive prompts; ASKPASS supplies x-access-token + token.
    GIT_ASKPASS="${ASKPASS}" GIT_TERMINAL_PROMPT=0 git -c credential.helper= "$@"
  else
    git "$@"
  fi
}

ensure_docker() {
  if command -v docker >/dev/null 2>&1; then
    return 0
  fi
  echo "Docker missing — installing (startup bootstrap incomplete)"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y ca-certificates curl gnupg
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg
  # shellcheck disable=SC1091
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME")" \
    >/etc/apt/sources.list.d/docker.list
  apt-get update -y
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
  systemctl enable --now docker
}

compose() {
  local -a files=(-f "${COMPOSE_FILE}")
  if [[ -f "${COMPOSE_OTEL_FILE}" ]]; then
    files+=(-f "${COMPOSE_OTEL_FILE}")
    # Bind-mounted config edits don't trigger a recreate on their own; the
    # hash lands in a container label so `compose up` recreates on change.
    # effective_config_hash also mixes in bind-mounted file contents, so a
    # Caddyfile-only edit still changes JACKLINE_CFG_SHA_CADDY.
    if [[ -f deploy/logging/otel-collector-config.yaml ]]; then
      JACKLINE_OTEL_CONFIG_SHA="$(sha256sum deploy/logging/otel-collector-config.yaml | cut -c1-16)"
      export JACKLINE_OTEL_CONFIG_SHA
    fi
  fi
  docker compose "${files[@]}" --env-file .env.prod "$@"
}

container_health() {
  local id="$1"
  docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "${id}" 2>/dev/null || echo "missing"
}

container_number() {
  docker inspect -f '{{index .Config.Labels "com.docker.compose.container-number"}}' "$1" 2>/dev/null || echo ""
}

wait_healthy() {
  local id="$1"
  local timeout="$2"
  local label="${3:-container}"
  local start
  local span_start=$SECONDS
  start="$(date +%s)"
  span_begin "health-${label}"
  while true; do
    local status
    status="$(container_health "${id}")"
    if [[ "${status}" == "healthy" ]]; then
      span_end "health-${label}" "${span_start}" 0
      return 0
    fi
    # Images without a HEALTHCHECK: inspect returns State.Status ("running").
    # With a HEALTHCHECK it returns starting/healthy/unhealthy — never succeed early.
    if [[ "${status}" == "running" ]]; then
      span_end "health-${label}" "${span_start}" 0
      return 0
    fi
    if [[ "${status}" == "unhealthy" || "${status}" == "exited" || "${status}" == "dead" || "${status}" == "missing" ]]; then
      local now
      now="$(date +%s)"
      if (( now - start > 30 )); then
        echo "container ${id} is ${status}" >&2
        docker logs --tail=40 "${id}" >&2 || true
        span_end "health-${label}" "${span_start}" 1
        return 1
      fi
    fi
    local now
    now="$(date +%s)"
    if (( now - start >= timeout )); then
      echo "timeout waiting for healthy ${id} (last status=${status})" >&2
      docker logs --tail=40 "${id}" >&2 || true
      span_end "health-${label}" "${span_start}" 1
      return 1
    fi
    sleep 1
  done
}

reload_caddy() {
  local cid
  cid="$(compose ps -q caddy 2>/dev/null | head -1 || true)"
  if [[ -z "${cid}" ]]; then
    return 0
  fi
  # File bind mounts stay pinned to the inode from container create. After git
  # replaces deploy/Caddyfile, reload would re-read the stale inode; callers
  # recreate Caddy first when the effective config hash changed.
  docker exec "${cid}" caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || true
}

# Keep the live replica until a new replica from the freshly built image is healthy.
roll_service() {
  local svc="$1"
  local timeout="${2:-${HEALTH_TIMEOUT}}"
  local old new replacement number scale_start stop_start up_start
  local -a existing

  mapfile -t existing < <(compose ps -q "${svc}" 2>/dev/null | sed '/^$/d' || true)

  if [[ ${#existing[@]} -eq 0 ]]; then
    echo "Starting ${svc} (no existing replica)"
    up_start=$SECONDS
    span_begin "compose-up-${svc}"
    compose up -d --no-deps --wait --wait-timeout "${timeout}" "${svc}"
    span_end "compose-up-${svc}" "${up_start}" 0
    return 0
  fi

  old="${existing[0]}"
  if [[ ${#existing[@]} -gt 1 ]]; then
    echo "Found ${#existing[@]} ${svc} replicas; keeping ${old:0:12}, removing extras before roll"
    local id
    for id in "${existing[@]:1}"; do
      docker rm -f "${id}" || true
    done
  fi

  echo "Rolling ${svc}: keeping ${old:0:12} until the new replica is healthy"
  scale_start=$SECONDS
  span_begin "scale-up-${svc}"
  compose up -d --no-deps --no-recreate --scale "${svc}=2" "${svc}"
  span_end "scale-up-${svc}" "${scale_start}" 0

  new="$(compose ps -q "${svc}" | grep -vx "${old}" | head -1 || true)"
  if [[ -z "${new}" ]]; then
    echo "error: ${svc} did not start a second replica" >&2
    number="$(container_number "${old}")"
    if [[ "${number}" == "1" ]]; then
      compose up -d --no-deps --no-recreate --scale "${svc}=1" "${svc}" || true
    fi
    return 1
  fi

  if ! wait_healthy "${new}" "${timeout}" "${svc}-new"; then
    echo "error: new ${svc} replica ${new:0:12} failed health; removing it, old replica stays" >&2
    docker rm -f "${new}" || true
    reload_caddy
    # If the survivor is *-1, scale-down is safe. If it is *-2, do not scale to 1:
    # Compose would create a fresh *-1 and delete *-2.
    number="$(container_number "${old}")"
    if [[ "${number}" == "1" ]]; then
      compose up -d --no-deps --no-recreate --scale "${svc}=1" "${svc}" || true
    fi
    return 1
  fi

  echo "New ${svc} ${new:0:12} healthy — draining old ${old:0:12}"
  reload_caddy
  stop_start=$SECONDS
  span_begin "stop-old-${svc}"
  docker stop -t 20 "${old}" || true
  span_end "stop-old-${svc}" "${stop_start}" 0
  docker rm -f "${old}" || true
  reload_caddy

  # Compose scale-down to 1 always keeps the lowest index (*-1) and deletes *-2.
  # If the healthy replica is already *-1, we are done. If it is *-2, recreate
  # *-1 from the new image *while *-2 still serves*, then scale down.
  number="$(container_number "${new}")"
  if [[ "${number}" == "1" ]]; then
    compose up -d --no-deps --no-recreate --scale "${svc}=1" "${svc}"
    echo "Rolled ${svc}"
    return 0
  fi

  echo "Recreating ${svc}-1 from the new image while ${new:0:12} still serves"
  compose up -d --no-deps --no-recreate --scale "${svc}=2" "${svc}"
  replacement="$(compose ps -q "${svc}" | grep -vx "${new}" | head -1 || true)"
  if [[ -z "${replacement}" ]]; then
    echo "warning: ${svc}-1 was not recreated; leaving healthy replica ${new:0:12}" >&2
    echo "Rolled ${svc}"
    return 0
  fi
  if ! wait_healthy "${replacement}" "${timeout}" "${svc}-replacement"; then
    echo "warning: replacement ${svc} ${replacement:0:12} failed health; keeping ${new:0:12}" >&2
    docker rm -f "${replacement}" || true
    reload_caddy
    echo "Rolled ${svc} (survivor may be named *-2 until the next deploy)"
    return 0
  fi
  compose up -d --no-deps --no-recreate --scale "${svc}=1" "${svc}"
  reload_caddy
  echo "Rolled ${svc}"
}

# BEGIN deploy-skip
# Pure helpers (no docker). deploy/scripts/deploy-skip.test.sh sources this block.

normalize_image_id() {
  local id="$1"
  local bare
  bare="$(printf '%s' "${id}" | tr '[:upper:]' '[:lower:]')"
  bare="${bare#sha256:}"
  if [[ "${bare}" =~ ^[0-9a-f]{64}$ ]]; then
    printf 'sha256:%s\n' "${bare}"
    return 0
  fi
  printf '%s\n' "${id}"
}

# skip_reason prints one token: skip, or why the service must be rolled.
# Image IDs are config digests (docker inspect .Image / .Id), not manifest digests.
skip_reason() {
  local replicas="$1"
  local status="$2"
  local running_image="$3"
  local target_image="$4"
  local running_hash="$5"
  local target_hash="$6"

  if [[ ! "${replicas}" =~ ^[0-9]+$ ]] || [[ "${replicas}" -eq 0 ]]; then
    printf '%s\n' "no-container"
    return 0
  fi
  if [[ "${replicas}" -ne 1 ]]; then
    printf '%s\n' "replicas"
    return 0
  fi
  case "${status}" in
    healthy|running) ;;
    *)
      printf '%s\n' "not-ready"
      return 0
      ;;
  esac
  if [[ "${running_hash}" == "unset" || "${running_hash}" == "<no value>" ]]; then
    running_hash=""
  fi
  running_image="$(normalize_image_id "${running_image}")"
  target_image="$(normalize_image_id "${target_image}")"
  if [[ -z "${running_image}" || -z "${target_image}" || -z "${running_hash}" || -z "${target_hash}" ]]; then
    printf '%s\n' "missing-identity"
    return 0
  fi
  if [[ "${running_image}" != "${target_image}" ]]; then
    printf '%s\n' "image"
    return 0
  fi
  if [[ "${running_hash}" != "${target_hash}" ]]; then
    printf '%s\n' "config"
    return 0
  fi
  printf '%s\n' "skip"
}

migrate_skip_reason() {
  local recorded_image="$1"
  local target_image="$2"
  local recorded_hash="$3"
  local target_hash="$4"
  if [[ -z "${recorded_image}" || -z "${recorded_hash}" ]]; then
    printf '%s\n' "no-record"
    return 0
  fi
  skip_reason 1 running "${recorded_image}" "${target_image}" "${recorded_hash}" "${target_hash}"
}

migrate_state_read() {
  local file="$1"
  [[ -f "${file}" ]] || return 1
  local line image_id="" config_hash=""
  while IFS= read -r line || [[ -n "${line}" ]]; do
    case "${line}" in
      image_id=*) image_id="${line#image_id=}" ;;
      config_hash=*) config_hash="${line#config_hash=}" ;;
    esac
  done <"${file}"
  [[ -n "${image_id}" && -n "${config_hash}" ]] || return 1
  printf '%s\n%s\n' "${image_id}" "${config_hash}"
}

migrate_state_write() {
  local file="$1"
  local image_id="$2"
  local config_hash="$3"
  local tmp
  mkdir -p "$(dirname "${file}")"
  tmp="$(mktemp "${file}.XXXXXX")"
  printf 'image_id=%s\nconfig_hash=%s\n' "${image_id}" "${config_hash}" >"${tmp}"
  mv -f "${tmp}" "${file}"
}

# Reads compose config JSON on stdin. JACKLINE_COMPOSE_PY_MODE=hash|images.
run_compose_py() {
  local mode="$1"
  local svc="${2:-}"
  local py
  py="$(cat <<'PY'
import hashlib
import json
import os
import re
import sys

IMAGE_ENV = re.compile(r"^JACKLINE_[A-Z0-9_]+_IMAGE$")
DROP_KEYS = ("image", "build", "pull_policy", "scale", "profiles")
HASH_LABEL = "dev.jackline.effective-config-sha"


def strip_service(svc):
    for key in DROP_KEYS:
        svc.pop(key, None)
    env = svc.get("environment")
    if isinstance(env, dict):
        svc["environment"] = {
            k: v for k, v in env.items() if not IMAGE_ENV.fullmatch(k)
        }
    elif isinstance(env, list):
        kept = []
        for item in env:
            if (
                isinstance(item, str)
                and "=" in item
                and IMAGE_ENV.fullmatch(item.split("=", 1)[0])
            ):
                continue
            kept.append(item)
        svc["environment"] = kept
    labels = svc.get("labels")
    if isinstance(labels, dict):
        labels.pop(HASH_LABEL, None)
        if not labels:
            svc.pop("labels", None)
    elif isinstance(labels, list):
        labels = [
            item
            for item in labels
            if not str(item).startswith(HASH_LABEL + "=")
        ]
        if labels:
            svc["labels"] = labels
        else:
            svc.pop("labels", None)
    return svc


def file_sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def bind_source_and_target(volume):
    if isinstance(volume, dict):
        vtype = volume.get("type")
        source = volume.get("source")
        target = volume.get("target") or ""
        if vtype and vtype != "bind":
            return None
        if not isinstance(source, str) or not source:
            return None
        if not vtype and not (
            source.startswith("/") or source.startswith(".") or source.startswith("~")
        ):
            return None
        return source, target if isinstance(target, str) else ""
    if isinstance(volume, str):
        parts = volume.split(":")
        if len(parts) < 2:
            return None
        source, target = parts[0], parts[1]
        if not (
            source.startswith("/") or source.startswith(".") or source.startswith("~")
        ):
            return None
        return source, target
    return None


def bind_mounted_files(svc):
    # Directory mounts (Docker logs) and named volumes are skipped: hashing
    # them would either change every deploy or is already in Compose JSON.
    entries = []
    volumes = svc.get("volumes")
    if not isinstance(volumes, list):
        return entries
    for volume in volumes:
        parsed = bind_source_and_target(volume)
        if parsed is None:
            continue
        source, target = parsed
        path = source if os.path.isabs(source) else os.path.abspath(source)
        if os.path.isdir(path):
            continue
        if os.path.isfile(path):
            digest = file_sha256(path)
        else:
            digest = "missing"
        entries.append({"sha256": digest, "target": target})
    entries.sort(key=lambda item: (item["target"], item["sha256"]))
    return entries


mode = os.environ["JACKLINE_COMPOSE_PY_MODE"]
doc = json.load(sys.stdin)
services = doc.get("services") or {}
if not isinstance(services, dict):
    sys.exit(1)
if mode == "images":
    for name in sorted(services):
        image = ""
        svc = services.get(name)
        if isinstance(svc, dict) and isinstance(svc.get("image"), str):
            image = svc["image"]
        sys.stdout.write("%s\t%s\n" % (name, image))
    sys.exit(0)
if mode != "hash":
    sys.exit(1)
name = os.environ.get("JACKLINE_HASH_SERVICE", "")
svc = services.get(name)
if not isinstance(svc, dict):
    sys.exit(2)
stripped = strip_service(svc)
payload = json.dumps(
    stripped,
    sort_keys=True,
    separators=(",", ":"),
    ensure_ascii=True,
)
binds = bind_mounted_files(stripped)
if binds:
    payload = payload + "\n" + json.dumps(
        binds,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
    )
sys.stdout.write(hashlib.sha256(payload.encode()).hexdigest() + "\n")
PY
)"
  JACKLINE_COMPOSE_PY_MODE="${mode}" JACKLINE_HASH_SERVICE="${svc}" python3 -c "${py}"
}

effective_config_hash() {
  local svc="$1"
  run_compose_py hash "${svc}"
}

list_compose_images() {
  run_compose_py images
}

service_image_ref() {
  local svc="$1"
  local json name ref
  json="$(cat)"
  while IFS=$'\t' read -r name ref; do
    if [[ "${name}" == "${svc}" ]]; then
      printf '%s\n' "${ref}"
      return 0
    fi
  done < <(printf '%s' "${json}" | list_compose_images)
  return 1
}
# END deploy-skip

ensure_python3() {
  if command -v python3 >/dev/null 2>&1; then
    return 0
  fi
  echo "python3 missing — installing"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y python3
}

export_effective_hashes() {
  local json="$1"
  local svc var hash rc
  while read -r svc var; do
    [[ -z "${svc}" ]] && continue
    if hash="$(printf '%s' "${json}" | effective_config_hash "${svc}")"; then
      rc=0
    else
      rc=$?
    fi
    if [[ "${rc}" -eq 2 ]]; then
      echo "No ${svc} service in compose config; not setting ${var}"
      continue
    fi
    if [[ "${rc}" -ne 0 || -z "${hash}" ]]; then
      echo "error: config hash failed for ${svc} (exit ${rc})" >&2
      return 1
    fi
    export "${var}=${hash}"
    echo "effective config ${svc} ${hash:0:12}"
  done <<'EOF'
api JACKLINE_CFG_SHA_API
gateway JACKLINE_CFG_SHA_GATEWAY
web JACKLINE_CFG_SHA_WEB
docs JACKLINE_CFG_SHA_DOCS
caddy JACKLINE_CFG_SHA_CADDY
otel-collector JACKLINE_CFG_SHA_OTEL
EOF
}

pull_images_parallel() {
  local json="$1"
  local -a names=() images=()
  local name image
  while IFS=$'\t' read -r name image; do
    [[ -z "${name}" ]] && continue
    if [[ -z "${image}" ]]; then
      echo "error: service ${name} has no image to pull" >&2
      return 1
    fi
    names+=("${name}")
    images+=("${image}")
  done < <(printf '%s' "${json}" | list_compose_images)
  if [[ ${#names[@]} -eq 0 ]]; then
    echo "error: compose config listed no images to pull" >&2
    return 1
  fi

  local -a pids=() logs=() starts=()
  local i log fail=0 pull_rc
  for i in "${!names[@]}"; do
    echo "Pulling ${names[$i]} (${images[$i]})"
    echo "=== span pull-${names[$i]} start $(utc_now) ==="
    starts+=("${SECONDS}")
    log="$(mktemp)"
    logs+=("${log}")
    docker pull --quiet "${images[$i]}" >"${log}" 2>&1 &
    pids+=("$!")
  done
  for i in "${!pids[@]}"; do
    pull_rc=0
    if ! wait "${pids[$i]}"; then
      pull_rc=1
      echo "error: docker pull failed for ${names[$i]}" >&2
      cat "${logs[$i]}" >&2 || true
      fail=1
    fi
    span_end "pull-${names[$i]}" "${starts[$i]}" "${pull_rc}"
    rm -f "${logs[$i]}"
  done
  return "${fail}"
}

build_images() {
  local svc build_start
  for svc in migrate api gateway web docs; do
    echo "Building ${svc}…"
    build_start=$SECONDS
    span_begin "build-${svc}"
    compose build "${svc}"
    span_end "build-${svc}" "${build_start}" 0
  done
}

service_skip_reason() {
  local svc="$1"
  local json="$2"
  if [[ "${JACKLINE_FORCE_ROLL:-0}" == "1" ]]; then
    echo "decision ${svc} reason=forced" >&2
    printf '%s\n' "forced"
    return 0
  fi

  local -a ids=()
  mapfile -t ids < <(compose ps -q "${svc}" 2>/dev/null | sed '/^$/d' || true)
  local n="${#ids[@]}"
  if [[ "${n}" -eq 0 ]]; then
    echo "decision ${svc} reason=no-container" >&2
    printf '%s\n' "no-container"
    return 0
  fi
  if [[ "${n}" -ne 1 ]]; then
    echo "decision ${svc} reason=replicas count=${n}" >&2
    printf '%s\n' "replicas"
    return 0
  fi

  local cid="${ids[0]}"
  local status running_image running_hash target_ref target_image target_hash reason
  status="$(container_health "${cid}")"
  running_image="$(docker inspect -f '{{.Image}}' "${cid}" 2>/dev/null || true)"
  running_hash="$(docker inspect -f '{{index .Config.Labels "dev.jackline.effective-config-sha"}}' "${cid}" 2>/dev/null || true)"
  target_ref="$(printf '%s' "${json}" | service_image_ref "${svc}" || true)"
  if [[ -z "${target_ref}" ]]; then
    echo "error: compose config has no image for ${svc}" >&2
    return 1
  fi
  target_image="$(docker image inspect -f '{{.Id}}' "${target_ref}" 2>/dev/null || true)"
  if [[ -z "${target_image}" ]]; then
    echo "decision ${svc} reason=image-not-local ref=${target_ref}" >&2
    printf '%s\n' "image-not-local"
    return 0
  fi
  if ! target_hash="$(printf '%s' "${json}" | effective_config_hash "${svc}")"; then
    echo "error: config hash failed for ${svc}" >&2
    return 1
  fi
  reason="$(skip_reason "${n}" "${status}" "${running_image}" "${target_image}" "${running_hash}" "${target_hash}")"
  echo "decision ${svc} reason=${reason} status=${status} running_image=${running_image:0:19} target_image=${target_image:0:19} running_cfg=${running_hash:0:12} target_cfg=${target_hash:0:12}" >&2
  printf '%s\n' "${reason}"
}

roll_or_skip() {
  local svc="$1"
  local reason
  reason="$(service_skip_reason "${svc}" "${COMPOSE_JSON}")"
  if [[ "${reason}" == "skip" ]]; then
    echo "Skipping ${svc}: image and config unchanged"
    return 0
  fi
  echo "Rolling ${svc} (${reason})"
  roll_service "${svc}"
}

run_migrate() {
  local state="${ROOT}/.jackline-migrate-state"
  local target_ref target_image target_hash reason
  local recorded="" recorded_image="" recorded_hash=""
  target_ref="$(printf '%s' "${COMPOSE_JSON}" | service_image_ref migrate)"
  target_image="$(docker image inspect -f '{{.Id}}' "${target_ref}" 2>/dev/null || true)"
  if [[ -z "${target_image}" ]]; then
    echo "error: migrate image ${target_ref} is not available locally" >&2
    return 1
  fi
  target_hash="$(printf '%s' "${COMPOSE_JSON}" | effective_config_hash migrate)"
  if recorded="$(migrate_state_read "${state}")"; then
    recorded_image="${recorded%%$'\n'*}"
    recorded_hash="${recorded#*$'\n'}"
    reason="$(migrate_skip_reason "${recorded_image}" "${target_image}" "${recorded_hash}" "${target_hash}")"
  else
    reason="no-record"
  fi
  if [[ "${JACKLINE_FORCE_ROLL:-0}" == "1" ]]; then
    reason="forced"
  fi
  echo "decision migrate reason=${reason} running_image=${recorded_image:0:19} target_image=${target_image:0:19} running_cfg=${recorded_hash:0:12} target_cfg=${target_hash:0:12}" >&2
  if [[ "${reason}" == "skip" ]]; then
    echo "Skipping migrate: image and config unchanged"
    return 0
  fi
  echo "Running migrations (${reason})"
  local migrate_start=$SECONDS
  span_begin "migrate-run"
  if ! compose run --rm --no-deps migrate; then
    span_end "migrate-run" "${migrate_start}" 1
    echo "error: migrations failed" >&2
    return 1
  fi
  span_end "migrate-run" "${migrate_start}" 0
  migrate_state_write "${state}" "$(normalize_image_id "${target_image}")" "${target_hash}"
}

caddy_tls_ready() {
  echo | openssl s_client -connect "127.0.0.1:443" -servername "${SITE_HOST:-localhost}" 2>/dev/null \
    | grep -q 'BEGIN CERTIFICATE'
}

ensure_caddy() {
  local reason cid
  reason="$(service_skip_reason caddy "${COMPOSE_JSON}")"
  cid="$(compose ps -q caddy 2>/dev/null | head -1 || true)"
  if [[ "${reason}" == "skip" ]]; then
    echo "Skipping caddy: image and config unchanged"
    if ! caddy_tls_ready; then
      echo "Caddy is up but TLS is not serving a cert — recreating so ACME retries"
      compose up -d --no-deps --force-recreate --wait --wait-timeout 60 caddy \
        || compose up -d --no-deps --force-recreate caddy
      return 0
    fi
    echo "Reloading Caddy config (no container recreate)"
    docker exec "${cid}" caddy reload --config /etc/caddy/Caddyfile || {
      echo "caddy reload failed — leaving existing container running" >&2
    }
    return 0
  fi

  echo "Updating caddy (${reason})"
  if [[ -z "${cid}" ]]; then
    compose up -d --no-deps --wait --wait-timeout 60 caddy || compose up -d --no-deps caddy
    return 0
  fi
  compose up -d --no-deps --force-recreate --wait --wait-timeout 60 caddy \
    || compose up -d --no-deps --force-recreate caddy
}

ensure_otel() {
  if [[ ! -f "${COMPOSE_OTEL_FILE}" ]]; then
    return 0
  fi
  local reason
  reason="$(service_skip_reason otel-collector "${COMPOSE_JSON}")"
  if [[ "${reason}" == "skip" ]]; then
    echo "Skipping otel-collector: image and config unchanged"
    return 0
  fi
  echo "Updating otel-collector (${reason})"
  # Recreate so a replaced bind-mounted config inode is remounted.
  compose up -d --no-deps --force-recreate --remove-orphans otel-collector
}

DEPLOY_START=$SECONDS
echo "=== remote-deploy $(date -u +%Y-%m-%dT%H:%M:%SZ) root=${ROOT} ==="

phase_begin bootstrap
load_token
sanitize_git_config
setup_askpass
ensure_docker

if [[ ! -d "${ROOT}/.git" ]]; then
  if [[ -z "${GIT_REPO:-}" ]]; then
    echo "error: ${ROOT} is not a git checkout and GIT_REPO is unset" >&2
    exit 1
  fi
  if [[ -z "${TOKEN}" && "${GIT_REPO}" == https://github.com/* ]]; then
    echo "error: private github.com clone needs GITHUB_TOKEN_FILE or GITHUB_TOKEN" >&2
    exit 1
  fi
  echo "Bootstrapping ${ROOT} from ${GIT_REPO}"
  mkdir -p "$(dirname "${ROOT}")"
  rm -rf "${ROOT}"
  git_auth clone "${GIT_REPO}" "${ROOT}"
fi

cd "${ROOT}"

# Always pin a clean origin URL (no embedded credentials from prior runs).
if [[ -n "${GIT_REPO:-}" ]]; then
  git remote set-url origin "${GIT_REPO}"
elif git remote get-url origin >/dev/null 2>&1; then
  clean="$(git remote get-url origin | sed -E 's#https://[^@]+@github.com/#https://github.com/#')"
  git remote set-url origin "${clean}"
fi

if [[ -n "${ENV_PROD_SRC:-}" ]]; then
  if [[ ! -f "${ENV_PROD_SRC}" ]]; then
    echo "error: ENV_PROD_SRC=${ENV_PROD_SRC} not found" >&2
    exit 1
  fi
  install -m 600 "${ENV_PROD_SRC}" "${ROOT}/.env.prod"
  shred -u "${ENV_PROD_SRC}" 2>/dev/null || rm -f "${ENV_PROD_SRC}"
  echo "Installed .env.prod from CI-rendered file"
fi

echo "origin=$(git remote get-url origin)"
git_auth fetch --prune origin

if [[ -n "${GIT_SHA:-}" ]]; then
  echo "Checking out ${GIT_SHA}"
  git_auth fetch --depth 1 origin "${GIT_SHA}" 2>/dev/null \
    || git_auth fetch origin "${GIT_SHA}" 2>/dev/null \
    || true
  git checkout -f "${GIT_SHA}"
else
  echo "Checking out origin/${REF}"
  git_auth fetch origin "${REF}"
  git checkout -f "origin/${REF}"
fi

if [[ ! -f .env.prod ]]; then
  echo "error: missing ${ROOT}/.env.prod" >&2
  echo "CI should scp a rendered env via ENV_PROD_SRC, or first-boot startup must write it." >&2
  exit 1
fi

if ! grep -qE '^DATABASE_URL=' .env.prod; then
  echo "error: .env.prod must set DATABASE_URL (Cloud SQL private IP from pulumi output)" >&2
  exit 1
fi

SITE_HOST="$(grep -E '^JACKLINE_SITE_ADDRESS=' .env.prod | head -1 | cut -d= -f2- | tr -d '\r' || true)"
phase_end

ghcr_login() {
  if [[ -z "${TOKEN}" ]]; then
    echo "warning: no GitHub token — GHCR pull may fail for private packages" >&2
    return 0
  fi
  local login_start=$SECONDS
  span_begin "ghcr-login"
  echo "${TOKEN}" | docker login ghcr.io -u x-access-token --password-stdin
  span_end "ghcr-login" "${login_start}" 0
}

disk_avail_kb() {
  df -Pk / | awk 'NR==2 {print $4}'
}

disk_is_low() {
  local avail_kb
  avail_kb="$(disk_avail_kb)"
  [[ -n "${avail_kb}" && "${avail_kb}" -lt "${DISK_GUARD_KB}" ]]
}

# Aggressive prune used only when free disk is under the guard threshold.
aggressive_disk_prune() {
  local prune_start
  echo "=== disk before aggressive prune ==="
  df -h / /var/lib/docker 2>/dev/null || df -h /
  docker system df 2>/dev/null || true
  prune_start=$SECONDS
  span_begin "prune-containers"
  docker container prune -f >/dev/null 2>&1 || true
  span_end "prune-containers" "${prune_start}" 0
  prune_start=$SECONDS
  span_begin "prune-networks"
  docker network prune -f >/dev/null 2>&1 || true
  span_end "prune-networks" "${prune_start}" 0
  prune_start=$SECONDS
  span_begin "prune-images"
  docker image prune -af >/dev/null 2>&1 || true
  span_end "prune-images" "${prune_start}" 0
  prune_start=$SECONDS
  span_begin "prune-builder"
  docker builder prune -af >/dev/null 2>&1 || true
  span_end "prune-builder" "${prune_start}" 0
  prune_start=$SECONDS
  span_begin "prune-buildx"
  docker buildx prune -af >/dev/null 2>&1 || true
  span_end "prune-buildx" "${prune_start}" 0
  echo "=== disk after aggressive prune ==="
  df -h / /var/lib/docker 2>/dev/null || df -h /
  docker system df 2>/dev/null || true
}

# Keep cached layers for the next pull. Only reclaim stopped leftovers, and
# fall back to the old aggressive prune when free disk is under the guard.
free_disk_for_pull() {
  local prune_start
  echo "=== disk before pull ==="
  df -h / /var/lib/docker 2>/dev/null || df -h /
  docker system df 2>/dev/null || true
  prune_start=$SECONDS
  span_begin "prune-containers"
  docker container prune -f >/dev/null 2>&1 || true
  span_end "prune-containers" "${prune_start}" 0
  prune_start=$SECONDS
  span_begin "prune-networks"
  docker network prune -f >/dev/null 2>&1 || true
  span_end "prune-networks" "${prune_start}" 0
  if disk_is_low; then
    echo "Free disk is under ${DISK_GUARD_KB}KiB — pruning unused images before pull"
    aggressive_disk_prune
  else
    echo "Free disk is above the guard — keeping cached images for pull"
  fi
  if disk_is_low; then
    echo "warning: <${DISK_GUARD_KB}KiB free on / after prune — pull may still fail" >&2
  fi
}

# After a successful roll: drop dangling layers and unused images older than
# the keep window. Running containers keep their images; recent unused images
# (including the previous deploy) stay for rollback.
prune_after_successful_roll() {
  local prune_start
  echo "=== disk before post-roll prune ==="
  df -h / /var/lib/docker 2>/dev/null || df -h /
  prune_start=$SECONDS
  span_begin "prune-dangling"
  docker image prune -f >/dev/null 2>&1 || true
  span_end "prune-dangling" "${prune_start}" 0
  prune_start=$SECONDS
  span_begin "prune-old-images"
  docker image prune -af --filter "until=${IMAGE_KEEP_HOURS}h" >/dev/null 2>&1 || true
  span_end "prune-old-images" "${prune_start}" 0
  if disk_is_low; then
    echo "Free disk is under ${DISK_GUARD_KB}KiB after roll — aggressive prune"
    aggressive_disk_prune
  fi
  echo "=== disk after post-roll prune ==="
  df -h / /var/lib/docker 2>/dev/null || df -h /
}

require_local_images() {
  local json="$1"
  local name image
  while IFS=$'\t' read -r name image; do
    [[ -z "${name}" ]] && continue
    if [[ -z "${image}" ]] || ! docker image inspect "${image}" >/dev/null 2>&1; then
      echo "error: image for ${name} is not available locally; run the pull stage first" >&2
      return 1
    fi
  done < <(printf '%s' "${json}" | list_compose_images)
}

phase_begin compose-config
ensure_python3
COMPOSE_JSON="$(compose config --format json)"
if [[ -z "${COMPOSE_JSON}" ]]; then
  echo "error: empty compose config" >&2
  exit 1
fi
echo "Computing effective config hashes"
export_effective_hashes "${COMPOSE_JSON}"
phase_end

if [[ "${DEPLOY_STAGE}" != "roll" ]]; then
  if [[ "${JACKLINE_BUILD_ON_VM:-0}" == "1" ]]; then
    export COMPOSE_PARALLEL_LIMIT=1
    export BUILDKIT_MAX_PARALLELISM=1
    phase_begin build
    echo "Building images serially on VM (running containers stay up)…"
    free_disk_for_pull
    build_images
    phase_end
  else
    phase_begin pull
    echo "Pulling prebuilt GHCR images in parallel (running containers stay up)…"
    free_disk_for_pull
    ghcr_login
    pull_images_parallel "${COMPOSE_JSON}"
    phase_end
  fi
fi

if [[ "${DEPLOY_STAGE}" == "pull" ]]; then
  print_phase_summary
  SUMMARY_PRINTED=1
  echo "=== remote-deploy pull stage complete $(date -u +%Y-%m-%dT%H:%M:%SZ) elapsed=$((SECONDS - DEPLOY_START))s ==="
  exit 0
fi

if [[ "${DEPLOY_STAGE}" == "roll" ]]; then
  require_local_images "${COMPOSE_JSON}"
fi

phase_begin migrate
run_migrate
phase_end

live="$(compose ps -q api 2>/dev/null || true)"
if [[ -z "${live}" ]]; then
  phase_begin first-boot
  echo "First boot — starting full stack"
  compose up -d --wait --wait-timeout "${HEALTH_TIMEOUT}"
  phase_end
else
  # Load the new Caddyfile (active health checks) before scale=2 so Caddy can
  # skip the new replica until it passes /health. A file bind mount stays on
  # the inode from container create, so reload cannot pick up a git-replaced
  # Caddyfile — recreate first when the effective config hash changed.
  phase_begin caddy-before-roll
  caddy_reason="$(service_skip_reason caddy "${COMPOSE_JSON}")"
  if [[ "${caddy_reason}" == "skip" ]]; then
    reload_caddy
  else
    echo "Caddy image or config changed (${caddy_reason}); recreating before rolling services"
    ensure_caddy
  fi
  phase_end
  phase_begin roll-api
  roll_or_skip api
  phase_end
  phase_begin roll-gateway
  roll_or_skip gateway
  phase_end
  phase_begin roll-web
  roll_or_skip web
  phase_end
  phase_begin roll-docs
  roll_or_skip docs
  phase_end
  phase_begin roll-otel-collector
  ensure_otel
  phase_end
  phase_begin roll-caddy
  ensure_caddy
  phase_end
fi

if [[ -n "${SITE_HOST}" && "${SITE_HOST}" != http* ]]; then
  phase_begin tls-wait
  echo "Waiting for TLS…"
  ok=0
  for _ in $(seq 1 30); do
    if echo | openssl s_client -connect "127.0.0.1:443" -servername "${SITE_HOST}" 2>/dev/null \
      | grep -q 'BEGIN CERTIFICATE'; then
      ok=1
      break
    fi
    sleep 2
  done
  if [[ "${ok}" -ne 1 ]]; then
    echo "warning: TLS not ready after ~60s — dumping Caddy logs" >&2
    compose logs --tail=80 caddy >&2 || true
  else
    echo "TLS handshake OK"
  fi
  phase_end
fi

phase_begin prune-after-roll
prune_after_successful_roll
phase_end

print_phase_summary
SUMMARY_PRINTED=1
echo "=== remote-deploy complete $(date -u +%Y-%m-%dT%H:%M:%SZ) elapsed=$((SECONDS - DEPLOY_START))s ==="
