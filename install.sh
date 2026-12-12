#!/bin/sh
# Install openartifactd on a server with Docker. No clone needed:
#
#   curl -fsSL https://github.com/paulcedrick/openartifactd/releases/latest/download/install.sh | sh
#
# It makes a folder (./openartifactd), downloads the release's compose.yml and Caddyfile into it, asks for the app's
# address, where pages go, how to get HTTPS and how people sign in (email and password needs no setup), writes a
# short .env with a new SESSION_SECRET and database password, and starts the app. Run it again in the same place to
# start the app again; it keeps the .env.
#
# Without a terminal (automation), give the answers as environment variables instead of typing them:
#   APP_DOMAIN=artifacts.example.com PAGES_HOST=pages.example.com \
#   GITHUB_CLIENT_ID=… GITHUB_CLIENT_SECRET=… GITHUB_USERS=alice,bob   (or OIDC_ISSUER, OIDC_CLIENT_ID, …)
# With neither, people sign in with an email and password: the first account is made in the browser.
# Pages: PAGES_HOST=<one host> serves every page from that host (no wildcard). PAGES_DOMAIN=<domain> instead gives
# each page its own subdomain there (wildcard DNS and certificate needed).
#   OA_PROXY    caddy: the bundled Caddy gets certificates (default with PAGES_HOST); own: your reverse proxy
# Other settings:
#   OA_DIR      where to install (default: ./openartifactd)
#   OA_RELEASE  which release's compose.yml to download, e.g. 0.6.0 (default: the latest release)
#   OA_START=no write the files but don't start anything
#   OA_FILES_URL  download compose.yml from here instead of the GitHub release (a mirror, or for testing)
#   OA_PULL=no  use images already on this machine instead of pulling them (closed networks, tests)
# Every setting the app reads: docs/configuration.md
set -eu

REPO=paulcedrick/openartifactd
DIR=${OA_DIR:-openartifactd}
RELEASE=${OA_RELEASE:-latest}

say() { printf '%s\n' "$*"; }
bold() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf 'openartifactd install: %s\n' "$*" >&2; exit 1; }

# Questions read from the terminal, so they still work when this script arrives through a pipe (curl … | sh).
TTY=
if [ -r /dev/tty ] && (: </dev/tty) 2>/dev/null; then TTY=/dev/tty; fi

# ask VAR "Question" [default] [optional]: keeps VAR if it's already set in the environment.
ask() {
  eval "cur=\${$1:-}"
  if [ -n "$cur" ]; then return; fi
  if [ -z "$TTY" ]; then
    [ -n "${4:-}" ] && { eval "$1=\${3:-}"; return; }
    die "$1 is not set, and there's no terminal to ask in. Set it and run again."
  fi
  while :; do
    if [ -n "${3:-}" ]; then printf '%s [%s]: ' "$2" "$3" >"$TTY"; else printf '%s: ' "$2" >"$TTY"; fi
    if [ -n "${HIDE:-}" ]; then stty -echo <"$TTY" 2>/dev/null || true; fi
    IFS= read -r ans <"$TTY" || die "no answer for $1"
    if [ -n "${HIDE:-}" ]; then stty echo <"$TTY" 2>/dev/null || true; printf '\n' >"$TTY"; fi
    ans=$(printf '%s' "$ans" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
    [ -n "$ans" ] || ans=${3:-}
    if [ -n "$ans" ] || [ -n "${4:-}" ]; then eval "$1=\$ans"; return; fi
  done
}

# A random string of letters and digits, safe inside a URL (the database password goes into DATABASE_URL).
secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 96 | tr -dc 'A-Za-z0-9' | cut -c1-"$1"
  else
    LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | dd bs=1 count="$1" 2>/dev/null
  fi
}

# Last two labels of a host, as the app compares them (it refuses pages on the app's own domain).
site() { printf '%s' "${1%%:*}" | awk -F. '{ if (NF >= 2) print $(NF-1) "." $NF; else print $0 }'; }

# Strips a scheme, path and trailing dot that people paste along with a domain.
bare() { printf '%s' "$1" | sed -e 's#^[a-zA-Z]*://##' -e 's#/.*$##' -e 's#\.$##' | tr 'A-Z' 'a-z'; }

download() {
  if [ -n "${OA_FILES_URL:-}" ]; then url="$OA_FILES_URL/$1"
  elif [ "$RELEASE" = latest ]; then url="https://github.com/$REPO/releases/latest/download/$1"
  else url="https://github.com/$REPO/releases/download/v${RELEASE#v}/$1"; fi
  curl -fsSL "$url" -o "$2" || die "couldn't download $url"
}

# ---- What this machine needs ----

command -v curl >/dev/null 2>&1 || die "curl is needed"
command -v docker >/dev/null 2>&1 || die "Docker is needed: https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is needed (the 'docker compose' command): https://docs.docker.com/compose/install/"
if [ "${OA_START:-yes}" != no ]; then
  docker info >/dev/null 2>&1 || die "can't reach Docker. Is it running, and may this user use it? (try: sudo sh, or add yourself to the docker group)"
fi

mkdir -p "$DIR"
cd "$DIR"
bold "Installing openartifactd in $(pwd)"

download compose.yml compose.yml
say "Downloaded compose.yml ($RELEASE release)."
# The Caddyfile is yours to change (an email for Let's Encrypt, more sites), so a later run keeps it.
if [ ! -f Caddyfile ]; then
  ( download Caddyfile Caddyfile ) 2>/dev/null || say "This release has no Caddyfile, so no bundled HTTPS: use your own proxy."
fi

# ---- .env: only on the first run ----

if [ -f .env ]; then
  say "Keeping the .env that's already here. Edit it to change settings."
else
  say ""
  ask APP_DOMAIN "App address (e.g. artifacts.example.com)"
  APP_DOMAIN=$(bare "$APP_DOMAIN")

  # Where pages go. PAGES_DOMAIN (wildcard) or PAGES_HOST (one host) in the environment skips the question.
  if [ -n "${PAGES_DOMAIN:-}" ]; then PAGES=2
  elif [ -n "${PAGES_HOST:-}" ]; then PAGES=1
  elif [ -z "$TTY" ]; then die "set PAGES_HOST (one host for all pages, e.g. pages.example.com) or PAGES_DOMAIN (a subdomain per page)"
  else
    say ""
    say "Uploaded pages run their own JavaScript, so they're served from a host of their own. Where?"
    say "  1) One host for all pages, e.g. pages.example.com (simplest). Two ordinary DNS records, no"
    say "     wildcard, and it may share the app's domain. Pages run sealed off from the app and from each"
    say "     other, so browser storage (localStorage) only lasts while a page is open."
    say "  2) A subdomain for every page on a separate domain, e.g. <id>.example-content.net. Each page"
    say "     keeps its own storage, but you need a second domain, wildcard DNS and a wildcard certificate."
    ask PAGES "Pick 1 or 2" 1
  fi
  case "$PAGES" in
    1)
      # Next to the app: artifacts.example.com suggests pages.example.com.
      parent=${APP_DOMAIN#*.}
      case "$parent" in *.*) suggest=pages.$parent ;; *) suggest=pages.$APP_DOMAIN ;; esac
      ask PAGES_HOST "Host for pages (e.g. pages.example.com)" "$suggest"
      PAGES_HOST=$(bare "$PAGES_HOST")
      [ "$PAGES_HOST" != "$APP_DOMAIN" ] || die "pages need a host of their own, not the app's ($APP_DOMAIN)"
      CONTENT_HOST=$PAGES_HOST ;;
    2)
      ask PAGES_DOMAIN "Domain for pages, not the app's domain (e.g. example-content.net)"
      PAGES_DOMAIN=$(bare "$PAGES_DOMAIN")
      PAGES_DOMAIN=${PAGES_DOMAIN#\*.}
      if [ "$(site "$APP_DOMAIN")" = "$(site "$PAGES_DOMAIN")" ]; then
        die "a subdomain per page needs a different domain from the app ($PAGES_DOMAIN and $APP_DOMAIN are both under $(site "$APP_DOMAIN")). Or pick one host for pages, which may share it"
      fi
      CONTENT_HOST={id}.$PAGES_DOMAIN ;;
    *) die "pick 1 (one host for pages) or 2 (a subdomain per page)" ;;
  esac

  # HTTPS. The bundled Caddy can only do one host for pages: a wildcard certificate needs a DNS challenge.
  if [ "$PAGES" = 1 ]; then
    if [ -z "${OA_PROXY:-}" ] && [ -n "$TTY" ]; then
      say ""
      say "HTTPS:"
      say "  1) Bundled: Caddy runs next to the app and gets certificates by itself. Ports 80 and 443 on"
      say "     this server must be free and reachable from the internet."
      say "  2) My own: you already run a reverse proxy (nginx, Traefik, Coolify, a Cloudflare Tunnel…)."
      ask PROXY_PICK "Pick 1 or 2" 1
      case "$PROXY_PICK" in 1) OA_PROXY=caddy ;; 2) OA_PROXY=own ;; *) die "pick 1 (bundled) or 2 (your own)" ;; esac
    fi
    OA_PROXY=${OA_PROXY:-caddy}
  else
    [ "${OA_PROXY:-own}" = own ] || die "the bundled Caddy needs one host for pages (PAGES_HOST): a subdomain per page needs a wildcard certificate"
    OA_PROXY=own
  fi
  case "$OA_PROXY" in caddy|own) ;; *) die "OA_PROXY must be caddy or own, not $OA_PROXY" ;; esac
  if [ "$OA_PROXY" = caddy ]; then PROFILE_ENV="
# The bundled Caddy (HTTPS with automatic certificates). Remove this line to use your own reverse proxy.
COMPOSE_PROFILES=proxy"
  else PROFILE_ENV=""; fi

  # APP_URL in the environment wins, e.g. for a server only reachable over http on a private network.
  APP_URL=${APP_URL:-https://$APP_DOMAIN}

  if [ -z "${GITHUB_CLIENT_ID:-}" ] && [ -z "${OIDC_ISSUER:-}" ]; then
    say ""
    say "How do people sign in?"
    say "  1) Email and password: nothing to set up. You create the admin account in the browser"
    say "     and invite people. GitHub or single sign-on can be added later."
    say "  2) GitHub: needs an OAuth app with the callback URL $APP_URL/auth/github/callback"
    say "     (create one at https://github.com/settings/applications/new, or in your org's settings)"
    say "  3) Single sign-on (OIDC: Google, Microsoft Entra, Okta, Keycloak…): needs a web app with"
    say "     the redirect URI $APP_URL/auth/oidc/callback"
    # Without a terminal and without provider settings, email and password it is.
    ask SIGN_IN "Pick 1, 2 or 3" 1 optional
  else
    if [ -n "${GITHUB_CLIENT_ID:-}" ]; then SIGN_IN=2; else SIGN_IN=3; fi
  fi

  case "${SIGN_IN:-1}" in
    1|email|password)
      SIGN_IN_ENV="# Email and password accounts: the first one is made in the browser with the setup code from the log.
# Add GitHub (GITHUB_CLIENT_ID, …) or single sign-on (OIDC_ISSUER, …) any time: docs/configuration.md" ;;
    2|github|GitHub)
      ask GITHUB_CLIENT_ID "GitHub OAuth app client ID"
      HIDE=1; ask GITHUB_CLIENT_SECRET "GitHub OAuth app client secret (not shown)"; HIDE=
      if [ -z "${GITHUB_ORG:-}" ] && [ -z "${GITHUB_USERS:-}" ]; then
        ask GITHUB_ORG "Who may sign in: members of which GitHub org? (Enter to list logins instead)" "" optional
        [ -n "$GITHUB_ORG" ] || ask GITHUB_USERS "GitHub logins who may sign in, comma-separated"
      fi
      SIGN_IN_ENV="GITHUB_CLIENT_ID=$GITHUB_CLIENT_ID
GITHUB_CLIENT_SECRET=$GITHUB_CLIENT_SECRET
GITHUB_ORG=${GITHUB_ORG:-}
GITHUB_USERS=${GITHUB_USERS:-}" ;;
    3|oidc|OIDC)
      ask OIDC_ISSUER "Issuer URL (e.g. https://accounts.google.com)"
      ask OIDC_CLIENT_ID "Client ID"
      HIDE=1; ask OIDC_CLIENT_SECRET "Client secret (not shown)"; HIDE=
      ask OIDC_NAME "Name on the sign-in button" "single sign-on"
      if [ -z "${OIDC_ALLOWED_DOMAINS:-}" ] && [ -z "${OIDC_ALLOWED_EMAILS:-}" ] && [ "${OIDC_ALLOW_ANY_USER:-}" != true ]; then
        ask OIDC_ALLOWED_DOMAINS "Email domains that may sign in, comma-separated (e.g. example.com)"
      fi
      SIGN_IN_ENV="OIDC_ISSUER=$OIDC_ISSUER
OIDC_CLIENT_ID=$OIDC_CLIENT_ID
OIDC_CLIENT_SECRET=$OIDC_CLIENT_SECRET
OIDC_NAME=$OIDC_NAME
OIDC_ALLOWED_DOMAINS=${OIDC_ALLOWED_DOMAINS:-}
OIDC_ALLOWED_EMAILS=${OIDC_ALLOWED_EMAILS:-}
OIDC_ALLOW_ANY_USER=${OIDC_ALLOW_ANY_USER:-}" ;;
    *) die "pick 1 (email and password), 2 (GitHub) or 3 (single sign-on)" ;;
  esac

  umask 077
  cat >.env <<EOF
# openartifactd settings, written by install.sh. Every other setting, with its default:
# https://github.com/$REPO/blob/main/docs/configuration.md
# After a change: docker compose up -d

# The app, and where uploaded pages are served: one host for all of them, or {id}.<domain> for one each.
APP_URL=$APP_URL
CONTENT_HOST=$CONTENT_HOST
$PROFILE_ENV

# Generated for this server. Keep them secret.
SESSION_SECRET=$(secret 64)
POSTGRES_PASSWORD=$(secret 32)

# Sign-in
$SIGN_IN_ENV

# Which releases to run: stable (every release), a minor line like 0.6 (patches only), or an exact version.
OA_VERSION=stable
EOF
  umask 022
  say "Wrote .env with a new SESSION_SECRET and database password."
fi

if [ "${OA_START:-yes}" = no ]; then
  say "Not starting (OA_START=no). Start it with: cd $DIR && docker compose up -d"
  exit 0
fi

# ---- Start ----

# The bundled Caddy needs ports 80 and 443. Say so plainly before compose fails on it (unless it's ours, from before).
if grep -q '^COMPOSE_PROFILES=.*proxy' .env && [ -z "$(docker compose ps -q proxy 2>/dev/null)" ]; then
  for port in 80 443; do
    code=0; curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$port/" || code=$?
    if [ "$code" != 7 ]; then
      die "port $port is already in use on this server, and the bundled Caddy needs it. Stop what's using it, or use your own proxy: remove the COMPOSE_PROFILES line from $(pwd)/.env and run this again"
    fi
  done
fi

say ""
say "Starting (the first start downloads the images)…"
if [ "${OA_PULL:-yes}" != no ]; then
  docker compose pull --quiet || die "couldn't download the images (the error is above). Run this again to retry; your .env is kept."
fi
docker compose up -d --no-build --pull never

say "Waiting for the app to answer…"
i=0
until curl -fsS http://127.0.0.1:8787/healthz >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -ge 90 ]; then
    say ""
    say "The app hasn't answered after 90 seconds. Its last log lines:"
    docker compose logs --tail 20 app || true
    die "fix the setting the log names in $(pwd)/.env, then run: docker compose up -d"
  fi
  sleep 1
done

app_url=$(sed -n 's/^APP_URL=//p' .env)
app_host=$(bare "$app_url")
content=$(sed -n 's/^CONTENT_HOST=//p' .env)
version=$(curl -fsS http://127.0.0.1:8787/healthz | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')
say ""
bold "openartifactd $version is running on 127.0.0.1:8787."
say ""
say "What's left, once per server:"
case "$content" in
  *"{id}"*)
    say "  1. DNS: point $app_host and *.${content#\{id\}.} at this server."
    say "  2. HTTPS: put a reverse proxy in front that sends both to 127.0.0.1:8787 and keeps the"
    say "     Host header. The pages domain needs a wildcard certificate. Caddy, Cloudflare and"
    say "     Traefik setups: https://github.com/$REPO/blob/main/docs/self-hosting.md#2-dns-and-tls" ;;
  *)
    say "  1. DNS: point $app_host and $content at this server (two ordinary A records, no wildcard)."
    if grep -q '^COMPOSE_PROFILES=.*proxy' .env; then
      say "  2. HTTPS: nothing to do. Caddy gets both certificates once DNS points here and ports 80"
      say "     and 443 reach this server. If $app_url doesn't open, see: docker compose logs proxy"
    else
      say "  2. HTTPS: in your reverse proxy, send $app_host and $content to 127.0.0.1:8787 and keep"
      say "     the Host header. Two ordinary certificates, no wildcard. Guides for Coolify, Dokploy,"
      say "     Portainer and others: https://github.com/$REPO/blob/main/docs/self-hosting.md"
    fi ;;
esac
# While nobody has an account, the app prints a one-time setup link to its log.
setup_link=$(docker compose logs app 2>/dev/null | sed -n 's#.*Open \(http[^ ]*/setup?code=[A-Z0-9-]*\).*#\1#p' | tail -n 1)
if [ -n "$setup_link" ]; then
  say "  3. Open this link to create the admin account (it holds a one-time setup code):"
  say "       $setup_link"
else
  say "  3. Open $app_url and sign in. The first person to sign in is the admin."
fi
say "  4. Connect an agent. Claude Code signs in through the browser, with no key to paste:"
say "       claude mcp add --transport http artifacts $app_url/mcp --scope user"
say "     then /mcp in Claude Code, pick artifacts, Authenticate. Other agents: $app_url/settings/keys"
say ""
say "Settings are in $(pwd)/.env. Updates install from the app (Updates, in the account menu)."
