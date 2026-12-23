-- 0002: starting data. Locks for one-at-a-time work, courses in the institute's order with the December 2026 fees
-- (12 weeks, 80% practical, KES 1,000 registration), an open intake, the school's Paybill and reply templates.

INSERT INTO locks (name) VALUES ('enrolment'), ('certificate');

INSERT INTO settings (`key`, value) VALUES ('paybill', '930591');

INSERT INTO courses (slug, name, page, classes, duration, registration_fee, full_fee, fee_note, extra_fees, sort_order) VALUES
('painting', 'Painting and Fine Arts', 'course-painting.html', 'Full-time, part-time or weekends', '12 weeks, 80% practical', 1000, 27500, NULL, NULL, 1),
('event-decor', 'Art of Event Decor', 'course-event-decor.html', 'Full-time, part-time or weekends', '12 weeks, 80% practical', 1000, 30000, NULL, NULL, 2),
('tailoring', 'Tailoring and Dressmaking', 'course-tailoring.html', 'Full-time, part-time or weekends', '12 weeks, 80% practical', 1000, 25500, NULL, NULL, 3),
('ministry', 'Ministry and Leadership', 'course-ministry.html', 'Hybrid: online and physical lessons', '12 weeks, 80% practical', 1000, 30000, NULL, NULL, 4),
('music', 'Music and Audio Production', 'course-music.html', 'Weekday sessions, weekends or classical', '12 weeks, 80% practical', 1000, 23500,
 'Full music course. Single lessons are also available on the rate card.',
 'Piano, guitar, violin, drums or vocal training: per 1-hour session | 850\nWeekly (3 days, 1 hour each) | 2500\nMonthly (12 sessions) | 8500\nWeekend classes (Saturdays or any 1 day a week), per month | 3500\nGroup training sessions, per hour | 1500\nRehearsal studio space, per 2 hours | 1500\nClassical or sheet music, piano or violin: per 45-minute session, 2 a week | 1500', 5),
('sign-language', 'Kenyan Sign Language (KSL)', 'course-sign-language.html', 'Morning, evening or Saturday', '12 weeks, 80% practical', 1000, 25000, 'Private tuition is also available.', 'Private tuition, per hour | 1500', 6),
('languages', 'German, French and English Language Study', 'course-languages.html', 'Morning, evening or Saturday', '12 weeks, 80% practical', 1000, 25000, 'Private tuition is also available.', 'Private tuition, per hour | 1500', 7);

INSERT INTO intakes (name, note) VALUES ('Next intake', 'Intake is ongoing. Ask us for the next start date.');

INSERT INTO templates (name, subject, body) VALUES
('Application received', 'We have received your application, {first_name}',
 'Hello {first_name},\n\nThank you for applying for {course} at {school}. Your application number is {ref}.\n\nOur admissions team will call you on {phone_applicant} within two working days to confirm your class times and start date.\n\nIf you have questions, call or WhatsApp us on {phone}.\n\nKind regards,\nAdmissions, {short_name}'),
('Admission offer and registration fee', 'Your place in {course} at {short_name}',
 'Hello {first_name},\n\nGood news: you have been offered a place in {course} ({intake}).\n\nIf you have not paid the registration fee of {registration_fee} yet, you can pay to:\n{payment_details}\n\nThe registration fee is separate from the course fee and is not refundable. Then confirm the payment on the Pay fees page of our website or on WhatsApp {phone}.\n\nWelcome to Kamilisha Wote.\n\nAdmissions, {short_name}'),
('Payment received', 'Payment received, thank you',
 'Hello {first_name},\n\nWe have received your payment. Thank you.\n\nKeep your M-Pesa message as your receipt. Ask us any time for a fee statement.\n\nAccounts, {short_name}'),
('General reply', 'Re: your message to {short_name}',
 'Hello {first_name},\n\nThank you for contacting {school}.\n\n\n\nKind regards,\n{short_name}\n{phone}'),
('Admission confirmed', 'Welcome to {short_name}: your admission number is {admission_no}',
 'Hello {first_name},\n\nYour registration is complete. Welcome to {school}.\n\nYour admission number is: {admission_no}\n\nKeep this number safe. Use it:\n- when you pay fees, so we can match the payment to you\n- to sign in to the student portal\n- whenever you contact the office\n\nCourse: {course}\nIntake: {intake}\n\nWe will send you a link to set up your student portal account.\n\nAdmissions, {short_name}\n{phone}'),
('Fee reminder', 'Fee reminder: {amount_due} due',
 'Hello {first_name},\n\nThis is a friendly reminder that {amount_due} of your {course} fee is due{due_date_text}.\n\nPay by M-Pesa:\n{payment_details}\n\nThen confirm it in the student portal under My fees, or reply with your M-Pesa message.\n\nIf you have already paid, thank you, and please ignore this message.\n\nAccounts, {short_name}\n{phone}'),
('Request done', 'Your request: {request}', 'Hello {first_name},\n\nYour request "{request}" has been dealt with.\n\n{outcome}\n\nKind regards,\n{short_name}\n{phone}'),
 ('Request declined', 'Your request: {request}', 'Hello {first_name},\n\nWe could not do your request "{request}".\n\n{outcome}\n\nCall or WhatsApp us on {phone} if you have questions.\n\nKind regards,\n{short_name}');
