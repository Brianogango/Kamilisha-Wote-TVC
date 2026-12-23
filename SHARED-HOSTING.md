# Putting the site on shared hosting (cPanel)

For hosting.com's own Hosting Panel (the one with Websites, Emails and Logs in the menu), follow [HOSTING-COM.md](HOSTING-COM.md) instead.

The site needs three things from the hosting plan: **Node.js 22**, a **MySQL 8.0.16+ or MariaDB 10.6+** database, and a **Terminal** (or SSH).
If Node.js 22 is not offered, the admin and student portal cannot run there; use a VPS instead ([DEPLOY.md](DEPLOY.md)).

In the steps below, change `USERNAME` to your cPanel username and `www.example.ac.ke` to your domain.

## 1. Make the database

In cPanel open **MySQL Databases** (or **Manage My Databases**):

1. Create a database, for example `USERNAME_kamilisha`.
2. Create a user, for example `USERNAME_kwapp`, with the password generator. Save the password somewhere private.
3. Add the user to the database and tick **ALL PRIVILEGES**.

## 2. Get the code

Open **Terminal** in cPanel and run:

```bash
cd ~
git clone https://github.com/brianogango/kamilisha-wote-tvc.git kamilisha
mkdir -p -m 700 ~/kamilisha-data ~/kamilisha-backups
```

Keep the `kamilisha` folder **outside** `public_html`. It will hold passwords, and nothing in it should be opened straight from the web.
If `git` is missing, download the code from GitHub as a zip, upload it with **File Manager** and extract it there. Leave out any `node_modules` folder.

## 3. Make the Node.js app

In cPanel open **Setup Node.js App** and click **Create Application**:

| Field | Value |
| --- | --- |
| Node.js version | 22 |
| Application mode | Production |
| Application root | `kamilisha` |
| Application URL | your domain |
| Application startup file | `app.js` |

Click **Create**. The page then shows a command that starts with `source /home/USERNAME/nodevenv/...`. Copy it; the next steps use it.

If your domain already has a website in `public_html` (even a default `index.html`), move those files to another folder, or they will show instead.

## 4. Fill in the settings file

In Terminal:

```bash
cd ~/kamilisha
cp .env.example .env
chmod 600 .env
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"   # copy this for APP_SECRET
nano .env
```

Run the `source ...` command from step 3 first if `node` is not found. Fill in:

```
PUBLIC_URL=https://www.example.ac.ke
APP_SECRET=the long text from the command above
DB_HOST=localhost
DB_NAME=USERNAME_kamilisha
DB_USER=USERNAME_kwapp
DB_PASSWORD='the database password'
DATA_DIR=/home/USERNAME/kamilisha-data
BACKUP_DIR=/home/USERNAME/kamilisha-backups
SMTP_PASS=the Gmail app password
```

Never send these to anyone, and never put them in GitHub.

## 5. Install, make the tables and the first administrator

Paste the `source ...` command from step 3, then:

```bash
npm ci --omit=dev
npm run migrate          # makes the tables, courses, fees and templates
npm run create-admin     # asks for your email, name and a password
```

If `npm ci` complains about `node_modules`, use the **Run NPM Install** button on the Setup Node.js App page instead.
Then click **Restart** on that page.

## 6. HTTPS

In cPanel open **SSL/TLS Status** and run AutoSSL for the domain, then switch on **Force HTTPS Redirect** under **Domains**.
Staff and students cannot sign in without HTTPS.

## 7. Check it

- `https://www.example.ac.ke/healthz` says `ok`.
- The home page opens, and you can sign in at `/admin`.
- **Settings > System** shows the database as connected, and **Your internet address** matches what a "what is my IP" site shows.
  This matters: the limits on wrong passwords and on forms work per address. If it shows `127.0.0.1` or the server's own address, everyone would share one limit, so ask support how the visitor's address is passed to Node.js apps before you announce the site.
- **Settings > Email**: send a test email. Some shared servers block outside mail servers. If it fails, ask support to allow `smtp.gmail.com` port 465, or make a mailbox on your own domain and use its SMTP details in `.env`.
- Upload a photo and a PDF of a few MB to a test application.

## 8. Nightly backups

In cPanel open **Cron Jobs** and add this for 2 AM every day (minute 0, hour 2):

```
/home/USERNAME/nodevenv/kamilisha/22/bin/node /home/USERNAME/kamilisha/server/scripts/backup.js >> /home/USERNAME/kamilisha-backups/backup.log 2>&1
```

It saves the database and the uploaded documents and photos. Download a copy off the server now and then, and keep it private.

To restore the database: `gunzip < ~/kamilisha-backups/kamilisha-....sql.gz | mysql -u USERNAME_kwapp -p USERNAME_kamilisha`

## 9. Updating

```bash
source ...                                   # the command from step 3
cd ~/kamilisha
npm run backup
git pull
npm ci --omit=dev
npm run migrate
```

Then click **Restart** on the Setup Node.js App page.

## If something goes wrong

- **"Cannot reach the database"**: check the database name, user and password in `.env`. If they are right, ask support for the MySQL socket path and put it in `DB_SOCKET`.
- **The first visit after a quiet time is slow**: shared hosting puts apps to sleep. The next pages are fast.
- **"It works!" or an error page instead of the site**: check that the startup file is `app.js`, then click **Restart**. Errors are in the `stderr.log` file in the `kamilisha` folder.
