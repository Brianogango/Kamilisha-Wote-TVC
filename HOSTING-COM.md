# Putting the site on hosting.com shared hosting

These steps are for hosting.com's Hosting Panel (the menu has Websites, GitHub connection, Emails, Logs). For cPanel, follow [SHARED-HOSTING.md](SHARED-HOSTING.md).

The panel already has what the site needs: a website for **kamilishawote.co.ke**, and **Worker processes** with Node.js 22 and 24. The steps below use that website. Leave the other websites in the panel alone.

## 1. Look at what is already there

Open **Websites > kamilishawote.co.ke**. Everything below happens inside this website.

1. Open **Worker processes** in its menu. If a Node.js worker is there, set its **Start mode** to **Manual** for now. Step 6 uses it again. If there is none, step 6 adds one.
2. Open **GitHub** in its menu. If a repository is connected there, disconnect it. That way of deploying puts each version in a new folder, without the `.env` file, so the site would stop working. These steps get the code with `git` instead.
3. Open **Files** and look for an older copy of the site. Leave it where it is. The new copy goes in its own folder, and the old one can be deleted once the new one works and nothing in it is needed.
4. Open **Databases**. If there is already a database for Kamilisha with anything in it, stop and check what it is before going on. The site needs a new, empty MySQL database, not PostgreSQL.

## 2. Make the database

Open **Databases** in the website's menu:

1. **Add database**: for example `kamilisha`.
2. **Add user**: for example `kwapp`, with a long password, and tick the database under **Database access**.

Write down the full database name and user name exactly as the panel shows them, because it may add something in front.
Then open **phpMyAdmin**: its front page shows the version, which must be MySQL 8.0.16+ or MariaDB 10.6+.

## 3. Open SSH

Open **SSH and cron** in the website's menu. Switch on SSH password sign-in (or add a key), and note the user name and address.
On a phone, an app such as Termius can connect. Then run:

```bash
cd ~
ls                                        # if a folder called kamilisha is already here, rename it first:
                                          #   mv kamilisha kamilisha-old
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
PUBLIC_URL=https://kamilishawote.co.ke
APP_SECRET=the long text from the command above
DB_HOST=localhost
DB_NAME=the database name from step 2
DB_USER=the user name from step 2
DB_PASSWORD='the database password'
DATA_DIR=../kamilisha-data
BACKUP_DIR=../kamilisha-backups
SMTP_PASS=the Gmail app password
```

Use `PUBLIC_URL` exactly as above, without `www`: the panel only sends the website's main domain to the app. Never send this file to anyone.

## 5. Install, make the tables and the first administrator

```bash
npm ci --omit=dev
npm run migrate          # makes the tables, courses, fees and templates
npm run create-admin     # asks for your email, name and a password
npm run backup           # checks that backups work here
```

## 6. Start the site

Open **Worker processes** in the website's menu. Change the Node.js worker that is there, or press **+** and choose the **Node.js** setup if there is none. Set **Start mode** last:

| Field | Value |
| --- | --- |
| Startup command | `node app.js` |
| Version | 22 (or 24). Avoid "Stable", because it can move to a new version by itself |
| Working directory | `kamilisha` |
| Environment variables | none; the `.env` file has them |
| Proxy status | HTTP on, Websocket off |
| Proxy path | `/` |
| Proxy port | 3000 |
| Start mode | Automatic |

The panel then starts the site, and starts it again if it stops or the server restarts. **View logs** on the same page should say `Kamilisha Wote site and admin running`.

## 7. The domain and HTTPS

On 23 December 2026 the domain already used hosting.com's nameservers (`ns1.stableserver.net` to `ns4.stableserver.net`), so nothing needs changing where it was bought. But those nameservers refused to answer for it, so the address did not open anything yet.

If the overview page still shows the nameserver notice, ask hosting.com support: "kamilishawote.co.ke already uses ns1 to ns4.stableserver.net, but they refuse queries for it. Please switch on its DNS zone, pointing to this website."

When the domain opens the site, open **Security** and make sure it has an SSL certificate. Staff and students cannot sign in without HTTPS.
If `www.kamilishawote.co.ke` does not open the site, add a redirect to `https://kamilishawote.co.ke` under **Redirects**.

## 8. Check it

- `https://kamilishawote.co.ke/healthz` says `ok`.
- The home page opens, `http://` turns into `https://`, and you can sign in at `/admin`.
- **Settings > System** shows the database as connected, and **Your internet address** matches what a "what is my IP" site shows.
  This matters: the limits on wrong passwords and on forms work per address. If it is a different address, everyone may share one limit. Change `TRUST_PROXY` to 2 in `.env`, restart and look again. If it is still wrong, set it back to 1 and ask support how the visitor's address is passed to Node.js apps before you announce the site.
- **Settings > Email**: send a test email. If it fails, ask support to allow `smtp.gmail.com` port 465, or make a mailbox under **Emails** and use its SMTP details in `.env` (also `IMAP_HOST`, so its emails show in the admin).
- **Settings > Email**: press **Check the inbox now**. New emails to the school then appear under **Messages**. If it says the mail server could not be reached, ask support to allow `imap.gmail.com` port 993.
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
