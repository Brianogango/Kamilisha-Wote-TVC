# Kamilisha Wote website

A ready-to-host static website: plain HTML, CSS and a little JavaScript. No build step, no database.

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

## How forms work
Applications and contact messages go two ways:
1. **Email.** Each submission is emailed to kamilishawote@gmail.com through FormSubmit (formsubmit.co), a free form-to-email service. No account is needed.
   - The very first time the live site sends a form, FormSubmit emails an activation link to kamilishawote@gmail.com. Click it once. Until then, no applications are delivered by email.
   - To use a different inbox, change the address at the bottom of assets/site.js (KW_EMAIL_ENDPOINT).
   - Emails stay in that Gmail inbox. Make a Gmail label or filter for "New application" to keep them together.
2. **WhatsApp.** After submitting, the learner gets a "Send on WhatsApp" button with their details already filled in, addressed to 0708 219 112.

If the email can't be sent (for example, no internet), the page says so and points the learner to WhatsApp or a phone call.

Email only works once the site is hosted on the internet. It does not work in the Claude preview.

## Adding news, events and photos
Everything on the News and Gallery pages comes from one file: `assets/content.js`. On GitHub, open it, click the pencil to edit, copy an entry, paste it at the top of its list and change the words. Upload photos to `assets/photos/` first (Add file > Upload files), then point the entry at them, for example `photo: 'assets/photos/open-day.jpg'`. Commit, and the site updates within a few minutes.

## Hosting
Upload the whole folder (keep the assets folder next to the pages) to any web host: cPanel hosting, Netlify, GitHub Pages or Cloudflare Pages all work.

## Details you can add later
The pages use plain wording where real details are not known yet, for example "Pay in instalments", "Intake is ongoing, ask us for the next start date" and "We send you the Paybill number when we call". When you have the real details, add them here:
- Course fees, registration fee and instalment amounts (admissions.html, print-fees.html)
- M-Pesa Paybill number (pay-fees.html, print-fees.html, print-application.html)
- Start dates, open day and graduation dates (intakes.html, news.html)
- Materials lists and rules (print-joining.html, print-rules.html)
- Trainer names and photos (about.html)

Photos and the logo were cut from the course posters. Swap in the original logo file and real photos of the institute when you have them (same file names in assets/).
