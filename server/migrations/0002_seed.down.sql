DELETE FROM templates WHERE name IN ('Application received', 'Admission offer and registration fee', 'Payment received', 'General reply');
DELETE FROM intakes WHERE name = 'Next intake';
DELETE FROM courses WHERE slug IN ('painting', 'event-decor', 'tailoring', 'ministry', 'music', 'sign-language', 'languages');
