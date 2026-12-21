-- Each student keeps the payment plan, monthly amount and start date they joined on,
-- so later changes to a course's fees never change what an enrolled student owes.
ALTER TABLE students
  ADD COLUMN payment_plan text NOT NULL DEFAULT 'monthly' CHECK (payment_plan IN ('monthly', 'full')),
  ADD COLUMN monthly_fee  integer CHECK (monthly_fee > 0),
  ADD COLUMN fees_start   date;

UPDATE students s SET payment_plan = 'full'
  FROM applications a WHERE a.id = s.application_id AND a.payment_plan ILIKE '%full%';
UPDATE students s SET monthly_fee = c.monthly_fee
  FROM courses c WHERE c.name = s.course AND c.monthly_fee > 0;
UPDATE students s SET fees_start = COALESCE((SELECT i.starts_on FROM intakes i WHERE i.name = s.intake), s.created_at::date);

-- M-Pesa prompts (STK Push) sent to a student's phone, and what Safaricom answered.
CREATE TABLE mpesa_requests (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  student_id          bigint REFERENCES students(id) ON DELETE SET NULL,
  phone               text    NOT NULL,
  amount              integer NOT NULL CHECK (amount > 0),
  purpose             text    NOT NULL DEFAULT 'Monthly instalment',
  checkout_request_id text    UNIQUE,
  merchant_request_id text,
  status              text    NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'paid', 'failed')),
  result_desc         text,
  receipt             text,
  payment_id          bigint REFERENCES payments(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mpesa_requests_student ON mpesa_requests (student_id, created_at DESC);
