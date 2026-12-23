# Putting the site and admin on a VPS

On hosting.com shared hosting, follow [HOSTING-COM.md](HOSTING-COM.md) instead. On other shared hosting with cPanel, follow [SHARED-HOSTING.md](SHARED-HOSTING.md).

The website, the staff admin (`/admin`) and the student portal (`/portal`) run as one Node.js app.
Any small Ubuntu VPS works (1 GB RAM is enough). These steps take about 30 minutes.

## The quick way: one command

Before you start:

1. A **new, empty Ubuntu 24.04 VPS**.
2. The domain's DNS **A records** (the bare name and `www`) pointing at the VPS address.
3. A Gmail **app password** for kamilishawote@gmail.com (Google account > Security > App passwords). It can be added later.

Sign in to the server (your provider's web console works, even from a phone) and run:

```bash
curl -fsSL https://raw.githubusercontent.com/brianogango/kamilisha-wote-tvc/main/deploy/setup.sh -o setup.sh
sudo bash setup.sh
```

It asks for the domain, a contact email, the app password and the first administrator's details, then does steps 1 to 7 below by itself.
If the domain was not pointing at the server yet, run it again once it is: it keeps everything and adds HTTPS.
Running it again later also updates the site, after taking a backup.

The steps below do the same by hand.

## 1. Prepare the server (Ubuntu 24.04)

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y nginx certbot python3-certbot-nginx ufw git mariadb-server
# Node.js 24 LTS
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs
# Firewall: only SSH and the web
sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable
# A user that runs the app and nothing else
sudo adduser --system --group --home /srv/kamilisha kamilisha
sudo mkdir -p /var/lib/kamilisha /var/backups/kamilisha
sudo chown kamilisha:kamilisha /var/lib/kamilisha /var/backups/kamilisha
sudo chmod 700 /var/lib/kamilisha /var/backups/kamilisha
```

## 2. Make the database

MariaDB (installed above, works the same as MySQL) only listens on the server itself, so it cannot be reached from the internet.
Make a database, and a database user with its own long password:

```bash
# make a strong password and keep it for the next step
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
sudo mariadb -e "CREATE DATABASE kamilisha CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
sudo mariadb -e "CREATE USER 'kamilisha'@'localhost' IDENTIFIED BY 'PASTE-THE-PASSWORD-HERE'; GRANT ALL ON kamilisha.* TO 'kamilisha'@'localhost'"
```

The tables are made by the migrations in step 4.

## 3. Get the code and set the secrets

```bash
sudo -u kamilisha git clone https://github.com/brianogango/kamilisha-wote-tvc.git /srv/kamilisha
cd /srv/kamilisha
sudo -u kamilisha npm ci --omit=dev
sudo -u kamilisha cp .env.example .env
sudo chmod 600 .env
sudo -u kamilisha nano .env   # fill in DB_NAME, DB_USER, DB_PASSWORD, APP_SECRET, PUBLIC_URL, SMTP_PASS and the rest
```

`DB_NAME` and `DB_USER` are both `kamilisha`, and `DB_PASSWORD` is the password from step 2.

All passwords and keys (database, email, M-Pesa) live only in `.env`. They are never stored in the database,
never shown in the admin and never sent to the browser.

## 4. Make the tables and the first administrator

```bash
cd /srv/kamilisha
sudo -u kamilisha npm run migrate          # makes the tables and adds the courses, fees and templates
sudo -u kamilisha npm run migrate:status   # every line should say "applied"
sudo -u kamilisha npm run create-admin
```

It asks for an email, a name and a password (the password is never typed on the command line).
Add other staff later in the admin under **Staff and security**.

## 5. Start it and keep it running

```bash
sudo cp deploy/kamilisha.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kamilisha
sudo systemctl status kamilisha          # should say "active (running)"
curl http://127.0.0.1:3000/healthz       # says ok when the app and the database are both up
```

The service file reads `.env` through the app itself. Logs: `sudo journalctl -u kamilisha -f`.

## 6. nginx and HTTPS

```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/kamilisha
sudo nano /etc/nginx/sites-available/kamilisha   # put in the real domain
sudo ln -s /etc/nginx/sites-available/kamilisha /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d example.ac.ke -d www.example.ac.ke
```

Point the domain's DNS A record at the VPS address before running certbot.

## 7. Nightly backups

```bash
sudo crontab -u kamilisha -e
# add this line: back up at 2 AM every night, keep the last 30
0 2 * * * cd /srv/kamilisha && /usr/bin/node server/scripts/backup.js >> /var/backups/kamilisha/backup.log 2>&1
```

Each run saves the whole database (`kamilisha-YYYY-MM-DD-HH-MM.sql.gz`) and the uploaded documents and photos
(`files-YYYY-MM-DD-HH-MM.tgz`), while the site keeps running. Both hold personal data, so keep them private.

Copy a backup off the server now and then (for example with `scp` to your laptop or to cloud storage).

To restore one:

```bash
sudo systemctl stop kamilisha
gunzip < /var/backups/kamilisha/kamilisha-2027-01-15-02-00.sql.gz | sudo mariadb kamilisha
sudo tar xzf /var/backups/kamilisha/files-2027-01-15-02-00.tgz -C /var/lib/kamilisha
sudo systemctl start kamilisha
```

## 8. Updating

```bash
cd /srv/kamilisha
sudo -u kamilisha npm run backup           # a fresh backup before every update
sudo -u kamilisha git pull
sudo -u kamilisha npm ci --omit=dev
sudo -u kamilisha npm run migrate          # applies any new database changes
sudo systemctl restart kamilisha
```

The app also applies new migrations when it starts (set `MIGRATE_ON_START=0` in `.env` to do it only by hand).
**Settings → System** in the admin shows whether the database is connected and up to date.

## Database migrations

Every change to the tables is a numbered pair of files in `server/migrations`:
`0003_something.up.sql` makes the change and `0003_something.down.sql` undoes it.
Each runs once. MySQL saves table changes straight away and cannot undo half a migration, so take a backup first
and write changes that can safely run again (for example `CREATE TABLE IF NOT EXISTS`).

| Command | What it does |
| --- | --- |
| `npm run migrate` | Applies every migration that has not run yet |
| `npm run migrate:status` | Lists the migrations and when each ran |
| `npm run migrate:down` | Undoes the last migration (asks first; take a backup before) |
| `npm run migrate:down -- 2` | Undoes the last two |
| `npm run migrate:new -- add_course_code` | Makes an empty pair of files for a new change |

Never edit a migration that has already run on the server; add a new one instead.

## Security checklist

- [ ] `.env` has a long random `APP_SECRET` and is only readable by the `kamilisha` user (`chmod 600`).
- [ ] HTTPS works and http redirects to https.
- [ ] Every administrator has two-step sign-in on (Settings → Security can require it for all staff).
- [ ] SSH uses keys, not passwords (`PasswordAuthentication no` in `/etc/ssh/sshd_config`).
- [ ] `sudo apt install unattended-upgrades` so security updates install themselves.
- [ ] Backups run nightly and one copy is kept off the server.
- [ ] The database password is long and random, and MariaDB only listens on 127.0.0.1 (the Ubuntu default).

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
- Every value in a database query is escaped by the database driver, so form input cannot become part of the SQL.
- The database itself refuses bad data: unknown statuses or roles, negative amounts, the same M-Pesa code twice,
  two staff or students with one email, and payments marked verified without a time.
- Enrolments, deletions and fee changes run in transactions, so a half-finished change is never saved.
