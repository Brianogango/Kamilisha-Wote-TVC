# Kamilisha Wote website, admin and student portal

The public website is plain HTML, CSS and a little JavaScript. A Node.js server (`server/`) serves it and adds:

- **Staff admin** at `/admin`: applications (view, status, notes, reply by email, WhatsApp or phone), students, messages,
  payments to verify, courses and fees, intakes, reply templates, settings, staff accounts with roles, two-step sign-in and a security log.
  Every upload is opened and checked (server/inspect.js): photos are rebuilt from their pixels, and PDFs with scripts or hidden files are refused.
- **Student portal** at `/portal`: after the registration fee is verified, staff send an invite link; the student sets a password
  and sees their details, fee balance, payments and fee statement, confirms M-Pesa payments and sends requests to the office.
- **Website API** at `/api`: the forms save straight into the admin, and fees, intakes, payment details and notices on the pages come from the admin.

Data is kept in **MySQL** (8.0.16 or newer) or **MariaDB** (10.6 or newer). The tables are built by numbered migration files in `server/migrations`
(see "Database migrations" in DEPLOY.md).

To put it on hosting.com shared hosting, follow [HOSTING-COM.md](HOSTING-COM.md). On other shared hosting with cPanel, follow [SHARED-HOSTING.md](SHARED-HOSTING.md). For a VPS, follow [DEPLOY.md](DEPLOY.md). To try it on your own computer (with Node.js 22 and MySQL or MariaDB installed):

```bash
npm install
mysql -u root -p -e "CREATE DATABASE kamilisha_dev CHARACTER SET utf8mb4"   # and kamilisha_test for the tests
cp .env.example .env                         # set DB_NAME, DB_USER, DB_PASSWORD and NODE_ENV=development
npm run migrate          # make the tables and add the courses and fees
npm run create-admin     # make your staff account
npm run dev              # then open http://localhost:3000 and http://localhost:3000/admin
TEST_DATABASE_URL=mysql://USER:PASS@127.0.0.1/kamilisha_test npm test   # end-to-end and database tests (wipes the test database)
```

The pages still work as a plain static site (for example on GitHub Pages): forms then fall back to email through FormSubmit.

## Pages
- index.html: Home
- courses.html: Find your course (search, category and class-time filters, sorting)
- course-tailoring.html, course-music.html, course-painting.html, course-languages.html, course-sign-language.html, course-ministry.html: one page per course
- admissions.html: How to join, requirements, class times, fees and FAQ
- careers.html, about.html, contact.html
- apply.html: 4-step application form
- students.html: student hub with a request form (fee statements, letters, certificates)
- pay-fees.html: M-Pesa steps and a payment confirmation form
- intakes.html: intakes, academic calendar, holidays
- downloads.html: links to printable documents (print-application.html, print-fees.html, print-joining.html, print-rules.html)
- news.html, gallery.html
- privacy.html, terms.html
- thank-you.html: shown after a form is sent; 404.html: shown for a wrong address

On the Node.js server the addresses have no ".html": `courses.html` is shown at `/courses`. Old `.html` links are sent on to the new address, so nothing that was already shared breaks.
Keep writing `courses.html` in the page files, sitemap.xml and llms.txt; the server takes it off (`server/pages.js`), and the pages still work on a plain static host.

## Website visits
The admin page "Website visits" shows how often each page was opened and whether visitors came from Google, WhatsApp, Facebook and so on. Only daily totals are kept: no cookies and nothing about the visitor, so the site needs no cookie banner. If you ever add Google Analytics, a Facebook pixel or anything else that sets cookies, add a consent banner and update privacy.html.

## How forms work
On the Node.js server, every form is saved in the admin and staff get an email alert. On a static host without the server, forms go two ways:
1. **Email.** Each submission is emailed to admission@kamilishawote.co.ke through FormSubmit (formsubmit.co), a free form-to-email service. No account is needed.
   - The very first time the live site sends a form, FormSubmit emails an activation link to admission@kamilishawote.co.ke. Click it once. Until then, no applications are delivered by email.
   - To use a different inbox, change the address at the bottom of assets/site.js (KW_EMAIL_ENDPOINT).
   - Emails stay in that Gmail inbox. Make a Gmail label or filter for "New application" to keep them together.
2. **WhatsApp.** After submitting, the learner gets a "Send on WhatsApp" button with their details already filled in, addressed to 0708 219 112.

If the email can't be sent (for example, no internet), the page says so and points the learner to WhatsApp or a phone call.

Email only works once the site is hosted on the internet. It does not work in the Claude preview.

## Hosting
The admin and portal need the Node.js server: shared hosting with Node.js 22 (see HOSTING-COM.md or SHARED-HOSTING.md) or a VPS (see DEPLOY.md). Without the server, the pages alone can still go on any static host (GitHub Pages, Netlify, Cloudflare Pages), but there is then no admin.

## Details you can add later
The phone and WhatsApp numbers, course fees, course length, class times, the registration fee, the Paybill or bank account, office hours, intakes, notices, trainers and photos are set in the admin (Courses and fees, Intakes, Settings, Website content) and appear on the pages automatically. Other details are still in the pages:
- Start dates, open day and graduation dates (intakes.html, news.html)
- Materials lists and rules (print-joining.html, print-rules.html)

Photos and the logo were cut from the course posters. Upload real photos in the admin (Website content, Course and home pictures). To change the built-in ones or the logo instead, swap the files in assets/ under the same names. Then make the small copies the pages show:

```bash
npm install --no-save sharp
node scripts/images.js
```

## Speed
The server puts the style sheets into each page and adds a version to every picture, font and script address (`server/pages.js`), so browsers keep those files for a year and still get a new one as soon as it changes. The fonts are in `assets/fonts`, not on Google Fonts.
