DELETE FROM templates WHERE name = 'Admission confirmed';
DROP TABLE IF EXISTS documents;
ALTER TABLE students DROP COLUMN IF EXISTS consent_at, DROP COLUMN IF EXISTS consent_version, DROP COLUMN IF EXISTS admission_sent_at;
ALTER TABLE applications DROP COLUMN IF EXISTS consent_at, DROP COLUMN IF EXISTS consent_version, DROP COLUMN IF EXISTS consent_method,
  DROP COLUMN IF EXISTS consent_ip, DROP COLUMN IF EXISTS consent_by;
