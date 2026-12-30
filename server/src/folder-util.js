'use strict';

const pool = require('./db');

/**
 * Returns folderId after verifying it belongs to owner and is not deleted,
 * or null when folderId is null/empty (root). Throws a 400 error otherwise.
 */
async function assertFolderOwned(ownerId, folderId) {
	if (folderId == null || folderId === '') {
		return null;
	}

	const [rows] = await pool.query(
		'SELECT id FROM folder WHERE id = ? AND owner_id = ? AND deleted_at IS NULL',
		[folderId, ownerId]
	);

	if (rows.length === 0) {
		const err = new Error('文件夹不存在或已被删除');
		err.status = 400;
		err.code = 'invalid_folder';
		throw err;
	}

	return folderId;
}

module.exports = { assertFolderOwned: assertFolderOwned };
