-- Website visit counts: one row per day, page and kind of source. Totals only, nothing about the visitor.
CREATE TABLE page_views (
  day    date    NOT NULL,
  page   text    NOT NULL,
  source text    NOT NULL,
  views  integer NOT NULL DEFAULT 0 CHECK (views >= 0),
  PRIMARY KEY (day, page, source)
);
