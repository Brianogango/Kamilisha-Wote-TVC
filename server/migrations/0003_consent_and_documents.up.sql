-- 0003: consent to process personal data (Kenya Data Protection Act, 2019), documents kept for
-- applicants and students, and a template that tells new students their admission number.

-- When and how each person agreed to us keeping their details and documents.
ALTER TABLE applications
  ADD COLUMN consent_at      timestamptz,
  ADD COLUMN consent_version text,
  ADD COLUMN consent_method  text CHECK (consent_method IN ('website', 'paper', 'in-person', 'phone', 'whatsapp', 'portal')),
  ADD COLUMN consent_ip      text,
  ADD COLUMN consent_by      bigint REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE students
  ADD COLUMN consent_at      timestamptz,
  ADD COLUMN consent_version text,
  ADD COLUMN admission_sent_at timestamptz;

-- Uploaded files (ID copies, certificates, photos). The file itself is stored outside the web folder;
-- only staff and the student it belongs to can open it.
CREATE TABLE documents (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application_id bigint REFERENCES applications(id) ON DELETE CASCADE,
  student_id     bigint REFERENCES students(id) ON DELETE CASCADE,
  kind           text   NOT NULL CHECK (kind IN ('id', 'certificate', 'photo', 'medical', 'other')),
  label          text,
  original_name  text   NOT NULL,
  stored_name    text   NOT NULL UNIQUE,
  mime           text   NOT NULL CHECK (mime IN ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes     integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  sha256         text   NOT NULL,
  uploaded_by    bigint REFERENCES users(id) ON DELETE SET NULL,
  by_student     boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (application_id IS NOT NULL OR student_id IS NOT NULL)
);
CREATE INDEX documents_application_idx ON documents (application_id);
CREATE INDEX documents_student_idx ON documents (student_id);

INSERT INTO templates (name, subject, body) VALUES
('Admission confirmed', 'Welcome to {short_name}: your admission number is {admission_no}',
 E'Hello {first_name},\n\nYour registration is complete. Welcome to {school}.\n\nYour admission number is: {admission_no}\n\nKeep this number safe. Use it:\n- when you pay fees, so we can match the payment to you\n- to sign in to the student portal\n- whenever you contact the office\n\nCourse: {course}\nIntake: {intake}\n\nWe will send you a link to set up your student portal account.\n\nAdmissions, {short_name}\n{phone}')
ON CONFLICT (name) DO NOTHING;
