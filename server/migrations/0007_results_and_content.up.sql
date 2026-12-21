-- Fee follow-up, results and certificates, and website content (news, events, gallery and trainer profiles).

ALTER TABLE students
  ADD COLUMN last_reminded_at timestamptz,
  ADD COLUMN completed_on     date,
  ADD COLUMN certificate_no   text,
  ADD COLUMN final_score      numeric(5,1),
  ADD COLUMN final_grade      text;
CREATE UNIQUE INDEX students_certificate_no_key ON students (upper(certificate_no)) WHERE certificate_no IS NOT NULL;

CREATE TABLE trainers (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name         text    NOT NULL,
  title        text,
  phone        text,
  email        text,
  courses      text,
  bio          text,
  photo        text,
  show_on_site boolean NOT NULL DEFAULT true,
  is_active    boolean NOT NULL DEFAULT true,
  sort_order   integer NOT NULL DEFAULT 99,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- What is assessed in each course. Weights decide how much each counts towards the final mark.
CREATE TABLE assessments (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  course     text    NOT NULL,
  name       text    NOT NULL,
  kind       text    NOT NULL DEFAULT 'practical' CHECK (kind IN ('practical', 'theory')),
  max_score  integer NOT NULL DEFAULT 100 CHECK (max_score > 0 AND max_score <= 1000),
  weight     integer NOT NULL DEFAULT 10 CHECK (weight > 0 AND weight <= 100),
  sort_order integer NOT NULL DEFAULT 99,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE marks (
  assessment_id bigint NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  student_id    bigint NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  score         numeric(6,1) NOT NULL CHECK (score >= 0),
  entered_by    bigint REFERENCES users(id) ON DELETE SET NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (assessment_id, student_id)
);

-- News and events, and gallery photos, shown on the website.
CREATE TABLE posts (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind       text    NOT NULL DEFAULT 'news' CHECK (kind IN ('news', 'event')),
  title      text    NOT NULL,
  body       text,
  event_date date,
  location   text,
  published  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gallery (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  category    text    NOT NULL DEFAULT 'Events',
  caption     text,
  stored_name text    NOT NULL UNIQUE,
  mime        text    NOT NULL CHECK (mime IN ('image/jpeg', 'image/png')),
  published   boolean NOT NULL DEFAULT true,
  sort_order  integer NOT NULL DEFAULT 99,
  created_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO templates (name, subject, body) VALUES
('Fee reminder', 'Fee reminder: {amount_due} due',
 E'Hello {first_name},\n\nThis is a friendly reminder that {amount_due} of your {course} fee is due{due_date_text}.\n\nPay by M-Pesa:\n{payment_details}\n\nThen confirm it in the student portal under My fees, or reply with your M-Pesa message.\n\nIf you have already paid, thank you, and please ignore this message.\n\nAccounts, {short_name}\n{phone}')
ON CONFLICT (name) DO NOTHING;
