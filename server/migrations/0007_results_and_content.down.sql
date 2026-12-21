DELETE FROM templates WHERE name = 'Fee reminder';
DROP TABLE IF EXISTS gallery, posts, marks, assessments, trainers;
DROP INDEX IF EXISTS students_certificate_no_key;
ALTER TABLE students DROP COLUMN IF EXISTS last_reminded_at, DROP COLUMN IF EXISTS completed_on, DROP COLUMN IF EXISTS certificate_no,
  DROP COLUMN IF EXISTS final_score, DROP COLUMN IF EXISTS final_grade;
