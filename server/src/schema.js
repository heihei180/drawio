'use strict';

const DATABASE = 'drawio';

const statements = [
	`CREATE TABLE IF NOT EXISTS diagram (
		id          CHAR(36) NOT NULL PRIMARY KEY,
		name        VARCHAR(255) NOT NULL,
		xml         LONGTEXT NOT NULL,
		thumbnail   MEDIUMBLOB NULL,
		version     INT NOT NULL DEFAULT 1,
		size        INT UNSIGNED NOT NULL DEFAULT 0,
		folder_id   CHAR(36) NULL,
		owner_id    CHAR(36) NULL,
		deleted_at  DATETIME NULL,
		created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
		updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		INDEX idx_deleted_updated (deleted_at, updated_at),
		INDEX idx_folder (folder_id),
		INDEX idx_owner_updated (owner_id, deleted_at, updated_at)
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

	`CREATE TABLE IF NOT EXISTS folder (
		id          CHAR(36) NOT NULL PRIMARY KEY,
		name        VARCHAR(255) NOT NULL,
		parent_id   CHAR(36) NULL,
		owner_id    CHAR(36) NOT NULL,
		deleted_at  DATETIME NULL,
		created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
		updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
		INDEX idx_folder_owner_parent (owner_id, parent_id, deleted_at)
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

	`CREATE TABLE IF NOT EXISTS users (
		id            CHAR(36) NOT NULL PRIMARY KEY,
		username      VARCHAR(32) NOT NULL UNIQUE,
		password_hash VARCHAR(255) NOT NULL,
		role          VARCHAR(16) NOT NULL DEFAULT 'user',
		disabled      TINYINT(1) NOT NULL DEFAULT 0,
		created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
		updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

	`CREATE TABLE IF NOT EXISTS sessions (
		token_hash  CHAR(64) NOT NULL PRIMARY KEY,
		user_id     CHAR(36) NOT NULL,
		expires_at  DATETIME NOT NULL,
		created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
		INDEX idx_sessions_user (user_id)
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

	// Default administrator account (username: admin, password: admin123456)
	// Password hash: PBKDF2-SHA256, 100000 iterations, 32-byte derived key.
	`INSERT IGNORE INTO users (id, username, password_hash, role, disabled, created_at, updated_at)
	VALUES (
		'c9fe3b23-1abe-4cda-966d-7e140be92626',
		'admin',
		'pbkdf2_sha256$100000$92a31ed782ce0d4038cb031ab6fc75f8$9f2497b171fbfa2057c9cd8154fee2248bd0c343f1c68b8651d78825a3a8858e',
		'admin',
		0,
		NOW(),
		NOW()
	)`
];

module.exports = { DATABASE: DATABASE, statements: statements };
