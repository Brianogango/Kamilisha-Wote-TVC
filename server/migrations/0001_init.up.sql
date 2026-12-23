-- 0001: every table for the website, the staff admin and the student portal (MySQL 8.0.16+ or MariaDB 10.6+).
-- Rules that keep the data sound live here too: allowed statuses, no negative money, and links between records.
-- Text that people type compares without regard to capitals. Emails, codes and statuses compare exactly (utf8mb4_bin).
-- Times are DATETIME(3) in UTC. MySQL cannot undo half a migration, so every table is made only if it is missing
-- and a failed run can simply be started again.

CREATE TABLE IF NOT EXISTS users (
  id             BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name           VARCHAR(120) NOT NULL CHECK (CHAR_LENGTH(name) >= 1),
  email          VARCHAR(190) COLLATE utf8mb4_bin NOT NULL CHECK (LOCATE('@', email) > 1),
  email_key      VARCHAR(190) COLLATE utf8mb4_bin GENERATED ALWAYS AS (LOWER(email)) STORED,
  password_hash  VARCHAR(255) COLLATE utf8mb4_bin NOT NULL,
  role           VARCHAR(20) COLLATE utf8mb4_bin NOT NULL DEFAULT 'admissions' CHECK (role IN ('admin', 'admissions', 'bursar')),
  active         BOOLEAN NOT NULL DEFAULT TRUE,
  totp_secret    VARCHAR(255) COLLATE utf8mb4_bin,
  totp_enabled   BOOLEAN NOT NULL DEFAULT FALSE,
  totp_last_step BIGINT,
  last_login_at  DATETIME(3) NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY users_email_key (email_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS settings (
  `key`      VARCHAR(100) COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
  value      TEXT,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per kind of work that must happen one at a time (giving out admission and certificate numbers).
CREATE TABLE IF NOT EXISTS locks (
  name VARCHAR(40) COLLATE utf8mb4_bin NOT NULL PRIMARY KEY
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS courses (
  id               BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  slug             VARCHAR(80) COLLATE utf8mb4_bin NOT NULL UNIQUE CHECK (slug REGEXP '^[a-z0-9-]+$'),
  name             VARCHAR(150) NOT NULL UNIQUE,
  page             VARCHAR(120),
  classes          VARCHAR(190),
  duration         VARCHAR(120),
  registration_fee INT CHECK (registration_fee >= 0),
  full_fee         INT CHECK (full_fee >= 0),
  monthly_fee      INT CHECK (monthly_fee >= 0),
  exam_fee         INT CHECK (exam_fee >= 0),
  fee_note         VARCHAR(500),
  extra_fees       TEXT,
  is_open          BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order       INT NOT NULL DEFAULT 0,
  updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS intakes (
  id         BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name       VARCHAR(120) NOT NULL UNIQUE,
  starts_on  DATE,
  closes_on  DATE,
  note       VARCHAR(500),
  is_open    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT intakes_dates_check CHECK (closes_on IS NULL OR starts_on IS NULL OR DATEDIFF(closes_on, starts_on) <= 365)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS applications (
  id              BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  ref             VARCHAR(40) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  course          VARCHAR(150) NOT NULL,
  intake          VARCHAR(120),
  class_time      VARCHAR(80),
  name            VARCHAR(150) NOT NULL,
  phone           VARCHAR(40) NOT NULL,
  email           VARCHAR(190),
  id_number       VARCHAR(40),
  education       VARCHAR(80),
  needs           TEXT,
  payment_plan    VARCHAR(60),
  status          VARCHAR(20) COLLATE utf8mb4_bin NOT NULL DEFAULT 'new'
                  CHECK (status IN ('new', 'contacted', 'admitted', 'enrolled', 'waitlist', 'declined', 'withdrawn')),
  assigned_to     BIGINT,
  source          VARCHAR(20) COLLATE utf8mb4_bin NOT NULL DEFAULT 'website' CHECK (source IN ('website', 'walk-in', 'phone', 'whatsapp')),
  ip              VARCHAR(255),
  -- when and how the person agreed to us keeping their details (Kenya Data Protection Act, 2019)
  consent_at      DATETIME(3) NULL,
  consent_version VARCHAR(40),
  consent_method  VARCHAR(20) COLLATE utf8mb4_bin CHECK (consent_method IN ('website', 'paper', 'in-person', 'phone', 'whatsapp', 'portal')),
  consent_ip      VARCHAR(255),
  consent_by      BIGINT,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY applications_status_idx (status, created_at),
  KEY applications_created_idx (created_at),
  CONSTRAINT applications_assigned_fk FOREIGN KEY (assigned_to) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT applications_consent_by_fk FOREIGN KEY (consent_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS students (
  id                BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  admission_no      VARCHAR(40) NOT NULL,
  admission_key     VARCHAR(40) COLLATE utf8mb4_bin GENERATED ALWAYS AS (UPPER(admission_no)) STORED,
  application_id    BIGINT UNIQUE,
  name              VARCHAR(150) NOT NULL,
  phone             VARCHAR(40),
  email             VARCHAR(190) COLLATE utf8mb4_bin,
  email_key         VARCHAR(190) COLLATE utf8mb4_bin GENERATED ALWAYS AS (LOWER(email)) STORED,
  id_number         VARCHAR(40),
  course            VARCHAR(150) NOT NULL,
  intake            VARCHAR(120),
  class_time        VARCHAR(80),
  -- the fee, plan, monthly amount and start date are copied at enrolment, so later course fee changes leave the student alone
  total_fee         INT CHECK (total_fee >= 0),
  payment_plan      VARCHAR(20) COLLATE utf8mb4_bin NOT NULL DEFAULT 'monthly' CHECK (payment_plan IN ('monthly', 'full')),
  monthly_fee       INT CHECK (monthly_fee > 0),
  fees_start        DATE,
  status            VARCHAR(20) COLLATE utf8mb4_bin NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deferred', 'completed', 'suspended', 'left')),
  password_hash     VARCHAR(255) COLLATE utf8mb4_bin,
  invite_hash       VARCHAR(64) COLLATE utf8mb4_bin UNIQUE,
  invite_expires    BIGINT,
  invited_at        DATETIME(3) NULL,
  last_login_at     DATETIME(3) NULL,
  consent_at        DATETIME(3) NULL,
  consent_version   VARCHAR(40),
  admission_sent_at DATETIME(3) NULL,
  last_reminded_at  DATETIME(3) NULL,
  completed_on      DATE,
  certificate_no    VARCHAR(40),
  certificate_key   VARCHAR(40) COLLATE utf8mb4_bin GENERATED ALWAYS AS (UPPER(certificate_no)) STORED,
  final_score       DECIMAL(5,1),
  final_grade       VARCHAR(40),
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY students_admission_no_key (admission_key),
  UNIQUE KEY students_email_key (email_key),
  UNIQUE KEY students_certificate_no_key (certificate_key),
  CONSTRAINT students_application_fk FOREIGN KEY (application_id) REFERENCES applications (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Enquiries and student requests. For requests: what was asked (details, JSON) and what was done (decision, outcome).
CREATE TABLE IF NOT EXISTS messages (
  id           BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind         VARCHAR(20) COLLATE utf8mb4_bin NOT NULL DEFAULT 'enquiry' CHECK (kind IN ('enquiry', 'request')),
  subject      VARCHAR(255),
  name         VARCHAR(150),
  phone        VARCHAR(40),
  email        VARCHAR(190),
  course       VARCHAR(150),
  admission_no VARCHAR(40),
  student_id   BIGINT,
  body         MEDIUMTEXT,
  details      TEXT,
  status       VARCHAR(20) COLLATE utf8mb4_bin NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'open', 'replied', 'closed')),
  decision     VARCHAR(20) COLLATE utf8mb4_bin CHECK (decision IN ('done', 'declined')),
  outcome      TEXT,
  decided_at   DATETIME(3) NULL,
  decided_by   BIGINT,
  ip           VARCHAR(255),
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY messages_status_idx (status, created_at),
  CONSTRAINT messages_student_fk FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE SET NULL,
  CONSTRAINT messages_decided_by_fk FOREIGN KEY (decided_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payments (
  id             BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name           VARCHAR(150) NOT NULL,
  phone          VARCHAR(40),
  course         VARCHAR(150),
  purpose        VARCHAR(80) NOT NULL DEFAULT 'Other',
  amount         INT NOT NULL CHECK (amount > 0),
  reference      VARCHAR(60) COLLATE utf8mb4_bin,
  method         VARCHAR(20) COLLATE utf8mb4_bin NOT NULL DEFAULT 'M-Pesa' CHECK (method IN ('M-Pesa', 'Cash', 'Bank')),
  status         VARCHAR(20) COLLATE utf8mb4_bin NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'rejected')),
  -- one M-Pesa code can only count once (rejected entries do not block a correct resubmission)
  reference_key  VARCHAR(60) COLLATE utf8mb4_bin GENERATED ALWAYS AS (CASE WHEN status <> 'rejected' THEN UPPER(reference) END) STORED,
  application_id BIGINT,
  student_id     BIGINT,
  verified_by    BIGINT,
  verified_at    DATETIME(3) NULL,
  note           VARCHAR(500),
  source         VARCHAR(20) COLLATE utf8mb4_bin NOT NULL DEFAULT 'website' CHECK (source IN ('website', 'portal', 'staff', 'mpesa')),
  ip             VARCHAR(255),
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY payments_reference_key (reference_key),
  KEY payments_status_idx (status, created_at),
  CONSTRAINT payments_verified_check CHECK (status = 'pending' OR verified_at IS NOT NULL),
  CONSTRAINT payments_application_fk FOREIGN KEY (application_id) REFERENCES applications (id) ON DELETE SET NULL,
  CONSTRAINT payments_student_fk FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE SET NULL,
  CONSTRAINT payments_verified_by_fk FOREIGN KEY (verified_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Money paid back to a student. Only course fees are refunded; the registration fee is not refundable.
CREATE TABLE IF NOT EXISTS refunds (
  id            BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  student_id    BIGINT NOT NULL,
  amount        INT NOT NULL CHECK (amount > 0),
  method        VARCHAR(20) COLLATE utf8mb4_bin NOT NULL DEFAULT 'M-Pesa' CHECK (method IN ('M-Pesa', 'Cash', 'Bank')),
  reference     VARCHAR(60) COLLATE utf8mb4_bin,
  reference_key VARCHAR(60) COLLATE utf8mb4_bin GENERATED ALWAYS AS (UPPER(reference)) STORED,
  reason        VARCHAR(500),
  request_id    BIGINT,
  created_by    BIGINT,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY refunds_reference_key (reference_key),
  CONSTRAINT refunds_student_fk FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE CASCADE,
  CONSTRAINT refunds_request_fk FOREIGN KEY (request_id) REFERENCES messages (id) ON DELETE SET NULL,
  CONSTRAINT refunds_created_by_fk FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- M-Pesa prompts (STK Push) sent to a student's phone, and what Safaricom answered.
CREATE TABLE IF NOT EXISTS mpesa_requests (
  id                  BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  student_id          BIGINT,
  phone               VARCHAR(40) NOT NULL,
  amount              INT NOT NULL CHECK (amount > 0),
  purpose             VARCHAR(80) NOT NULL DEFAULT 'Monthly instalment',
  checkout_request_id VARCHAR(190) COLLATE utf8mb4_bin UNIQUE,
  merchant_request_id VARCHAR(190) COLLATE utf8mb4_bin,
  status              VARCHAR(20) COLLATE utf8mb4_bin NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'paid', 'failed')),
  result_desc         VARCHAR(255),
  receipt             VARCHAR(60) COLLATE utf8mb4_bin,
  payment_id          BIGINT,
  created_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY mpesa_requests_student (student_id, created_at),
  CONSTRAINT mpesa_requests_student_fk FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE SET NULL,
  CONSTRAINT mpesa_requests_payment_fk FOREIGN KEY (payment_id) REFERENCES payments (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Uploaded files (ID copies, certificates, photos). The file itself is stored outside the web folder;
-- only staff and the student it belongs to can open it. Every row belongs to an application, a student or both
-- (the app sees to that: MySQL does not allow a CHECK on columns that ON DELETE rules change).
CREATE TABLE IF NOT EXISTS documents (
  id             BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  application_id BIGINT,
  student_id     BIGINT,
  kind           VARCHAR(20) COLLATE utf8mb4_bin NOT NULL CHECK (kind IN ('id', 'certificate', 'photo', 'medical', 'other')),
  label          VARCHAR(120),
  original_name  VARCHAR(190) NOT NULL,
  stored_name    VARCHAR(80) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  mime           VARCHAR(40) COLLATE utf8mb4_bin NOT NULL CHECK (mime IN ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes     INT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  sha256         VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  uploaded_by    BIGINT,
  by_student     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT documents_application_fk FOREIGN KEY (application_id) REFERENCES applications (id) ON DELETE CASCADE,
  CONSTRAINT documents_student_fk FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE CASCADE,
  CONSTRAINT documents_uploaded_by_fk FOREIGN KEY (uploaded_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS activity (
  id         BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  entity     VARCHAR(20) COLLATE utf8mb4_bin NOT NULL CHECK (entity IN ('application', 'message', 'student')),
  entity_id  BIGINT NOT NULL,
  user_id    BIGINT,
  kind       VARCHAR(20) COLLATE utf8mb4_bin NOT NULL CHECK (kind IN ('note', 'reply', 'status', 'payment')),
  channel    VARCHAR(20),
  subject    VARCHAR(500),
  body       MEDIUMTEXT,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY activity_entity_idx (entity, entity_id, id),
  CONSTRAINT activity_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS templates (
  id         BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name       VARCHAR(120) NOT NULL UNIQUE,
  subject    VARCHAR(255),
  body       MEDIUMTEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit (
  id         BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id    BIGINT,
  who        VARCHAR(190),
  action     VARCHAR(80) NOT NULL,
  detail     VARCHAR(500),
  ip         VARCHAR(255),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY audit_created_idx (created_at),
  CONSTRAINT audit_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  id         VARCHAR(64) COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
  kind       VARCHAR(20) COLLATE utf8mb4_bin NOT NULL CHECK (kind IN ('staff', 'student')),
  user_id    BIGINT,
  data       MEDIUMTEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  KEY sessions_user_idx (kind, user_id),
  KEY sessions_expires_idx (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hits (
  id         BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  bucket     VARCHAR(255) COLLATE utf8mb4_bin NOT NULL,
  created_at BIGINT NOT NULL,
  KEY hits_bucket_idx (bucket, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS trainers (
  id           BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name         VARCHAR(120) NOT NULL,
  title        VARCHAR(120),
  phone        VARCHAR(40),
  email        VARCHAR(190),
  courses      VARCHAR(500),
  bio          TEXT,
  photo        VARCHAR(80),
  show_on_site BOOLEAN NOT NULL DEFAULT TRUE,
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order   INT NOT NULL DEFAULT 99,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What is assessed in each course. Weights decide how much each counts towards the final mark.
CREATE TABLE IF NOT EXISTS assessments (
  id         BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  course     VARCHAR(150) NOT NULL,
  name       VARCHAR(150) NOT NULL,
  kind       VARCHAR(20) COLLATE utf8mb4_bin NOT NULL DEFAULT 'practical' CHECK (kind IN ('practical', 'theory')),
  max_score  INT NOT NULL DEFAULT 100 CHECK (max_score > 0 AND max_score <= 1000),
  weight     INT NOT NULL DEFAULT 10 CHECK (weight > 0 AND weight <= 100),
  sort_order INT NOT NULL DEFAULT 99,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS marks (
  assessment_id BIGINT NOT NULL,
  student_id    BIGINT NOT NULL,
  score         DECIMAL(6,1) NOT NULL CHECK (score >= 0),
  entered_by    BIGINT,
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (assessment_id, student_id),
  CONSTRAINT marks_assessment_fk FOREIGN KEY (assessment_id) REFERENCES assessments (id) ON DELETE CASCADE,
  CONSTRAINT marks_student_fk FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE CASCADE,
  CONSTRAINT marks_entered_by_fk FOREIGN KEY (entered_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- News and events, and gallery photos, shown on the website.
CREATE TABLE IF NOT EXISTS posts (
  id         BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind       VARCHAR(20) COLLATE utf8mb4_bin NOT NULL DEFAULT 'news' CHECK (kind IN ('news', 'event')),
  title      VARCHAR(190) NOT NULL,
  body       TEXT,
  event_date DATE,
  location   VARCHAR(190),
  published  BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS gallery (
  id          BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  category    VARCHAR(60) NOT NULL DEFAULT 'Events',
  caption     VARCHAR(190),
  stored_name VARCHAR(80) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  mime        VARCHAR(40) COLLATE utf8mb4_bin NOT NULL CHECK (mime IN ('image/jpeg', 'image/png')),
  published   BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order  INT NOT NULL DEFAULT 99,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Website visit counts: one row per day, page and kind of source. Totals only, nothing about the visitor.
CREATE TABLE IF NOT EXISTS page_views (
  day    DATE NOT NULL,
  page   VARCHAR(80) COLLATE utf8mb4_bin NOT NULL,
  source VARCHAR(40) COLLATE utf8mb4_bin NOT NULL,
  views  INT NOT NULL DEFAULT 0 CHECK (views >= 0),
  PRIMARY KEY (day, page, source)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
