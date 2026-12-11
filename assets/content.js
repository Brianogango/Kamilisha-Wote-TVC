/* =====================================================================
   NEWS, EVENTS AND PHOTOS
   Edit this file to add news posts, events and gallery photos.
   The News and Gallery pages update by themselves. No other file needs changing.

   To add a photo: upload it to the assets/photos folder on GitHub
   (Add file > Upload files), then add a line below with its name,
   for example  photo: 'assets/photos/graduation-2026.jpg'
   Photos look best wide (landscape), and under 300 KB each.

   Copy an existing entry, paste it at the TOP of its list, and change the words.
   Keep the quote marks and the comma at the end of each entry.
   If your text has an apostrophe, like "learners' work", put a \ before it: learners\' work
   ===================================================================== */

/* News posts, newest first.
   date:     shown on the post, e.g. '11 December 2026'. Can be left as ''.
   tag:      a short label, e.g. 'EVENT', 'GRADUATION', 'INTAKE'.
   photo:    one photo for the post, or '' for none.
   link:     optional button, e.g. 'apply.html' with linkText 'Apply now'. Leave '' for none. */
window.KW_NEWS = [
  { date: '', tag: 'INTAKE', title: 'Applications are open',
    text: 'Intake is ongoing for all seven courses. Apply online or visit us on the Eastern Bypass to reserve your place.',
    photo: 'assets/hero.jpg', link: 'apply.html', linkText: 'Apply now' },
  { date: '', tag: 'NEW COURSE', title: 'New course: the Art of Event Decor',
    text: 'Learn to plan and dress weddings, parties and corporate events, from colour themes to stage and table setups.',
    photo: 'assets/decor.jpg', link: 'course-event-decor.html', linkText: 'See the course' },
  { date: '', tag: 'ATTACHMENT', title: 'Attachment for our learners',
    text: 'We link learners with workplaces so they can practise their skills before they finish their course.',
    photo: 'assets/tailoring.jpg', link: 'careers.html', linkText: 'See careers' },
];

/* Upcoming events. when: a date such as '20 January 2027', or 'Date to come'. */
window.KW_EVENTS = [
  { when: 'Date to come', title: 'Open day', text: 'Visit the institute, see the classes and talk to the trainers. Free entry.' },
  { when: 'Ongoing', title: 'New learners joining', text: 'Intake is ongoing. Ask us for the next start date of your course.' },
  { when: 'Date to come', title: 'Graduation ceremony', text: 'Learners who have completed their course receive their certificates.' },
];

/* Gallery photos. group: the filter button the photo appears under.
   Use one of: Campus, Tailoring, Music, Arts, Languages, Ministry, Events, Graduation.
   A new group name adds a new filter button. */
window.KW_PHOTOS = [
  { photo: 'assets/tailoring.jpg', caption: 'Tailoring and Dressmaking', group: 'Tailoring' },
  { photo: 'assets/music.jpg', caption: 'Music and Audio Production', group: 'Music' },
  { photo: 'assets/painting.jpg', caption: 'Painting and Fine Arts', group: 'Arts' },
  { photo: 'assets/languages.jpg', caption: 'German and French Language Study', group: 'Languages' },
  { photo: 'assets/sign.jpg', caption: 'Kenyan Sign Language (KSL)', group: 'Languages' },
  { photo: 'assets/decor.jpg', caption: 'Art of Event Decor', group: 'Arts' },
  { photo: 'assets/ministry.jpg', caption: 'Ministry and Leadership', group: 'Ministry' },
];
