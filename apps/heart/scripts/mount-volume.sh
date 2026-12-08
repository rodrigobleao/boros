#!/bin/sh
# Mounts the volume that holds boros's state (run by the dev.boros.volume launchd agent at login and whenever a
# file system mounts). `boros install` copies this script outside the volume, since the repository lives on it.
#
# Each attempt first attaches the disk image plainly; when that fails (a plain attach can refuse with "no mountable
# file systems" after the disk dropped without ejecting), it attaches the image without mounting it and mounts its
# volume with diskutil. Attempts back off exponentially up to a cap; after 3 failed attempts a critical
# notification tells the user. It exits once the volume is mounted.
#
# Environment:
#   BOROS_VOLUME_MOUNT         where the volume mounts (required), e.g. /Volumes/borosEnv
#   BOROS_VOLUME_IMAGE         the disk image to attach; without it, the volume is mounted by name with diskutil
#   BOROS_VOLUME_BASE_DELAY    first wait between attempts, in seconds (default 5)
#   BOROS_VOLUME_MAX_DELAY     longest wait between attempts, in seconds (default 300)
#   BOROS_VOLUME_MAX_ATTEMPTS  give up after this many attempts, 0 for never (default 0)
#   HDIUTIL DISKUTIL MOUNT_CMD OSASCRIPT SLEEP   the tools, replaced by stubs in tests

set -u

MOUNT_POINT="${BOROS_VOLUME_MOUNT:?BOROS_VOLUME_MOUNT is not set}"
IMAGE="${BOROS_VOLUME_IMAGE:-}"
NAME="$(basename "$MOUNT_POINT")"
DELAY="${BOROS_VOLUME_BASE_DELAY:-5}"
MAX_DELAY="${BOROS_VOLUME_MAX_DELAY:-300}"
MAX_ATTEMPTS="${BOROS_VOLUME_MAX_ATTEMPTS:-0}"
ALERT_AFTER=3

HDIUTIL="${HDIUTIL:-/usr/bin/hdiutil}"
DISKUTIL="${DISKUTIL:-/usr/sbin/diskutil}"
MOUNT_CMD="${MOUNT_CMD:-/sbin/mount}"
OSASCRIPT="${OSASCRIPT:-/usr/bin/osascript}"
SLEEP="${SLEEP:-/bin/sleep}"

log() { echo "$(date '+%Y-%m-%dT%H:%M:%S') $*"; }

mounted() { "$MOUNT_CMD" | grep -F -q " on $MOUNT_POINT ("; }

# The device of the image's volume: the last device that attach -nomount printed, else the one diskutil lists by name.
volume_device() {
  device="$(printf '%s\n' "$1" | awk '$1 ~ /^\/dev\/disk/ { d = $1 } END { print d }')"
  if [ -z "$device" ]; then
    device="$("$DISKUTIL" list | awk -v name="$NAME" '$0 ~ name { print $NF; exit }')"
  fi
  printf '%s' "$device"
}

attempt() {
  if [ -z "$IMAGE" ]; then
    "$DISKUTIL" mount -mountOptions nobrowse "$NAME" || return 1
    return 0
  fi
  if [ ! -e "$IMAGE" ]; then
    log "disk image $IMAGE not found (is its disk connected?)"
    return 1
  fi
  if "$HDIUTIL" attach -nobrowse "$IMAGE"; then
    return 0
  fi
  log "plain attach failed; attaching without mounting and mounting the volume"
  out="$("$HDIUTIL" attach -nomount "$IMAGE")"
  device="$(volume_device "$out")"
  if [ -z "$device" ]; then
    log "no device found for $IMAGE"
    return 1
  fi
  "$DISKUTIL" mount -mountOptions nobrowse "$device"
}

alert() {
  log "CRITICAL: $MOUNT_POINT is still not mounted after $1 attempts; the boros heart stays stopped"
  "$OSASCRIPT" -e "display notification \"$MOUNT_POINT is not mounted after $1 attempts: the heart stays stopped. Connect the disk or mount it with Disk Utility.\" with title \"boros: state volume missing\" sound name \"Sosumi\"" ||
    log "could not show the notification"
}

failures=0
while ! mounted; do
  if attempt && mounted; then
    break
  fi
  failures=$((failures + 1))
  if [ "$failures" -eq "$ALERT_AFTER" ]; then
    alert "$failures"
  fi
  if [ "$MAX_ATTEMPTS" -gt 0 ] && [ "$failures" -ge "$MAX_ATTEMPTS" ]; then
    log "giving up after $failures attempts"
    exit 1
  fi
  log "attempt $failures failed; next in ${DELAY}s"
  "$SLEEP" "$DELAY"
  DELAY=$((DELAY * 2))
  if [ "$DELAY" -gt "$MAX_DELAY" ]; then
    DELAY="$MAX_DELAY"
  fi
done
log "$MOUNT_POINT is mounted"
exit 0
