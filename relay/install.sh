#!/bin/sh
set -eu

MANIFEST_URLS="https://larryagent.online/download/downloads.json https://jellybot.cloud/download/downloads.json"
SERVICE_NAME=jellybot-relay
UNIT_PATH="/etc/systemd/system/${SERVICE_NAME}.service"
PREFIX_DEFAULT=/opt/jellybot-relay
PORT_DEFAULT=8788
BASE_PATH_DEFAULT=/relay
PORT="${JELLYBOT_RELAY_PORT:-$PORT_DEFAULT}"
BASE_PATH="${JELLYBOT_RELAY_BASE_PATH:-$BASE_PATH_DEFAULT}"
BASE_PATH_EXPLICIT=0
[ -n "${JELLYBOT_RELAY_BASE_PATH:-}" ] && BASE_PATH_EXPLICIT=1
DOMAIN="${JELLYBOT_RELAY_DOMAIN:-}"
PROXY="${JELLYBOT_RELAY_PROXY:-}"
ADMIN_USER="${JELLYBOT_RELAY_ADMIN_USER:-}"
ADMIN_PASSWORD="${JELLYBOT_RELAY_ADMIN_PASSWORD:-}"
VERSION=""
PREFIX=""
NO_SYSTEMD=0
FORCE=0
DRY_RUN=0
MODE=auto
tmpdir=""
stty_hidden=0

log() { printf '[install] %s\n' "$*"; }
warn() { printf '[install] note: %s\n' "$*" >&2; }
die() { printf '[install] error: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
JellyBot Relay installer

Guided (default on a terminal):
  --interactive     ask for install directory, port, domain, proxy and credentials
                    (default when a terminal is attached)
  --non-interactive use the flags/environment/defaults without asking (also --yes)
  --dry-run         print the resolved configuration, unit and proxy block, change nothing

  --version=X.Y.Z   install a specific release (default: latest from the manifest)
  --prefix=DIR      install directory (default /opt/jellybot-relay)
  --port=N          local listen port (default 8788, bound to 127.0.0.1 only)
  --domain=HOST     public host name for the reverse proxy (e.g. relay.example.com)
  --proxy=caddy     write and reload a Caddy site block for --domain
  --proxy=nginx     write and reload an nginx server block for --domain
  --proxy=none      leave the reverse proxy to you (default)
  --admin-user=NAME console login name created on first boot (default admin)
  --admin-password=PW
                    console password, written to <prefix>/relay.env (mode 600)
  --no-systemd      run the server as a background process without systemd (dev)
  --force           reinstall even when the installed version already matches
  --help            show this text

Environment overrides: JELLYBOT_RELAY_PORT (default 8788),
JELLYBOT_RELAY_BASE_PATH (default /relay, must match the shipped console build),
JELLYBOT_RELAY_DOMAIN, JELLYBOT_RELAY_PROXY, JELLYBOT_RELAY_ADMIN_USER,
JELLYBOT_RELAY_ADMIN_PASSWORD.
EOF
}

for arg in "$@"; do
  case "$arg" in
    --version=*) VERSION="${arg#--version=}" ;;
    --prefix=*) PREFIX="${arg#--prefix=}" ;;
    --port=*) PORT="${arg#--port=}" ;;
    --base-path=*) BASE_PATH="${arg#--base-path=}"; BASE_PATH_EXPLICIT=1 ;;
    --domain=*) DOMAIN="${arg#--domain=}" ;;
    --proxy=*) PROXY="${arg#--proxy=}" ;;
    --admin-user=*) ADMIN_USER="${arg#--admin-user=}" ;;
    --admin-password=*) ADMIN_PASSWORD="${arg#--admin-password=}" ;;
    --interactive) MODE=interactive ;;
    --non-interactive|--yes) MODE=quiet ;;
    --dry-run) DRY_RUN=1 ;;
    --no-systemd) NO_SYSTEMD=1 ;;
    --force) FORCE=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $arg (see --help)" ;;
  esac
done

is_port_number() {
  case "$1" in
    ''|*[!0-9]*) return 1 ;;
  esac
  [ "$1" -ge 1 ] && [ "$1" -le 65535 ]
}

normalize_base() {
  _raw="$(printf '%s' "${1:-}" | sed -e 's|^/*||' -e 's|/*$||')"
  if [ -z "$_raw" ]; then
    printf ''
  else
    printf '/%s' "$_raw"
  fi
}

render_unit() {
  sed -e "s|__PREFIX__|$PREFIX|g" -e "s|__PORT__|$PORT|g" \
      -e "s|__BASE_PATH__|$BASE_PATH|g" -e "s|__NODE__|$NODE_BIN|g" "$1"
}

render_caddy() {
  cat <<EOF
# >>> jellybot-relay (managed by $SERVICE_NAME install.sh) >>>
$1 {
	encode gzip
	reverse_proxy 127.0.0.1:$PORT
}
# <<< jellybot-relay <<<
EOF
}

render_nginx() {
  cat <<EOF
# jellybot-relay (managed by install.sh)
server {
    listen 80;
    listen [::]:80;
    server_name $1;

    location / {
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_pass http://127.0.0.1:$PORT;
    }
}
# then run: certbot --nginx -d $1
EOF
}

is_port_number "$PORT" || die "--port needs a number between 1 and 65535 (got '$PORT')"
case "$PROXY" in
  ''|caddy|nginx|none) ;;
  *) die "--proxy must be caddy, nginx or none (got '$PROXY')" ;;
esac
BASE_PATH="$(normalize_base "$BASE_PATH")"
[ -n "$PREFIX" ] || PREFIX="$PREFIX_DEFAULT"

# Fail fast before asking questions: a dry run is allowed anywhere, a real run is not.
if [ "$DRY_RUN" != 1 ]; then
  [ "$(uname -s)" = "Linux" ] || die "this installer targets Linux (found $(uname -s))"
  [ "$(id -u)" = "0" ] || die "please re-run as root, e.g.: curl -fsSL … | sudo bash -s --"
  if ! command -v node >/dev/null 2>&1; then
    warn "Node.js >= 22 is required and was not found. Install it, then re-run this installer:"
    if command -v apt-get >/dev/null 2>&1; then
      printf '    curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs\n' >&2
    elif command -v dnf >/dev/null 2>&1; then
      printf '    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash - && dnf install -y nodejs\n' >&2
    elif command -v yum >/dev/null 2>&1; then
      printf '    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash - && yum install -y nodejs\n' >&2
    else
      printf '    https://nodejs.org/en/download/package-manager\n' >&2
    fi
    die "Node.js >= 22 not found"
  fi
fi

unset CDPATH
SCRIPT_DIR="$(cd "$(dirname -- "$0")" && pwd)"

# ---------------------------------------------------------------- prompts ---
# `curl … | sudo bash` feeds the script itself on stdin, so questions are asked
# on /dev/tty. A local run may also take answers from stdin (script read from a
# file), which keeps the guide scriptable.
if (: </dev/tty) 2>/dev/null; then
  PROMPT_SRC=tty
elif [ -f "$0" ]; then
  PROMPT_SRC=stdin
else
  PROMPT_SRC=none
fi
if [ "$MODE" = auto ]; then
  if [ "$PROMPT_SRC" = tty ]; then MODE=interactive; else MODE=quiet; fi
fi
if [ "$MODE" = interactive ] && [ "$PROMPT_SRC" = none ]; then
  die "--interactive needs a terminal, or run the script from a file and pipe the answers"
fi

emit() {
  if [ "$PROMPT_SRC" = tty ]; then
    printf '%s' "$1" > /dev/tty 2>/dev/null || true
  else
    printf '%s' "$1" >&2
  fi
}

read_answer() {
  if [ "$PROMPT_SRC" = tty ]; then
    if IFS= read -r _reply < /dev/tty 2>/dev/null; then :; else _reply=""; fi
  else
    if IFS= read -r _reply; then :; else _reply=""; fi
  fi
}

say() { emit "$*"; emit "
"; }

ask() {
  if [ -n "$2" ]; then
    emit "$1 [$2]: "
  else
    emit "$1: "
  fi
  read_answer
  if [ -z "$_reply" ]; then ANSWER="$2"; else ANSWER="$_reply"; fi
}

ask_hidden() {
  emit "$1: "
  if [ "$PROMPT_SRC" = tty ] && command -v stty >/dev/null 2>&1; then
    stty_hidden=1
    stty -echo < /dev/tty 2>/dev/null || true
  fi
  read_answer
  if [ "$stty_hidden" = 1 ]; then
    stty echo < /dev/tty 2>/dev/null || true
    stty_hidden=0
  fi
  emit "
"
  ANSWER="$_reply"
}

random_password() {
  if [ -r /dev/urandom ]; then
    tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 18
  else
    printf 'relay-%s' "$$"
  fi
}

port_busy() {
  if command -v ss >/dev/null 2>&1; then
    if [ -n "$(ss -Hltn "sport = :$1" 2>/dev/null | head -n 1)" ]; then return 0; fi
    return 1
  fi
  if command -v netstat >/dev/null 2>&1; then
    if netstat -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]$1\$"; then return 0; fi
    return 1
  fi
  return 1
}

own_service_active() {
  command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null
}

# Prefill the guide from an existing installation so upgrades are a few Enters.
if [ -f "$UNIT_PATH" ]; then
  unit_port="$(sed -n 's/^Environment=RELAY_PORT=//p' "$UNIT_PATH" 2>/dev/null | head -n 1)"
  unit_base="$(sed -n 's/^Environment=RELAY_BASE_PATH=//p' "$UNIT_PATH" 2>/dev/null | head -n 1)"
  if [ "$BASE_PATH_EXPLICIT" != 1 ] && [ -n "$unit_base" ]; then BASE_PATH="$unit_base"; fi
  if [ "$PORT" = "$PORT_DEFAULT" ] && [ -n "$unit_port" ]; then PORT="$unit_port"; fi
fi

# ---------------------------------------------------------------- dry run ---
print_plan() {
  NODE_BIN="${NODE_BIN:-/usr/bin/node}"
  printf '[dry-run] nothing is written; this is the resolved plan\n'
  printf '  version  : %s\n' "${VERSION:-latest from the manifest}"
  printf '  prefix   : %s\n' "$PREFIX"
  printf '  listen   : 127.0.0.1:%s%s/\n' "$PORT" "$BASE_PATH"
  printf '  console  : http://127.0.0.1:%s%s/\n' "$PORT" "$BASE_PATH"
  printf '  domain   : %s\n' "${DOMAIN:-(none)}"
  printf '  proxy    : %s\n' "${PROXY:-none}"
  printf '  admin    : %s%s\n' "${ADMIN_USER:-admin}" \
    "$([ -n "$ADMIN_PASSWORD" ] && printf ' (password from --admin-password/relay.env)' || printf ' (random password on first boot)')"
  printf '  service  : %s\n' "$([ "$NO_SYSTEMD" = 1 ] && printf 'background process' || printf "systemd ${SERVICE_NAME}")"
  printf '\n--- systemd unit ---\n'
  if [ -f "$SCRIPT_DIR/jellybot-relay.service" ]; then
    render_unit "$SCRIPT_DIR/jellybot-relay.service"
  else
    printf '(jellybot-relay.service is not next to this script)\n'
  fi
  printf '\n--- reverse proxy ---\n'
  case "$PROXY" in
    caddy) render_caddy "${DOMAIN:-relay.example.com}" ;;
    nginx) render_nginx "${DOMAIN:-relay.example.com}" ;;
    *) printf '(none — configure your own reverse proxy to 127.0.0.1:%s)\n' "$PORT" ;;
  esac
}

# ------------------------------------------------------------------ guide ---
if [ "$MODE" = interactive ]; then
  say ""
  say "JellyBot Relay setup"
  say "Enter keeps the value in brackets; nothing has been written yet, Ctrl-C exits."
  say ""
  say "[1/4] Install location"
  ask "Install directory" "$PREFIX"
  PREFIX="$ANSWER"

  say ""
  say "[2/4] Listen port (the relay binds 127.0.0.1 only; the proxy faces the internet)"
  tries=0
  while [ "$tries" -lt 5 ]; do
    tries=$((tries + 1))
    ask "Local port" "$PORT"
    PORT="$ANSWER"
    if ! is_port_number "$PORT"; then
      say "  ! needs a number between 1 and 65535."
      continue
    fi
    if own_service_active; then
      break
    fi
    if port_busy "$PORT"; then
      say "  ! port $PORT is already taken by another process."
      continue
    fi
    break
  done
  is_port_number "$PORT" || die "--port needs a number between 1 and 65535 (got '$PORT')"

  say ""
  say "[3/4] Public access (skip it if only this host will open the console)"
  ask "Domain, e.g. relay.example.com — leave empty to stay on 127.0.0.1" "$DOMAIN"
  DOMAIN="$ANSWER"
  PROXY=none
  if [ -n "$DOMAIN" ]; then
    say "  Reverse proxy: 1) Caddy (obtains the HTTPS certificate) 2) nginx (with certbot) 3) I'll do it myself"
    ask "Choice" "1"
    case "$ANSWER" in
      1|caddy|Caddy) PROXY=caddy ;;
      2|nginx|Nginx) PROXY=nginx ;;
      *) PROXY=none ;;
    esac
  fi

  say ""
  say "[4/4] Console administrator"
  if [ -f "$PREFIX/data/auth.json" ]; then
    say "  $PREFIX/data/auth.json already exists — keeping the current login."
  else
    ask "Username" "${ADMIN_USER:-admin}"
    ADMIN_USER="$ANSWER"
    say "  Empty password = a random one is generated and stored in $PREFIX/relay.env (mode 600)."
    ask_hidden "Password"
    ADMIN_PASSWORD="$ANSWER"
    if [ -z "$ADMIN_PASSWORD" ]; then
      ADMIN_PASSWORD="$(random_password)"
      GENERATED_PASSWORD=1
    fi
    case "$ADMIN_PASSWORD" in
      ??????*) ;;
      *) say "  ! shorter than 6 characters — it works, but change it in the console afterwards." ;;
    esac
  fi

  say ""
  say "About to run:"
  say "  version   : ${VERSION:-latest release}"
  say "  directory : $PREFIX"
  say "  listen    : 127.0.0.1:$PORT$BASE_PATH/"
  say "  domain    : ${DOMAIN:-(none)}${DOMAIN:+  → $PROXY}"
  say "  admin     : ${ADMIN_USER:-admin}${ADMIN_PASSWORD:+ (written to relay.env)}"
  if [ "$NO_SYSTEMD" = 1 ]; then
    say "  service   : background process (no systemd)"
  else
    say "  service   : systemd ${SERVICE_NAME}"
  fi
  ask "Continue? (y/N)" "y"
  case "$ANSWER" in
    y|Y|yes|YES) ;;
    *) say "Cancelled — nothing was written."; exit 0 ;;
  esac
  say ""
fi

if [ "$DRY_RUN" = 1 ]; then
  print_plan
  exit 0
fi

# -------------------------------------------------------------- preflight ---
NODE_BIN="$(command -v node)"
node_major="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]')"
case "$node_major" in
  ''|*[!0-9]*) die "cannot parse node version: $("$NODE_BIN" --version)" ;;
esac
[ "$node_major" -ge 22 ] || die "Node.js >= 22 required, found $("$NODE_BIN" --version)"
log "node $("$NODE_BIN" --version) ($("$NODE_BIN" -p 'process.arch'))"
for tool in curl sha256sum tar; do
  command -v "$tool" >/dev/null 2>&1 || die "missing required tool: $tool"
done
if [ "$NO_SYSTEMD" != 1 ]; then
  command -v systemctl >/dev/null 2>&1 || die "systemctl not found (use --no-systemd for a systemd-less setup)"
fi
if ! own_service_active && port_busy "$PORT"; then
  warn "port $PORT is already in use by another process — the relay may fail to bind (pick another with --port)"
fi

# --------------------------------------------------------- fetch a release ---
SRC=""
if [ -f "$SCRIPT_DIR/VERSION" ] && [ -d "$SCRIPT_DIR/dist" ]; then
  SRC="$SCRIPT_DIR"
  VERSION="$(cat "$SRC/VERSION")"
  log "local mode: installing from extracted tarball (v$VERSION)"
else
  meta=""
  base_url=""
  for url in $MANIFEST_URLS; do
    manifest="$(curl -fsSL --max-time 20 "$url" 2>/dev/null)" || continue
    meta="$(printf '%s' "$manifest" | "$NODE_BIN" -e '
      let raw = "";
      process.stdin.on("data", (c) => (raw += c));
      process.stdin.on("end", () => {
        const relay = JSON.parse(raw).relay;
        if (!relay) process.exit(1);
        const safe = (v) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v);
        if (!safe(relay.version) || !safe(relay.file) || !/^[0-9a-f]{64}$/.test(relay.sha256 || "")) process.exit(1);
        console.log(relay.version + "\t" + relay.file + "\t" + relay.sha256.toLowerCase());
      });
    ')" || continue
    base_url="${url%/download/downloads.json}"
    break
  done
  [ -n "$meta" ] || die "cannot read the release manifest (tried: $MANIFEST_URLS) — is the network up?"
  manifest_version="$(printf '%s' "$meta" | cut -f1)"
  manifest_file="$(printf '%s' "$meta" | cut -f2)"
  manifest_sha="$(printf '%s' "$meta" | cut -f3)"
  if [ -z "$VERSION" ]; then
    VERSION="$manifest_version"
    FILE="$manifest_file"
    EXPECTED_SHA="$manifest_sha"
  else
    FILE="jellybot-relay-${VERSION}.tar.gz"
    EXPECTED_SHA=""
    if [ "$VERSION" = "$manifest_version" ]; then
      EXPECTED_SHA="$manifest_sha"
    else
      sidecar="$(curl -fsSL --max-time 20 "${base_url}/download/${FILE}.sha256" 2>/dev/null)" \
        || die "version $VERSION is not the latest and has no .sha256 sidecar on the server"
      EXPECTED_SHA="$(printf '%s' "$sidecar" | awk 'NR==1 {print $1}')"
      case "$EXPECTED_SHA" in
        *[!0-9a-f]*|'') die "invalid .sha256 sidecar for $FILE" ;;
        ????????????????????????????????????????) ;;
        *) die "invalid .sha256 sidecar for $FILE" ;;
      esac
    fi
  fi
  log "remote mode: latest relay release is v$manifest_version, installing v$VERSION"
fi

cleanup() {
  if [ "$stty_hidden" = 1 ]; then
    stty echo </dev/tty 2>/dev/null || true
    stty_hidden=0
  fi
  if [ -n "$tmpdir" ]; then
    rm -rf "$tmpdir"
  fi
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT TERM

tmpdir="$(mktemp -d "/tmp/${SERVICE_NAME}-install.XXXXXX")"
if [ -z "$SRC" ]; then
  log "downloading ${FILE} from ${base_url}/download/"
  curl -fL --retry 3 --max-time 300 -o "$tmpdir/$FILE" "${base_url}/download/${FILE}" \
    || die "download failed: ${base_url}/download/${FILE}"
  printf '%s  %s\n' "$EXPECTED_SHA" "$tmpdir/$FILE" | sha256sum -c - >/dev/null \
    || die "sha256 mismatch for $FILE — the download is corrupted or the manifest is stale"
  log "sha256 verified"
  tar -xzf "$tmpdir/$FILE" -C "$tmpdir" || die "tar extraction failed"
  for d in "$tmpdir"/jellybot-relay-*/; do
    [ -d "$d" ] && SRC="$d"
  done
  [ -n "$SRC" ] || die "tarball did not contain a jellybot-relay-<version>/ directory"
fi

# The shipped console is compiled with a fixed URL prefix; adopt it so the web
# assets keep resolving instead of trusting a hand-typed value.
if [ -f "$SRC/public/index.html" ]; then
  bundle_base="$(sed -n 's|.*src="\([^"]*\)/assets/.*|\1|p' "$SRC/public/index.html" | head -n 1)"
  bundle_base="$(normalize_base "$bundle_base")"
  if [ "$BASE_PATH" != "$bundle_base" ]; then
    if [ "$BASE_PATH_EXPLICIT" = 1 ]; then
      warn "the shipped console is built for '${bundle_base:-/}' — using that prefix instead of '$BASE_PATH'"
    fi
    BASE_PATH="$bundle_base"
  fi
  log "console prefix: ${BASE_PATH:-/}"
fi

ts="$(date +%Y%m%d-%H%M%S)"
already_current=0
if [ -f "$PREFIX/VERSION" ] && [ "$(cat "$PREFIX/VERSION" 2>/dev/null || true)" = "$VERSION" ] && [ "$FORCE" != 1 ]; then
  already_current=1
  log "v$VERSION already installed at $PREFIX (use --force to reinstall)"
else
  mkdir -p "$PREFIX"
  for item in dist public node_modules package.json package-lock.json install.sh jellybot-relay.service VERSION; do
    [ -e "$SRC/$item" ] || continue
    if [ -e "$PREFIX/$item" ]; then
      mv "$PREFIX/$item" "$PREFIX/$item.bak-$ts"
      log "backed up $item -> $item.bak-$ts"
    fi
    cp -a "$SRC/$item" "$PREFIX/$item"
  done
  log "installed v$VERSION -> $PREFIX (data dir untouched)"
fi

# Console credentials: systemd reads them from an optional 0600 env file, so the
# unit stays free of secrets and first boot never has to print a random password.
env_value() {
  printf '"%s"' "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"
}
if [ -n "$ADMIN_USER" ] && [ -z "$ADMIN_PASSWORD" ] && [ ! -f "$PREFIX/data/auth.json" ]; then
  ADMIN_PASSWORD="$(random_password)"
  GENERATED_PASSWORD=1
fi
if [ -n "$ADMIN_PASSWORD" ]; then
  if [ -f "$PREFIX/data/auth.json" ]; then
    warn "existing console credentials in $PREFIX/data/auth.json win — change the password from the console"
  else
    if [ -f "$PREFIX/relay.env" ]; then
      mv "$PREFIX/relay.env" "$PREFIX/relay.env.bak-$ts"
      log "backed up relay.env -> relay.env.bak-$ts"
    fi
    {
      printf 'RELAY_ADMIN_USER=%s\n' "$(env_value "${ADMIN_USER:-admin}")"
      printf 'RELAY_ADMIN_PASSWORD=%s\n' "$(env_value "$ADMIN_PASSWORD")"
    } > "$PREFIX/relay.env"
    chmod 600 "$PREFIX/relay.env"
    log "console credentials written to $PREFIX/relay.env (mode 600)"
  fi
fi

# --------------------------------------------------------- proxy rendering ---
strip_caddy_block() {
  awk '
    /# >>> jellybot-relay/ { skip = 1 }
    skip != 1 { print }
    /# <<< jellybot-relay/ { skip = 0 }
  ' "$1"
}

proxy_status="not configured"
apply_proxy() {
  [ "$PROXY" = caddy ] || [ "$PROXY" = nginx ] || return 0
  [ -n "$DOMAIN" ] || { warn "reverse proxy skipped: no --domain given"; return 0; }
  if [ "$PROXY" = caddy ]; then
    caddyfile=/etc/caddy/Caddyfile
    if [ ! -f "$caddyfile" ]; then
      log "no $caddyfile — leaving Caddy alone; paste the block from the summary"
      return 0
    fi
    cp -a "$caddyfile" "$caddyfile.bak-$ts"
    strip_caddy_block "$caddyfile" > "$tmpdir/Caddyfile"
    render_caddy "$DOMAIN" >> "$tmpdir/Caddyfile"
    cat "$tmpdir/Caddyfile" > "$caddyfile"
    if command -v caddy >/dev/null 2>&1 && ! caddy validate --config "$caddyfile" --adapter caddyfile >/dev/null 2>&1; then
      cp -a "$caddyfile.bak-$ts" "$caddyfile"
      warn "caddy rejected the generated config — restored the previous Caddyfile, left Caddy untouched"
      return 0
    fi
    log "wrote $caddyfile (backup: Caddyfile.bak-$ts)"
    if command -v systemctl >/dev/null 2>&1; then
      systemctl reload caddy >/dev/null 2>&1 || systemctl restart caddy >/dev/null 2>&1 \
        || warn "caddy is not running — start it with: systemctl enable --now caddy"
    fi
    proxy_status="caddy"
  else
    conf=/etc/nginx/conf.d/${SERVICE_NAME}.conf
    mkdir -p "$(dirname "$conf")"
    if [ -f "$conf" ]; then cp -a "$conf" "$conf.bak-$ts"; fi
    render_nginx "$DOMAIN" > "$conf"
    if command -v nginx >/dev/null 2>&1 && ! nginx -t >/dev/null 2>&1; then
      if [ -f "$conf.bak-$ts" ]; then
        cp -a "$conf.bak-$ts" "$conf"
      else
        mv "$conf" "$conf.rejected-$ts"
      fi
      warn "nginx rejected the generated config — restored the previous state, left nginx untouched"
      return 0
    fi
    log "wrote $conf$( [ -f "$conf.bak-$ts" ] && printf ' (backup: %s.bak-%s)' "$conf" "$ts")"
    if command -v systemctl >/dev/null 2>&1; then
      systemctl reload nginx >/dev/null 2>&1 \
        || warn "nginx is not running — start it with: systemctl enable --now nginx"
    fi
    proxy_status="nginx"
  fi
}

health_url="http://127.0.0.1:${PORT}${BASE_PATH}/api/health"
poll_health() {
  i=0
  while [ "$i" -lt 30 ]; do
    out="$(curl -fsS --max-time 3 "$health_url" 2>/dev/null || true)"
    case "$out" in
      *'"ok":true'*) printf '%s' "$out"; return 0 ;;
    esac
    i=$((i + 1))
    sleep 1
  done
  return 1
}

if [ "$NO_SYSTEMD" = 1 ]; then
  if [ -f "$PREFIX/relay.pid" ] && kill -0 "$(cat "$PREFIX/relay.pid" 2>/dev/null)" 2>/dev/null; then
    die "a no-systemd instance is already running (pid $(cat "$PREFIX/relay.pid")) — stop it before reinstalling"
  fi
  log "starting without systemd (dev mode; logs -> $PREFIX/relay.log)"
  (
    cd "$PREFIX"
    if [ -f "$PREFIX/relay.env" ]; then . "$PREFIX/relay.env"; fi
    export RELAY_ADMIN_USER RELAY_ADMIN_PASSWORD
    nohup env RELAY_HOST=127.0.0.1 RELAY_PORT="$PORT" RELAY_BASE_PATH="$BASE_PATH" \
      RELAY_DATA_DIR="$PREFIX/data" RELAY_PUBLIC_DIR="$PREFIX/public" \
      "$NODE_BIN" dist/index.js >> "$PREFIX/relay.log" 2>&1 &
    echo $! > "$PREFIX/relay.pid"
  )
  poll_health >/dev/null || die "server did not become healthy within 30s — check $PREFIX/relay.log"
  log "healthy: $(curl -fsS --max-time 3 "$health_url")"
  log_hint_creds="grep 'web console login' $PREFIX/relay.log"
else
  unit_new="$(mktemp "/tmp/${SERVICE_NAME}-unit.XXXXXX")"
  render_unit "$PREFIX/jellybot-relay.service" > "$unit_new"
  if [ -f "$UNIT_PATH" ] && ! cmp -s "$unit_new" "$UNIT_PATH"; then
    cp -a "$UNIT_PATH" "${UNIT_PATH}.bak-$ts"
    log "backed up unit -> ${SERVICE_NAME}.service.bak-$ts"
  fi
  if ! cmp -s "$unit_new" "$UNIT_PATH"; then
    install -m 0644 "$unit_new" "$UNIT_PATH" && rm -f "$unit_new"
    log "wrote $UNIT_PATH"
  else
    rm -f "$unit_new"
    log "systemd unit unchanged"
  fi
  systemctl daemon-reload
  systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
  systemctl restart "$SERVICE_NAME" || die "systemctl restart failed — see: journalctl -u $SERVICE_NAME -n 50"
  poll_health >/dev/null || die "service did not become healthy within 30s — see: journalctl -u $SERVICE_NAME -n 50"
  log "healthy: $(curl -fsS --max-time 3 "$health_url")"
  log_hint_creds="journalctl -u $SERVICE_NAME | grep 'web console login'"
fi

apply_proxy

if [ -n "$DOMAIN" ]; then
  console_url="https://$DOMAIN$BASE_PATH/"
else
  console_url=""
fi
if [ -f "$PREFIX/relay.env" ]; then
  creds_hint="user ${ADMIN_USER:-admin} · password in $PREFIX/relay.env (mode 600)"
else
  creds_hint="user admin · password: $log_hint_creds"
fi

cat <<EOF

JellyBot Relay v$VERSION is running.

  Console (local):        http://127.0.0.1:$PORT$BASE_PATH/
EOF
if [ -n "$console_url" ]; then
  cat <<EOF
  Console (public):       $console_url
  Reverse proxy:          $proxy_status ($DOMAIN)
EOF
fi
cat <<EOF
  Console login:          $creds_hint
  Upgrade:                re-run this installer; data in $PREFIX/data is kept.

Next steps
  1. Server address for the desktop app: ${console_url:-http://127.0.0.1:$PORT$BASE_PATH/}
     Setting → Remote Control → paste it, then join this device.
  2. Open the console → Devices → add a device to get its pairing token.
  3. On that machine run: jellybot-agentd setup
     (or install the app and enter the same address under Setting → Remote Control)

TLS is expected from a reverse proxy in front (the relay binds 127.0.0.1 only).
EOF
if [ "$proxy_status" = "not configured" ] && [ -n "$DOMAIN" ]; then
  cat <<EOF

Caddy block for $DOMAIN (paste into /etc/caddy/Caddyfile, then: systemctl reload caddy):

EOF
  render_caddy "$DOMAIN"
  cat <<EOF

nginx block for $DOMAIN (write to /etc/nginx/conf.d/${SERVICE_NAME}.conf, then: nginx -t && systemctl reload nginx):

EOF
  render_nginx "$DOMAIN"
fi
if [ -z "$DOMAIN" ]; then
  cat <<EOF

Exposing it beyond this host needs a reverse proxy (Caddy example):

  relay.example.com {
      reverse_proxy 127.0.0.1:$PORT
  }

EOF
fi
if [ "${GENERATED_PASSWORD:-0}" = 1 ]; then
  cat <<EOF
Generated console password: $ADMIN_PASSWORD  (user ${ADMIN_USER:-admin}; shown once, also in $PREFIX/relay.env)
EOF
fi
