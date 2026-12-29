CREATE TABLE IF NOT EXISTS diagram (
	id          TEXT PRIMARY KEY,
	name        TEXT NOT NULL,
	xml         TEXT NOT NULL,
	thumbnail   BLOB,
	version     INTEGER NOT NULL DEFAULT 1,
	size        INTEGER NOT NULL DEFAULT 0,
	folder_id   TEXT,
	owner_id    TEXT,
	deleted_at  TEXT,
	created_at  TEXT NOT NULL,
	updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_diagram_deleted_updated ON diagram (deleted_at, updated_at);
CREATE INDEX IF NOT EXISTS idx_diagram_folder ON diagram (folder_id);
