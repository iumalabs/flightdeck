-- One Telegram chat per project (issue #169). The bot token is a Worker secret, never stored here.
-- window_started_at/window_count cap how many issue alerts a project sends per window.
CREATE TABLE telegram_chats (
  project_id INTEGER PRIMARY KEY REFERENCES projects(id),
  chat_id TEXT NOT NULL,
  title TEXT NOT NULL,
  window_started_at TEXT NOT NULL DEFAULT (datetime('now')),
  window_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
