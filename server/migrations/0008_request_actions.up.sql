-- Student requests staff carry out from the admin: what was asked (details), what was done (outcome),
-- refunds, and a "deferred" status for students who move to a later intake.
ALTER TABLE messages
  ADD COLUMN details    jsonb,
  ADD COLUMN decision   text CHECK (decision IN ('done', 'declined')),
  ADD COLUMN outcome    text,
  ADD COLUMN decided_at timestamptz,
  ADD COLUMN decided_by bigint REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE students DROP CONSTRAINT students_status_check;
ALTER TABLE students ADD CONSTRAINT students_status_check CHECK (status IN ('active', 'deferred', 'completed', 'suspended', 'left'));

-- Money paid back to a student. Only course fees are refunded; the registration fee is not refundable.
CREATE TABLE refunds (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  student_id bigint  NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  amount     integer NOT NULL CHECK (amount > 0),
  method     text    NOT NULL DEFAULT 'M-Pesa' CHECK (method IN ('M-Pesa', 'Cash', 'Bank')),
  reference  text,
  reason     text,
  request_id bigint REFERENCES messages(id) ON DELETE SET NULL,
  created_by bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refunds_student ON refunds (student_id);
CREATE UNIQUE INDEX refunds_reference_key ON refunds (upper(reference)) WHERE reference IS NOT NULL;

INSERT INTO templates (name, subject, body) VALUES
 ('Request done', 'Your request: {request}', E'Hello {first_name},\n\nYour request "{request}" has been dealt with.\n\n{outcome}\n\nKind regards,\n{short_name}\n{phone}'),
 ('Request declined', 'Your request: {request}', E'Hello {first_name},\n\nWe could not do your request "{request}".\n\n{outcome}\n\nCall or WhatsApp us on {phone} if you have questions.\n\nKind regards,\n{short_name}')
ON CONFLICT DO NOTHING;
