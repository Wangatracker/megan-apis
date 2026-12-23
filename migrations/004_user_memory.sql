CREATE TABLE IF NOT EXISTS user_memory (
  uid TEXT NOT NULL,
  memory_key TEXT NOT NULL,
  memory_value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (uid, memory_key)
);
