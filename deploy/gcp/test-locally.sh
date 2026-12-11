#!/usr/bin/env bash
# Tests acs-deploy-gate and acs-release with a fake docker. Needs bash and
# flock (Linux). Run: bash deploy/gcp/test-locally.sh   Ends with ALL PASSED.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
bin="$work/bin"; mkdir -p "$bin" "$work/app"
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected [$3], got [$2]"; fails=$((fails+1)); fi; }

# sudo stub: prints what it was asked to run.
cat > "$bin/sudo" <<'S'
#!/bin/sh
echo "sudo $*"
S
cat > "$bin/logger" <<'S'
#!/bin/sh
exit 0
S
# docker stub, driven by FAKE_* variables.
cat > "$bin/docker" <<'S'
#!/bin/bash
case "$1 $2" in
  "compose pull") echo pull >> "$FAKE_CALLS"; [ "${FAKE_PULL_FAILS:-0}" = 1 ] && exit 1; exit 0 ;;
  "compose up") echo "up $IMAGE_TAG" >> "$FAKE_CALLS"; exit 0 ;;
esac
if [ "$1" = inspect ]; then
  case "$3" in
    *Config.Image*) echo "${FAKE_RUNNING:-ghcr.io/south-nsw-conference-office/acs-backend:$IMAGE_TAG}" ;;
    *Health*) echo "${FAKE_HEALTH:-healthy}" ;;
  esac
  exit 0
fi
exit 0
S
chmod +x "$bin"/*
export PATH="$bin:$PATH"

gate() { SSH_ORIGINAL_COMMAND="$1" sh "$here/acs-deploy-gate" 2>/dev/null; echo "exit=$?"; }
check "gate: no command" "$(gate '')" "exit=2"
check "gate: shell" "$(gate 'bash')" "exit=2"
check "gate: release without tag" "$(gate 'release')" "exit=2"
check "gate: extra words" "$(gate 'release 6677989 ; id')" "exit=2"
check "gate: glob is not expanded" "$(gate 'release *')" "exit=2"
check "gate: uppercase tag" "$(gate 'release ABC1234')" "exit=2"
check "gate: path tag" "$(gate 'release ../x')" "exit=2"
check "gate: other verb" "$(gate 'pull 6677989')" "exit=2"
check "gate: good release" "$(gate 'release 6677989')" "$(printf 'sudo -n /usr/local/sbin/acs-release 6677989\nexit=0')"

export ACS_DIR="$work/app" ACS_RELEASE_LOG="$work/release.log" ACS_RELEASE_LOCK="$work/lock"
export ACS_RETRY_SECONDS=0 ACS_HEALTH_POLL_SECONDS=0 FAKE_CALLS="$work/calls"
release() { : > "$FAKE_CALLS"; bash "$here/acs-release" "$@" >/dev/null 2>&1; echo "exit=$?"; }

check "release: bad tag" "$(release 'nope')" "exit=2"
check "release: no tag" "$(release)" "exit=2"

printf 'IMAGE_TAG=1111111\nKEEP=me\n' > "$work/app/.env"
check "release: happy path" "$(release 2222222)" "exit=0"
check "release: tag pinned once" "$(grep -c '^IMAGE_TAG=' "$work/app/.env")" "1"
check "release: new tag pinned" "$(grep '^IMAGE_TAG=' "$work/app/.env")" "IMAGE_TAG=2222222"
check "release: other lines kept" "$(grep '^KEEP=' "$work/app/.env")" "KEEP=me"
check "release: started the new tag" "$(grep '^up' "$FAKE_CALLS")" "up 2222222"

check "release: pull fails" "$(FAKE_PULL_FAILS=1 release 3333333)" "exit=1"
check "release: failed pull keeps old tag" "$(grep '^IMAGE_TAG=' "$work/app/.env")" "IMAGE_TAG=2222222"
check "release: failed pull never starts" "$(grep -c '^up' "$FAKE_CALLS")" "0"
check "release: pull retried 4 times" "$(grep -c '^pull' "$FAKE_CALLS")" "4"

check "release: wrong image running" "$(FAKE_RUNNING=ghcr.io/x/other:1 release 4444444)" "exit=1"
check "release: wrong image logged" "$(grep -c 'DEPLOY VERIFICATION FAILED' "$ACS_RELEASE_LOG")" "1"
check "release: never healthy" "$(FAKE_HEALTH=unhealthy release 5555555)" "exit=1"
check "release: unhealthy logged" "$(grep -c 'NOT HEALTHY' "$ACS_RELEASE_LOG")" "1"

[ "$fails" = 0 ] && echo "ALL PASSED" || { echo "$fails FAILED"; exit 1; }
