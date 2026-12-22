#!/usr/bin/env bash
# Puts the Kamilisha Wote site on a fresh Ubuntu 24.04 server, start to finish:
#   curl -fsSL https://raw.githubusercontent.com/brianogango/kamilisha-wote-tvc/main/deploy/setup.sh -o setup.sh
#   sudo bash setup.sh
# It asks for the domain, a contact email, the Gmail app password and the first administrator's details.
# Safe to run again: it keeps the database, .env and uploaded files, and updates the code.
set -euo pipefail

REPO=${REPO:-https://github.com/brianogango/kamilisha-wote-tvc.git}
APP=/srv/kamilisha
DATA=/var/lib/kamilisha
BACKUPS=/var/backups/kamilisha
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a

say()  { printf '\n\033[1m== %s\033[0m\n' "$*"; }
warn() { printf '\033[33m!! %s\033[0m\n' "$*"; }
die()  { printf '\033[31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }
trap 'printf "\033[31mStopped at line %s. Nothing is lost: fix the problem above and run this again.\033[0m\n" "$LINENO" >&2' ERR
# npm and git keep their caches in the data folder, not in the code
as_app() { (cd "$APP" && runuser -u kamilisha -- env HOME="$DATA" "$@"); }

[ "$(id -u)" = 0 ] || die 'run it with sudo: sudo bash setup.sh'
. /etc/os-release
[ "${ID:-}" = ubuntu ] || die "this needs Ubuntu (this server runs ${PRETTY_NAME:-something else})."
[ -t 0 ] || die 'save the file first, then run it: sudo bash setup.sh'

# Never take over a server that already runs something else on the app's port
if ! systemctl is-active --quiet kamilisha && ss -ltnH 'sport = :3000' | grep -q .; then
  die 'another program already uses port 3000 on this server.'
fi
if ss -ltnpH '( sport = :80 or sport = :443 )' | grep -v nginx | grep -q .; then
  die 'another web server (not nginx) already uses port 80 or 443 on this server.'
fi

# ---- Questions first, so the rest can run by itself ----
if [ -f "$APP/.env" ]; then
  say 'Found an existing setup: keeping its settings and data'
  PUBLIC_URL=$(sed -n 's/^PUBLIC_URL=//p' "$APP/.env" | tail -1)
  DOMAIN=${PUBLIC_URL#*://}; DOMAIN=${DOMAIN%%/*}
  read -rp 'Contact email for the HTTPS certificate: ' EMAIL
else
  read -rp 'Domain for the site (for example kamilishawote.ac.ke): ' DOMAIN
  DOMAIN=${DOMAIN,,}; DOMAIN=${DOMAIN#*://}; DOMAIN=${DOMAIN%%/*}; DOMAIN=${DOMAIN// /}
  read -rp 'Contact email for the HTTPS certificate: ' EMAIL
  echo 'Gmail app password for kamilishawote@gmail.com (16 letters, from Google account > Security > App passwords).'
  read -rsp 'It is not shown as you type. Press Enter to skip for now: ' SMTP_PASS; echo
  SMTP_PASS=${SMTP_PASS// /}
  [[ "$SMTP_PASS" =~ ^[A-Za-z0-9]*$ ]] || die 'an app password has only letters.'
fi
[[ "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || die "\"$DOMAIN\" is not a domain name."
[[ "$EMAIL" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] || die "\"$EMAIL\" is not an email address."

say 'Installing nginx, PostgreSQL and the other programs'
apt-get update -q
apt-get install -yq nginx certbot python3-certbot-nginx ufw git postgresql curl ca-certificates cron unattended-upgrades
if [ ! -x /usr/bin/node ]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/nodesource.sh
  bash /tmp/nodesource.sh
  apt-get install -yq nodejs
fi
[ "$(/usr/bin/node -p 'process.versions.node.split(".")[0]')" -ge 20 ] || die "Node.js $(/usr/bin/node -v) is too old. It needs 20 or newer."

say 'Making the app user and its folders'
id kamilisha >/dev/null 2>&1 || adduser --system --group --home "$APP" kamilisha
install -d -o kamilisha -g kamilisha "$APP"
install -d -o kamilisha -g kamilisha -m 700 "$DATA" "$DATA/documents" "$DATA/media" "$BACKUPS"

say 'Getting the code'
if [ -d "$APP/.git" ]; then
  if [ -f "$APP/.env" ] && [ -d "$APP/node_modules" ]; then as_app npm run backup; fi
  as_app git pull -q --ff-only
else
  as_app git clone -q "$REPO" .
fi
as_app npm ci --omit=dev --no-fund --no-audit

if [ ! -f "$APP/.env" ]; then
  say 'Making the database and the settings file'
  systemctl enable --now postgresql
  DB_PASS=$(openssl rand -hex 24)
  cd /
  if [ -z "$(runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_roles WHERE rolname = 'kamilisha'")" ]; then
    echo "CREATE ROLE kamilisha LOGIN;" | runuser -u postgres -- psql -q -v ON_ERROR_STOP=1
  fi
  echo "ALTER ROLE kamilisha PASSWORD '$DB_PASS';" | runuser -u postgres -- psql -q -v ON_ERROR_STOP=1
  if [ -z "$(runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_database WHERE datname = 'kamilisha'")" ]; then
    runuser -u postgres -- createdb -O kamilisha kamilisha
  fi
  ENV_TMP=$(mktemp)
  grep -vE '^(PUBLIC_URL|APP_SECRET|DATABASE_URL|SMTP_PASS)=' "$APP/.env.example" > "$ENV_TMP"
  {
    echo
    echo '# Filled in by deploy/setup.sh'
    echo "PUBLIC_URL=https://$DOMAIN"
    echo "APP_SECRET=$(openssl rand -hex 48)"
    echo "DATABASE_URL=postgres://kamilisha:$DB_PASS@127.0.0.1:5432/kamilisha"
    echo "SMTP_PASS=$SMTP_PASS"
  } >> "$ENV_TMP"
  install -o kamilisha -g kamilisha -m 600 "$ENV_TMP" "$APP/.env"
  rm -f "$ENV_TMP"
fi

say 'Making the tables'
as_app npm run migrate
as_app npm run migrate:status

if [ "$(cd / && runuser -u postgres -- psql -tAc 'SELECT count(*) FROM users' kamilisha)" = 0 ]; then
  say 'First administrator: this is who signs in at /admin'
  until as_app npm run --silent create-admin; do warn 'Try again.'; done
fi

say 'Starting the site'
cp "$APP/deploy/kamilisha.service" /etc/systemd/system/kamilisha.service
systemctl daemon-reload
systemctl enable -q kamilisha
systemctl restart kamilisha
for _ in $(seq 20); do curl -fs http://127.0.0.1:3000/healthz >/dev/null && break; sleep 1; done
curl -fs http://127.0.0.1:3000/healthz >/dev/null || die 'the site did not start. See: sudo journalctl -u kamilisha -n 50'

say 'Setting up nginx'
NAMES=$DOMAIN
getent hosts "www.$DOMAIN" >/dev/null && NAMES="$DOMAIN www.$DOMAIN"
sed "s/^    server_name .*/    server_name $NAMES;/" "$APP/deploy/nginx.conf" > /etc/nginx/sites-available/kamilisha
[ -e /proc/net/if_inet6 ] || sed -i '/listen \[::\]/d' /etc/nginx/sites-available/kamilisha # server without IPv6
ln -sf /etc/nginx/sites-available/kamilisha /etc/nginx/sites-enabled/kamilisha
nginx -t
systemctl enable -q nginx
systemctl reload-or-restart nginx

say 'Firewall'
if ufw status | grep -q 'Status: active'; then
  ufw allow 'Nginx Full'
elif [ -n "$(ss -ltnH | awk '{print $4}' | grep -vE '^(127\.|\[::1\])' | sed 's/.*://' | grep -vxE "80|443|$(sshd -T 2>/dev/null | awk '$1=="port"{print $2}' | paste -sd'|')" || true)" ]; then
  warn 'Other programs on this server accept connections, so the firewall was left alone. Check it by hand (DEPLOY.md step 1).'
else
  for p in $(sshd -T 2>/dev/null | awk '$1=="port"{print $2}'); do ufw allow "$p/tcp"; done
  ufw allow OpenSSH; ufw allow 'Nginx Full'; ufw --force enable
fi

say 'Nightly backups at 2 AM (database, documents and photos)'
cat > /etc/cron.d/kamilisha <<CRON
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
0 2 * * * kamilisha cd $APP && node server/scripts/backup.js >> $BACKUPS/backup.log 2>&1
15 2 * * * kamilisha umask 077 && tar czf $BACKUPS/files-\$(date +\%F).tgz -C $DATA documents media >> $BACKUPS/backup.log 2>&1 && find $BACKUPS -name 'files-*.tgz' -mtime +14 -delete
CRON
as_app npm run backup

say 'HTTPS certificate'
CERT=()
for n in $NAMES; do CERT+=(-d "$n"); done
if getent hosts "$DOMAIN" >/dev/null && certbot --nginx -n --agree-tos -m "$EMAIL" --redirect --keep-until-expiring --expand "${CERT[@]}"; then
  say "Done. The site is live at https://$DOMAIN and the admin at https://$DOMAIN/admin"
else
  warn "HTTPS is not on yet, and staff cannot sign in without it."
  warn "Point the DNS A record of $DOMAIN (and www.$DOMAIN) at this server: $(hostname -I | awk '{print $1}')"
  warn 'Wait for it to take effect, then run this again: sudo bash setup.sh'
fi
