# Putting the site and admin on a VPS

The website, the staff admin (`/admin`) and the student portal (`/portal`) run as one Node.js app.
Any small Ubuntu VPS works (1 GB RAM is enough). These steps take about 30 minutes.

## 1. Prepare the server (Ubuntu 24.04)

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y nginx certbot python3-certbot-nginx ufw git
# Node.js 22 LTS
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
# Firewall: only SSH and the web
sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable
# A user that runs the app and nothing else
sudo adduser --system --group --home /srv/kamilisha kamilisha
sudo mkdir -p /var/lib/kamilisha /var/backups/kamilisha
sudo chown kamilisha:kamilisha /var/lib/kamilisha /var/backups/kamilisha
sudo chmod 700 /var/lib/kamilisha /var/backups/kamilisha
```

## 2. Get the code and set the secrets

```bash
sudo -u kamilisha git clone https://github.com/brianogango/kamilisha-wote-tvc.git /srv/kamilisha
cd /srv/kamilisha
sudo -u kamilisha npm ci --omit=dev
sudo -u kamilisha cp .env.example .env
sudo chmod 600 .env
sudo -u kamilisha nano .env   # fill in APP_SECRET, PUBLIC_URL, SMTP_PASS and the rest
```

All passwords and keys (email, M-Pesa) live only in `.env`. They are never stored in the database,
never shown in the admin and never sent to the browser.

## 3. Make the first administrator

```bash
cd /srv/kamilisha
sudo -u kamilisha npm run create-admin
```

It asks for an email, a name and a password (the password is never typed on the command line).
Add other staff later in the admin under **Staff and security**.

## 4. Start it and keep it running

```bash
sudo cp deploy/kamilisha.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kamilisha
sudo systemctl status kamilisha          # should say "active (running)"
curl http://127.0.0.1:3000/healthz       # should say ok
```

The service file reads `.env` through the app itself. Logs: `sudo journalctl -u kamilisha -f`.

## 5. nginx and HTTPS

```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/kamilisha
sudo nano /etc/nginx/sites-available/kamilisha   # put in the real domain
sudo ln -s /etc/nginx/sites-available/kamilisha /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d example.ac.ke -d www.example.ac.ke
```

Point the domain's DNS A record at the VPS address before running certbot.

## 6. Nightly backups

```bash
sudo crontab -u kamilisha -e
# add this line: back up at 2 AM every night, keep the last 30
0 2 * * * cd /srv/kamilisha && /usr/bin/node server/scripts/backup.js >> /var/backups/kamilisha/backup.log 2>&1
```

Copy a backup off the server now and then (for example with `scp` to your laptop or to cloud storage).
To restore: stop the service, copy a backup file over `/var/lib/kamilisha/kamilisha.sqlite`, start the service.

## 7. Updating

```bash
cd /srv/kamilisha
sudo -u kamilisha git pull
sudo -u kamilisha npm ci --omit=dev
sudo systemctl restart kamilisha
```

Database changes are applied automatically when the app starts.

## Security checklist

- [ ] `.env` has a long random `APP_SECRET` and is only readable by the `kamilisha` user (`chmod 600`).
- [ ] HTTPS works and http redirects to https.
- [ ] Every administrator has two-step sign-in on (Settings → Security can require it for all staff).
- [ ] SSH uses keys, not passwords (`PasswordAuthentication no` in `/etc/ssh/sshd_config`).
- [ ] `sudo apt install unattended-upgrades` so security updates install themselves.
- [ ] Backups run nightly and one copy is kept off the server.

## What protects the admin

- Passwords are hashed with scrypt; staff and students need at least 10 characters.
- Two-step sign-in codes (Google Authenticator, Microsoft Authenticator or Authy); secrets are encrypted with `APP_SECRET`.
- Sign-in is locked for 15 minutes after repeated wrong passwords or codes, per address and per account.
- Rate limits on every request, tighter on sign-in, the admin, the portal and the website forms (and again in nginx).
- Sessions live on the server; the cookie is a random token marked HttpOnly, Secure and SameSite. Staff and student sessions are separate.
- Every admin form carries a token, so another site cannot submit forms as a signed-in staff member.
- Strict browser security headers on the admin and portal (no outside scripts, no framing).
- Roles: administrator, admissions and bursar each see only their part.
- A security log records sign-ins, failed sign-ins, exports, deletions and changes to fees, settings and staff.
- Only the website pages and the `assets` folder are served; the code, `.env` and the database never are.
