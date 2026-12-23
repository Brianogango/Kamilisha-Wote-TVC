# Putting the site on hosting.com shared hosting

These steps are for hosting.com's Hosting Panel (the menu has Websites, GitHub connection, Emails, Logs). For cPanel, follow [SHARED-HOSTING.md](SHARED-HOSTING.md).

**Check first.** Open **Websites**, click a website, open its menu and choose **Worker processes** (this replaced the panel's Node.js section in October 2026). The site can only run here if a **Node.js** worker can be added and its **Version** list has **22** or **24**.
The database must be MariaDB 10.6+ or MySQL 8.0.16+; the Databases page or support can tell you.
If it is not offered, ask support whether they can switch it on for your plan. Without it, the admin and student portal need a VPS ([DEPLOY.md](DEPLOY.md)).

## 1. Add Kamilisha as its own website

Click **Add website** and enter the Kamilisha domain. Do not use a website that is already in the panel: everything below happens inside the new one, so the others are not touched.

Point the domain's DNS at the address the panel shows for the new website. The site must use the website's **main** domain; Node.js apps do not answer on extra domains (aliases).

## 2. Make the database

Open the Kamilisha website, then **Databases** in its menu:

1. **Add database**: for example `kamilisha`.
2. **Add user**: for example `kwapp`, with a long password, and tick the database under **Database access**.

Write down the full database name and user name exactly as the panel shows them, because it may add something in front.

## 3. Open SSH

Open **SSH and cron** in the website's menu. Switch on SSH password sign-in (or add a key), and note the user name and address.
On a phone, an app such as Termius can connect. Then run:

```bash
cd ~
/usr/bin/install_nvm_and_node.sh          # only if "nvm" is not found
. ~/.nvm/nvm.sh
nvm install 22 && nvm use 22
git clone https://github.com/brianogango/kamilisha-wote-tvc.git kamilisha
mkdir -p -m 700 kamilisha-data kamilisha-backups
```

Keep the `kamilisha` folder outside `public_html`. It will hold passwords.
If `git` is missing, download the code from GitHub as a zip and upload it in the **Files** tab. Leave out any `node_modules` folder.

## 4. Fill in the settings file

```bash
cd ~/kamilisha
cp .env.example .env
chmod 600 .env
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"   # copy this for APP_SECRET
nano .env
```

```
PORT=3000
HOST=0.0.0.0
FORCE_HTTPS=1
PUBLIC_URL=https://www.example.ac.ke
APP_SECRET=the long text from the command above
DB_HOST=localhost
DB_NAME=the database name from step 2
DB_USER=the user name from step 2
DB_PASSWORD='the database password'
DATA_DIR=../kamilisha-data
BACKUP_DIR=../kamilisha-backups
SMTP_PASS=the Gmail app password
```

`PUBLIC_URL` must be the website's main domain, written the way it opens in the browser. Never send this file to anyone.

## 5. Install, make the tables and the first administrator

```bash
npm ci --omit=dev
npm run migrate          # makes the tables, courses, fees and templates
npm run create-admin     # asks for your email, name and a password
npm run backup           # checks that backups work here
```

## 6. Start the site

In the panel, open the **Kamilisha** website, then **Worker processes**. Press **+** and choose the **Node.js** setup. Do not change a worker that belongs to another website.

| Field | Value |
| --- | --- |
| Startup command | `node app.js` |
| Version | 22 (or 24). Avoid "Stable", because it can move to a new version by itself |
| Working directory | `kamilisha` |
| Start mode | Automatic |
| Environment variables | none; the `.env` file has them |
| Proxy status | HTTP on, Websocket off |
| Proxy path | `/` |
| Proxy port | 3000 |

The panel then starts the site, and starts it again if it stops or the server restarts. **View logs** on the same page should say `Kamilisha Wote site and admin running`.

## 7. HTTPS

Open the **Security** tab and make sure the domain has an SSL certificate. Staff and students cannot sign in without HTTPS.

## 8. Check it

- `https://www.example.ac.ke/healthz` says `ok`.
- The home page opens, `http://` turns into `https://`, and you can sign in at `/admin`.
- **Settings > System** shows the database as connected, and **Your internet address** matches what a "what is my IP" site shows.
  This matters: the limits on wrong passwords and on forms work per address. If it is a different address, everyone may share one limit. Change `TRUST_PROXY` to 2 in `.env`, restart and look again. If it is still wrong, set it back to 1 and ask support how the visitor's address is passed to Node.js apps before you announce the site.
- **Settings > Email**: send a test email. If it fails, ask support to allow `smtp.gmail.com` port 465, or make a mailbox under **Emails** and use its SMTP details in `.env`.
- Upload a photo and a PDF of a few MB to a test application.

## 9. Nightly backups

Cron jobs are set in the panel, not over SSH. Open **SSH and cron** and add this for 2 AM every day (minute 0, hour 2):

```
bash -c '. ~/.nvm/nvm.sh && nvm use 22 >/dev/null && cd ~/kamilisha && node server/scripts/backup.js >> ~/kamilisha-backups/backup.log 2>&1'
```

The next day, check that a new file is in `kamilisha-backups`. Download a copy now and then, and keep it private: it holds personal data.

To restore the database, extract the `.sql.gz` file and use **Upload** on the database's page in the panel.

## 10. Restarting and updating

To restart (needed after any change to `.env`), go to **Worker processes**, change **Start mode** to Manual and then back to Automatic. If that does not restart it, run `pkill -f 'node app.js'` over SSH: the panel starts the site again by itself.

To update, over SSH:

```bash
. ~/.nvm/nvm.sh && nvm use 22
cd ~/kamilisha
npm run backup
git pull
npm ci --omit=dev
npm run migrate
```

Then restart.

## If something goes wrong

- **The page shows a gateway error (502 or 503)**: the app is not running. Open **Worker processes > View logs**; the last lines say why. If the log is empty, run `node app.js` in `~/kamilisha` over SSH to see the error. Also check that the port is 3000 in both places and `HOST` is `0.0.0.0`.
- **"Cannot reach the database"**: check the database name, user and password. If they are right, ask support for the MySQL host name or socket path, and put it in `DB_HOST` or `DB_SOCKET`.
