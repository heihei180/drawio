CREATE TABLE IF NOT EXISTS users (
	id            TEXT PRIMARY KEY,
	username      TEXT NOT NULL UNIQUE,
	password_hash TEXT NOT NULL,
	role          TEXT NOT NULL DEFAULT 'user',
	created_at    TEXT NOT NULL,
	updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
	token_hash  TEXT PRIMARY KEY,
	user_id     TEXT NOT NULL,
	expires_at  TEXT NOT NULL,
	created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);

-- Default administrator account (username: admin, password: admin123456)
-- Password hash: PBKDF2-SHA256, 100000 iterations, 32-byte derived key.
INSERT OR IGNORE INTO users (id, username, password_hash, role, created_at, updated_at)
VALUES (
	'c9fe3b23-1abe-4cda-966d-7e140be92626',
	'admin',
	'pbkdf2_sha256$100000$92a31ed782ce0d4038cb031ab6fc75f8$9f2497b171fbfa2057c9cd8154fee2248bd0c343f1c68b8651d78825a3a8858e',
	'admin',
	'2026-12-29T00:00:00.000Z',
	'2026-12-29T00:00:00.000Z'
);
