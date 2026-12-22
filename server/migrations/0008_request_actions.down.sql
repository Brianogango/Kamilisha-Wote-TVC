DELETE FROM templates WHERE name IN ('Request done', 'Request declined');
DROP TABLE refunds;
UPDATE students SET status = 'suspended' WHERE status = 'deferred';
ALTER TABLE students DROP CONSTRAINT students_status_check;
ALTER TABLE students ADD CONSTRAINT students_status_check CHECK (status IN ('active', 'completed', 'suspended', 'left'));
ALTER TABLE messages DROP COLUMN decided_by, DROP COLUMN decided_at, DROP COLUMN outcome, DROP COLUMN decision, DROP COLUMN details;
