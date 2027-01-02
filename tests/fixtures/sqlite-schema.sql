-- Schema of the old SQLite database (as the live site had it before the move to PostgreSQL).
-- Used by tests/sqlite-import.test.js to build a small old-style database.
CREATE TABLE about_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE admin_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  username TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE attempt_answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  selected_index INTEGER,
  is_correct INTEGER NOT NULL
);
CREATE TABLE attempt_questions (
  attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  PRIMARY KEY (attempt_id, question_id)
);
CREATE TABLE attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  set_number INTEGER NOT NULL DEFAULT 1,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT,
  correct_count INTEGER,
  total_count INTEGER,
  score_pct REAL,
  passed INTEGER
, marking TEXT, marks INTEGER, max_marks INTEGER);
CREATE TABLE cart_order_items (
  cart_order_id INTEGER NOT NULL REFERENCES cart_orders(id) ON DELETE CASCADE,
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  price_paise INTEGER NOT NULL,
  PRIMARY KEY (cart_order_id, exam_id)
);
CREATE TABLE cart_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  gateway_order_id TEXT NOT NULL UNIQUE,
  gateway_payment_id TEXT,
  amount_paise INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'created',   -- created | paid | failed
  dev_mode INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT
);
CREATE TABLE chat_usage (
  day TEXT NOT NULL,              -- YYYY-MM-DD in India time
  who TEXT NOT NULL,              -- salted hash of the visitor ID or IP address, or 'site' for the total
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, who)
);
CREATE TABLE enrollments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  amount_paise INTEGER NOT NULL,
  gateway_order_id TEXT NOT NULL UNIQUE,
  gateway_payment_id TEXT,
  status TEXT NOT NULL DEFAULT 'created', -- created | paid | failed
  dev_mode INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT
);
CREATE TABLE exams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL,
  pass_pct INTEGER NOT NULL,
  color TEXT NOT NULL DEFAULT '#2dd4bf',
  short_label TEXT NOT NULL DEFAULT 'EX',
  price_inr_paise INTEGER NOT NULL DEFAULT 0
, active INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL DEFAULT 'seed', sections TEXT, marking TEXT, sets_unlocked INTEGER NOT NULL DEFAULT 0, audience TEXT NOT NULL DEFAULT 'professional');
CREATE TABLE otps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL DEFAULT 'login', -- 'login' | 'password_reset'
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE pending_registrations (
  id TEXT PRIMARY KEY,                 -- random, handed to the browser
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  mobile TEXT NOT NULL,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  email_code_hash TEXT NOT NULL,
  mobile_code_hash TEXT,               -- NULL when SMS is not set up on this server
  attempts INTEGER NOT NULL DEFAULT 0,
  email_sends INTEGER NOT NULL DEFAULT 1,
  mobile_sends INTEGER NOT NULL DEFAULT 1,
  last_email_sent_at INTEGER NOT NULL,
  last_mobile_sent_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL          -- ms since epoch
, account_type TEXT);
CREATE TABLE questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  set_number INTEGER NOT NULL DEFAULT 1,
  seq INTEGER NOT NULL,
  text TEXT NOT NULL,
  option_a TEXT NOT NULL,
  option_b TEXT NOT NULL,
  option_c TEXT NOT NULL,
  option_d TEXT NOT NULL,
  correct_index INTEGER NOT NULL
, active INTEGER NOT NULL DEFAULT 1, section TEXT, image_mime TEXT, image_data BLOB, explanation TEXT);
CREATE TABLE reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE settings (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  mobile TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
, is_admin INTEGER NOT NULL DEFAULT 0, token_version INTEGER NOT NULL DEFAULT 0, last_seen_at TEXT, account_type TEXT, email_verified INTEGER NOT NULL DEFAULT 1, mobile_verified INTEGER NOT NULL DEFAULT 0);
CREATE TABLE visit_daily (
  day TEXT PRIMARY KEY,           -- YYYY-MM-DD in India time
  visitors INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE visit_seen (
  day TEXT NOT NULL,
  visitor_hash TEXT NOT NULL,
  PRIMARY KEY (day, visitor_hash)
);
CREATE INDEX idx_attempts_user ON attempts(user_id);
CREATE INDEX idx_enrollments_exam ON enrollments(exam_id);
CREATE INDEX idx_enrollments_user ON enrollments(user_id);
CREATE INDEX idx_otps_user ON otps(user_id);
CREATE INDEX idx_questions_active ON questions(exam_id, set_number, active);
CREATE INDEX idx_questions_exam ON questions(exam_id);
CREATE INDEX idx_questions_exam_set ON questions(exam_id, set_number);
CREATE INDEX idx_reviews_status ON reviews(status, rating);
CREATE UNIQUE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_last_seen ON users(last_seen_at);
CREATE INDEX idx_users_mobile ON users(mobile);
