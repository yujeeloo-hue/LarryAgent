#! /bin/sh
# JellyBot agentd installer — bootstraps (and upgrades) a headless device node.
#
# Ships inside every release tarball next to package.json/systemd/, so both the
# first install and later upgrades are one command:
#
#   tar -xzf jellybot-agentd-<version>-linux-arm64.tar.gz
#   sudo jellybot-agentd-<version>-linux-arm64/install.sh
#
# Installs the release under <prefix>/<version> and flips the `current`
# symlink, then installs *all* systemd units — the agent service plus the root
# update/reboot watchers, so the console's Maintenance card (restart, update,
# reboot) works without a separate `agentd install-updater` step.
set -eu

PREFIX_DEFAULT=/opt/jellybot-agentd
UNIT_DIR_DEFAULT=/etc/systemd/system
SERVICE_USER_DEFAULT=jellybot-agent
SERVICE_NAME=jellybot-agentd
UPDATER_PATH_UNIT=jellybot-agentd-update.path
REBOOT_PATH_UNIT=jellybot-agentd-reboot.path
UNIT_NAMES="jellybot-agentd.service jellybot-agentd-update.path jellybot-agentd-update.service jellybot-agentd-reboot.path jellybot-agentd-reboot.service"

PREFIX=$PREFIX_DEFAULT
UNIT_DIR=$UNIT_DIR_DEFAULT
SERVICE_USER=$SERVICE_USER_DEFAULT
WITH_UPDATER=1
WITH_SYSTEMD=1
FORCE=0
DRY_RUN=0

usage() {
  cat <<'EOF'
JellyBot agentd installer (run from inside the release tarball)

Usage: sudo install.sh [options]

  --prefix <dir>        Install root (default /opt/jellybot-agentd)
  --unit-dir <dir>      systemd unit directory (default /etc/systemd/system)
  --user <name>         Service user (default jellybot-agent)
  --no-updater          Skip the root update/reboot watcher units
                        (the console's Maintenance card stays disabled)
  --no-systemd          Copy units but do not daemon-reload/enable them
  --force               Reinstall the same version in place
  --dry-run             Print the plan and exit
  -h, --help            This text

Installs: <prefix>/<version> (release tree), <prefix>/current symlink,
/etc/jellybot-agent (config, 0700), /var/lib/jellybot-agent (data, 0700),
/srv/jellybot-agent/workspaces (workspaces).

Then configure the device (relay URL + keys):
  sudo <prefix>/current/bin/agentd setup
EOF
}

log() { printf '[install] %s\n' "$*"; }
warn() { printf '[install] ⚠ %s\n' "$*" >&2; }
die() {
  printf '[install] ✖ %s\n' "$*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case $1 in
    --prefix)
      [ $# -ge 2 ] || die "--prefix needs a value"
      PREFIX=${2%/}
      shift 2
      ;;
    --prefix=*)
      PREFIX=$(printf '%s' "${1#*=}" | sed 's#/$##')
      shift
      ;;
    --unit-dir)
      [ $# -ge 2 ] || die "--unit-dir needs a value"
      UNIT_DIR=${2%/}
      shift 2
      ;;
    --unit-dir=*)
      UNIT_DIR=$(printf '%s' "${1#*=}" | sed 's#/$##')
      shift
      ;;
    --user)
      [ $# -ge 2 ] || die "--user needs a value"
      SERVICE_USER=$2
      shift 2
      ;;
    --user=*)
      SERVICE_USER=${1#*=}
      shift
      ;;
    --no-updater) WITH_UPDATER=0; shift ;;
    --no-systemd) WITH_SYSTEMD=0; shift ;;
    --force) FORCE=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
done

[ -n "$PREFIX" ] || die "--prefix must not be empty"
[ -n "$UNIT_DIR" ] || die "--unit-dir must not be empty"

SRC=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
[ -f "$SRC/package.json" ] || die "run this script from inside the extracted release tarball ($SRC/package.json is missing)"
[ -d "$SRC/systemd" ] || die "release ships no systemd units ($SRC/systemd is missing)"

VERSION=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$SRC/package.json" | head -n 1)
[ -n "$VERSION" ] || die "cannot read the version from $SRC/package.json"
TARGET=$PREFIX/$VERSION
DATA_DIR=/var/lib/jellybot-agent
CONFIG_DIR=/etc/jellybot-agent
HOME_DIR=/srv/jellybot-agent
QUEUE_DIR=$DATA_DIR/update-queue
STATUS_DIR=$DATA_DIR/update-status

UNIT_FILES=$UNIT_NAMES
if [ "$WITH_UPDATER" = 0 ]; then
  UNIT_FILES="$SERVICE_NAME.service"
fi

print_plan() {
  cat <<EOF
Release:        $SRC (v$VERSION)
Install root:   $PREFIX
Version tree:   $TARGET
Current link:   $PREFIX/current
Previous link:  $PREFIX/previous
Unit dir:       $UNIT_DIR
Units:          $(printf '%s' "$UNIT_FILES" | tr ' ' '\n' | tr '\n' ' ')
Service user:   $SERVICE_USER
Config/data:    $CONFIG_DIR (0700), $DATA_DIR (0700)
Workspaces:     $HOME_DIR/workspaces
Updater:        $([ "$WITH_UPDATER" = 1 ] && echo 'yes (update + reboot watchers)' || echo 'skipped (--no-updater)')
systemd:        $([ "$WITH_SYSTEMD" = 1 ] && echo 'reload + enable' || echo 'skipped (--no-systemd)')
EOF
}

if [ "$DRY_RUN" = 1 ]; then
  print_plan
  exit 0
fi

[ "$(uname -s)" = Linux ] || die "this installer targets Linux (systemd); other platforms have no headless package"
[ "$(id -u)" = 0 ] || die "run as root: sudo $0"

case $(uname -m) in
  aarch64 | arm64) ARCH=arm64 ;;
  x86_64 | amd64) ARCH=x64 ;;
  *) ARCH=$(uname -m) ;;
esac
log "release v$VERSION ($ARCH) → $PREFIX"

# --- service user + directories ----------------------------------------------
if ! grep -q "^$SERVICE_USER:" /etc/passwd; then
  if command -v useradd >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$HOME_DIR" --shell /usr/sbin/nologin "$SERVICE_USER" \
      || die "could not create the service user $SERVICE_USER"
    log "created service user $SERVICE_USER"
  else
    die "user $SERVICE_USER is missing and useradd is unavailable — create it manually"
  fi
else
  log "service user $SERVICE_USER present"
fi
SERVICE_GROUP=$(id -gn "$SERVICE_USER" 2>/dev/null || echo "$SERVICE_USER")

mkdir -p "$PREFIX" "$CONFIG_DIR" "$DATA_DIR" "$QUEUE_DIR" "$STATUS_DIR" "$HOME_DIR/workspaces"
chown -R "$SERVICE_USER:$SERVICE_GROUP" "$CONFIG_DIR" "$DATA_DIR" "$HOME_DIR"
chmod 700 "$CONFIG_DIR" "$DATA_DIR"
chmod 755 "$QUEUE_DIR" "$STATUS_DIR" "$HOME_DIR" "$HOME_DIR/workspaces"
log "directories ready ($CONFIG_DIR, $DATA_DIR, $HOME_DIR/workspaces)"

# --- release tree ------------------------------------------------------------
if [ -d "$TARGET" ]; then
  if [ "$FORCE" = 1 ]; then
    RETIRED=$TARGET.bak-$(date +%Y%m%d%H%M%S)
    mv "$TARGET" "$RETIRED"
    log "existing $VERSION moved aside → $RETIRED"
  else
    die "$TARGET already exists — pass --force to reinstall the same version"
  fi
fi
INCOMING=$PREFIX/.$VERSION.incoming
rm -rf "$INCOMING"
mkdir -p "$INCOMING"
cp -a "$SRC/." "$INCOMING/"
chmod 755 "$INCOMING/bin/agentd" "$INCOMING/lib/node/bin/node" "$INCOMING/install.sh" 2>/dev/null || true
mv "$INCOMING" "$TARGET"
log "installed $TARGET"

# node must execute on this host before we flip the symlink
"$TARGET/lib/node/bin/node" --version >/dev/null 2>&1 || die "the bundled node cannot run on this host ($TARGET/lib/node/bin/node)"
"$TARGET/bin/agentd" version >/dev/null 2>&1 || die "the installed CLI does not start ($TARGET/bin/agentd version)"

PREVIOUS_TARGET=
if [ -L "$PREFIX/current" ]; then
  PREVIOUS_TARGET=$(readlink "$PREFIX/current")
  case $PREVIOUS_TARGET in
    /*) : ;;
    *) PREVIOUS_TARGET=$PREFIX/$PREVIOUS_TARGET ;;
  esac
fi
ln -sfn "$TARGET" "$PREFIX/current"
if [ -n "$PREVIOUS_TARGET" ] && [ "$PREVIOUS_TARGET" != "$TARGET" ]; then
  ln -sfn "$PREVIOUS_TARGET" "$PREFIX/previous"
  log "current → $TARGET (previous → $PREVIOUS_TARGET)"
else
  log "current → $TARGET"
fi

# --- systemd units -----------------------------------------------------------
mkdir -p "$UNIT_DIR"
UNITS_CHANGED=0
for name in $UNIT_FILES; do
  source_unit=$SRC/systemd/$name
  [ -f "$source_unit" ] || die "release is missing systemd/$name"
  rendered=$UNIT_DIR/.$name.new
  sed -e "s#/opt/jellybot-agentd#$PREFIX#g" \
    -e "s#^User=jellybot-agent#User=$SERVICE_USER#" \
    -e "s#^Group=jellybot-agent#Group=$SERVICE_GROUP#" \
    "$source_unit" >"$rendered"
  chmod 644 "$rendered"
  if [ -f "$UNIT_DIR/$name" ] && cmp -s "$rendered" "$UNIT_DIR/$name"; then
    rm -f "$rendered"
    log "unit current: $name"
    continue
  fi
  mv "$rendered" "$UNIT_DIR/$name"
  UNITS_CHANGED=1
  log "unit installed: $UNIT_DIR/$name"
done

if [ "$WITH_SYSTEMD" = 0 ]; then
  warn "systemd steps skipped — enable manually:"
  warn "  systemctl daemon-reload && systemctl enable --now $SERVICE_NAME"
  if [ "$WITH_UPDATER" = 1 ]; then
    warn "  systemctl enable --now $UPDATER_PATH_UNIT $REBOOT_PATH_UNIT"
  fi
elif ! command -v systemctl >/dev/null 2>&1; then
  warn "systemctl not found — this host is not running systemd; units were copied but not enabled"
else
  if [ "$UNITS_CHANGED" = 1 ]; then
    systemctl daemon-reload || warn "systemctl daemon-reload failed — run it manually"
  fi
  systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || warn "could not enable $SERVICE_NAME"
  if systemctl is-active --quiet "$SERVICE_NAME"; then
    systemctl restart "$SERVICE_NAME" \
      && log "restarted $SERVICE_NAME" \
      || warn "restart failed — run: systemctl restart $SERVICE_NAME"
  else
    log "service not started yet (run setup first, then: systemctl enable --now $SERVICE_NAME)"
  fi
  if [ "$WITH_UPDATER" = 1 ]; then
    for unit in "$UPDATER_PATH_UNIT" "$REBOOT_PATH_UNIT"; do
      if systemctl enable --now "$unit" >/dev/null 2>&1; then
        log "unit active: $unit"
      else
        warn "could not enable $unit — run: systemctl enable --now $unit"
      fi
    done
  fi
fi

PREV_LINE=
if [ -n "$PREVIOUS_TARGET" ] && [ "$PREVIOUS_TARGET" != "$TARGET" ]; then
  PREV_LINE="  previous →  $PREVIOUS_TARGET   (agentd rollback returns here)"
fi
MAINT_LINE=
if [ "$WITH_UPDATER" = 1 ]; then
  MAINT_LINE="  4. Remote maintenance:     console → Devices → Maintenance (restart / update / reboot)"
fi

cat <<EOF

JellyBot agentd v$VERSION installed.

  binary      $PREFIX/current/bin/agentd
  current  →  $TARGET
$PREV_LINE
  data        $DATA_DIR
  config      $CONFIG_DIR/settings.json

Next steps
  1. Configure the device:   sudo $PREFIX/current/bin/agentd setup
  2. Start the service:      sudo systemctl enable --now $SERVICE_NAME
  3. Watch the logs:         journalctl -u $SERVICE_NAME -f
$MAINT_LINE
EOF
