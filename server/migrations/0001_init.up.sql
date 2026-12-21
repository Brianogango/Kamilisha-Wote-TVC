-- 0001: the core tables for the website, the staff admin and the student portal.
-- Rules that keep the data sound live here too: allowed statuses, no negative money, and links between records.

CREATE TABLE users (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name           text        NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  email          text        NOT NULL CHECK (position('@' IN email) > 1),
  password_hash  text        NOT NULL,
  role           text        NOT NULL DEFAULT 'admissions' CHECK (role IN ('admin', 'admissions', 'bursar')),
  active         boolean     NOT NULL DEFAULT true,
  totp_secret    text,
  totp_enabled   boolean     NOT NULL DEFAULT false,
  totp_last_step bigint,
  last_login_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE settings (
  key        text PRIMARY KEY,
  value      text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE courses (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug             text    NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  name             text    NOT NULL UNIQUE,
  page             text,
  classes          text,
  duration         text,
  registration_fee integer CHECK (registration_fee >= 0),
  full_fee         integer CHECK (full_fee >= 0),
  monthly_fee      integer CHECK (monthly_fee >= 0),
  exam_fee         integer CHECK (exam_fee >= 0),
  fee_note         text,
  extra_fees       text,
  is_open          boolean NOT NULL DEFAULT true,
  sort_order       integer NOT NULL DEFAULT 0,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE intakes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text    NOT NULL UNIQUE,
  starts_on  date,
  closes_on  date,
  note       text,
  is_open    boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (closes_on IS NULL OR starts_on IS NULL OR closes_on <= starts_on + 365)
);

CREATE TABLE applications (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ref          text NOT NULL UNIQUE,
  course       text NOT NULL,
  intake       text,
  class_time   text,
  name         text NOT NULL,
  phone        text NOT NULL,
  email        text,
  id_number    text,
  education    text,
  needs        text,
  payment_plan text,
  status       text NOT NULL DEFAULT 'new'
               CHECK (status IN ('new', 'contacted', 'admitted', 'enrolled', 'waitlist', 'declined', 'withdrawn')),
  assigned_to  bigint REFERENCES users(id) ON DELETE SET NULL,
  source       text NOT NULL DEFAULT 'website' CHECK (source IN ('website', 'walk-in', 'phone', 'whatsapp')),
  ip           text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX applications_status_idx ON applications (status, created_at DESC);
CREATE INDEX applications_phone_idx ON applications (regexp_replace(phone, '\s', '', 'g'));
CREATE INDEX applications_created_idx ON applications (created_at DESC);

CREATE TABLE students (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  admission_no   text NOT NULL,
  application_id bigint UNIQUE REFERENCES applications(id) ON DELETE SET NULL,
  name           text NOT NULL,
  phone          text,
  email          text,
  id_number      text,
  course         text NOT NULL,
  intake         text,
  class_time     text,
  total_fee      integer CHECK (total_fee >= 0),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'suspended', 'left')),
  password_hash  text,
  invite_hash    text UNIQUE,
  invite_expires bigint,
  invited_at     timestamptz,
  last_login_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX students_admission_no_key ON students (upper(admission_no));
CREATE UNIQUE INDEX students_email_key ON students (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE messages (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind         text NOT NULL DEFAULT 'enquiry' CHECK (kind IN ('enquiry', 'request')),
  subject      text,
  name         text,
  phone        text,
  email        text,
  course       text,
  admission_no text,
  student_id   bigint REFERENCES students(id) ON DELETE SET NULL,
  body         text,
  status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'open', 'replied', 'closed')),
  ip           text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_status_idx ON messages (status, created_at DESC);
CREATE INDEX messages_student_idx ON messages (student_id);

CREATE TABLE payments (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name           text    NOT NULL,
  phone          text,
  course         text,
  purpose        text    NOT NULL DEFAULT 'Other',
  amount         integer NOT NULL CHECK (amount > 0),
  reference      text,
  method         text    NOT NULL DEFAULT 'M-Pesa' CHECK (method IN ('M-Pesa', 'Cash', 'Bank')),
  status         text    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'rejected')),
  application_id bigint REFERENCES applications(id) ON DELETE SET NULL,
  student_id     bigint REFERENCES students(id) ON DELETE SET NULL,
  verified_by    bigint REFERENCES users(id) ON DELETE SET NULL,
  verified_at    timestamptz,
  note           text,
  source         text    NOT NULL DEFAULT 'website' CHECK (source IN ('website', 'portal', 'staff', 'mpesa')),
  ip             text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'pending' OR verified_at IS NOT NULL)
);
-- one M-Pesa code can only count once (rejected entries do not block a correct resubmission)
CREATE UNIQUE INDEX payments_reference_key ON payments (upper(reference)) WHERE reference IS NOT NULL AND status <> 'rejected';
CREATE INDEX payments_status_idx ON payments (status, created_at DESC);
CREATE INDEX payments_application_idx ON payments (application_id);
CREATE INDEX payments_student_idx ON payments (student_id);

CREATE TABLE activity (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity     text   NOT NULL CHECK (entity IN ('application', 'message', 'student')),
  entity_id  bigint NOT NULL,
  user_id    bigint REFERENCES users(id) ON DELETE SET NULL,
  kind       text   NOT NULL CHECK (kind IN ('note', 'reply', 'status', 'payment')),
  channel    text,
  subject    text,
  body       text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activity_entity_idx ON activity (entity, entity_id, id DESC);

CREATE TABLE templates (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text NOT NULL UNIQUE,
  subject    text,
  body       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint REFERENCES users(id) ON DELETE SET NULL,
  who        text,
  action     text NOT NULL,
  detail     text,
  ip         text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_created_idx ON audit (created_at DESC);

CREATE TABLE sessions (
  id         text PRIMARY KEY,
  kind       text   NOT NULL CHECK (kind IN ('staff', 'student')),
  user_id    bigint,
  data       jsonb  NOT NULL DEFAULT '{}',
  expires_at bigint NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (kind, user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

CREATE TABLE hits (
  bucket     text   NOT NULL,
  created_at bigint NOT NULL
);
CREATE INDEX hits_bucket_idx ON hits (bucket, created_at);
