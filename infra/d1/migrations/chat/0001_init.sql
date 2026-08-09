-- chat-service (#17) DRAFT — NOT frozen (9-C: Durable Objects vs storage undecided).
-- Kept as an independent file, outside the frozen lint set until 9-C lands.
CREATE TABLE chat_channels (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE chat_channel_members (
  channel_id TEXT NOT NULL REFERENCES chat_channels(id),
  user_id    TEXT NOT NULL,
  joined_at  TEXT NOT NULL,
  PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE chat_messages (
  id         TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES chat_channels(id),
  author_id  TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_chat_messages_channel ON chat_messages(channel_id, created_at);

CREATE TABLE chat_reactions (
  message_id TEXT NOT NULL REFERENCES chat_messages(id),
  user_id    TEXT NOT NULL,
  emoji      TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id, emoji)
);

CREATE TABLE chat_read_states (
  channel_id      TEXT NOT NULL REFERENCES chat_channels(id),
  user_id         TEXT NOT NULL,
  last_read_at    TEXT NOT NULL,
  PRIMARY KEY (channel_id, user_id)
);
