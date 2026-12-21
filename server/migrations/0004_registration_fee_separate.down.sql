UPDATE students s SET total_fee = c.registration_fee + c.full_fee, updated_at = now()
  FROM courses c
 WHERE c.name = s.course AND c.registration_fee IS NOT NULL AND c.full_fee IS NOT NULL
   AND s.total_fee = c.full_fee;

UPDATE templates SET body = E'Hello {first_name},\n\nGood news: you have been offered a place in {course} ({intake}).\n\nTo secure your place, pay the registration fee of {registration_fee}. You can pay to:\n{payment_details}\n\nThen confirm the payment on the Pay fees page of our website or on WhatsApp {phone}.\n\nWelcome to Kamilisha Wote.\n\nAdmissions, {short_name}'
 WHERE name = 'Admission offer and registration fee'
   AND body LIKE E'%If you have not paid the registration fee of {registration_fee} yet%';

UPDATE settings SET value = replace(value, 'The registration fee of KES 1,000 is paid when you send your application. It is separate from the course fee and is not refundable.',
  'A registration fee of KES 1,000 secures your place and is not refundable.')
 WHERE key = 'fee_rules';
