-- Emails read from the school inbox. Each one becomes a row in messages; this table remembers which emails were
-- already brought in, so none is added twice, even after staff delete the message.
CREATE TABLE IF NOT EXISTS inbox_emails (
  id          CHAR(64) COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
  message_id  BIGINT UNIQUE,
  header_id   VARCHAR(500),
  files       TEXT,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT inbox_emails_message_fk FOREIGN KEY (message_id) REFERENCES messages (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- How far the inbox has been read, and how the last check went. One row for each inbox.
CREATE TABLE IF NOT EXISTS inbox_state (
  mailbox      VARCHAR(190) NOT NULL PRIMARY KEY,
  uid_validity VARCHAR(40),
  last_uid     BIGINT NOT NULL DEFAULT 0,
  checked_at   DATETIME(3) NULL,
  error        VARCHAR(500)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
