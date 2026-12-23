DELETE FROM templates WHERE name IN ('Application received', 'Admission offer and registration fee', 'Payment received', 'General reply', 'Admission confirmed', 'Fee reminder', 'Request done', 'Request declined');
DELETE FROM intakes WHERE name = 'Next intake';
DELETE FROM courses WHERE slug IN ('painting', 'event-decor', 'tailoring', 'ministry', 'music', 'sign-language', 'languages');
DELETE FROM settings WHERE `key` = 'paybill' AND value = '930591';
DELETE FROM locks;
