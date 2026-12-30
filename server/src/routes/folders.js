'use strict';

const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const auth = require('../auth');
const folderUtil = require('../folder-util');

const router = express.Router();

router.use(auth.requireAuth);

const MAX_NAME_LENGTH = 100;

// Folder metadata with itemCount = number of active child folders + active diagrams
const FOLDER_COLUMNS = 'f.id, f.name, f.parent_id, f.created_at, f.updated_at, ' +
	'((SELECT COUNT(*) FROM folder c WHERE c.parent_id = f.id AND c.owner_id = f.owner_id AND c.deleted_at IS NULL) + ' +
	'(SELECT COUNT(*) FROM diagram d WHERE d.folder_id = f.id AND d.owner_id = f.owner_id AND d.deleted_at IS NULL)) AS itemCount';

function bad(status, code, message) {
	const err = new Error(message);
	err.status = status;
	err.code = code;
	return err;
}

function normalizeName(name, fallback) {
	let result = (typeof name === 'string') ? name.trim() : '';

	if (result.length === 0) {
		result = fallback;
	}
	if (result.length > MAX_NAME_LENGTH) {
		result = result.substring(0, MAX_NAME_LENGTH);
	}

	return result;
}

function toMeta(row) {
	return {
		id: row.id,
		name: row.name,
		parentId: row.parent_id || null,
		itemCount: Number(row.itemCount || 0),
		createdAt: row.created_at,
		updatedAt: row.updated_at
	};
}

// GET /api/folders?parentId=root|<uuid>
router.get('/', async function(req, res, next) {
	try {
		const parentParam = (typeof req.query.parentId === 'string') ? req.query.parentId.trim() : 'root';
		const where = ['f.owner_id = ?', 'f.deleted_at IS NULL'];
		const params = [req.user.id];

		if (parentParam === 'root' || parentParam === '') {
			where.push('f.parent_id IS NULL');
		} else {
			const [parents] = await pool.query(
				'SELECT id FROM folder WHERE id = ? AND owner_id = ? AND deleted_at IS NULL',
				[parentParam, req.user.id]
			);

			if (parents.length === 0) {
				throw bad(404, 'not_found', '文件夹不存在或已被删除');
			}

			where.push('f.parent_id = ?');
			params.push(parentParam);
		}

		const [rows] = await pool.query(
			'SELECT ' + FOLDER_COLUMNS + ' FROM folder f WHERE ' + where.join(' AND ') +
			' ORDER BY f.updated_at DESC, f.created_at DESC',
			params
		);

		res.json({ folders: rows.map(toMeta) });
	} catch (e) {
		next(e);
	}
});

// GET /api/folders/:id - folder info plus breadcrumb path (root-most first, includes itself)
router.get('/:id', async function(req, res, next) {
	try {
		const [rows] = await pool.query(
			'SELECT ' + FOLDER_COLUMNS + ' FROM folder f WHERE f.id = ? AND f.owner_id = ? AND f.deleted_at IS NULL',
			[req.params.id, req.user.id]
		);

		if (rows.length === 0) {
			throw bad(404, 'not_found', '文件夹不存在或已被删除');
		}

		const folder = rows[0];
		const path = [{ id: folder.id, name: folder.name }];
		let parentId = folder.parent_id;
		let guard = 0;

		while (parentId != null && guard < 100) {
			const [parents] = await pool.query(
				'SELECT id, name, parent_id FROM folder WHERE id = ? AND owner_id = ? AND deleted_at IS NULL',
				[parentId, req.user.id]
			);

			if (parents.length === 0) {
				break;
			}

			path.unshift({ id: parents[0].id, name: parents[0].name });
			parentId = parents[0].parent_id;
			guard++;
		}

		res.json({ folder: toMeta(folder), path: path });
	} catch (e) {
		next(e);
	}
});

// POST /api/folders {name, parentId?}
router.post('/', async function(req, res, next) {
	try {
		const body = req.body || {};
		const name = normalizeName(body.name, '新建文件夹');
		const parentId = (body.parentId != null && body.parentId !== '') ? String(body.parentId) : null;

		if (parentId !== null) {
			await folderUtil.assertFolderOwned(req.user.id, parentId);
		}

		const id = crypto.randomUUID();
		await pool.query(
			'INSERT INTO folder (id, name, parent_id, owner_id) VALUES (?, ?, ?, ?)',
			[id, name, parentId, req.user.id]
		);
		const [rows] = await pool.query('SELECT ' + FOLDER_COLUMNS + ' FROM folder f WHERE f.id = ?', [id]);

		res.status(201).json(toMeta(rows[0]));
	} catch (e) {
		next(e);
	}
});

// PATCH /api/folders/:id {name?, parentId?}
router.patch('/:id', async function(req, res, next) {
	try {
		const id = req.params.id;
		const body = req.body || {};
		const [rows] = await pool.query(
			'SELECT id, name, parent_id FROM folder WHERE id = ? AND owner_id = ? AND deleted_at IS NULL',
			[id, req.user.id]
		);

		if (rows.length === 0) {
			throw bad(404, 'not_found', '文件夹不存在或已被删除');
		}

		const current = rows[0];
		const sets = [];
		const params = [];

		if (body.name != null) {
			sets.push('name = ?');
			params.push(normalizeName(body.name, current.name));
		}

		if (body.parentId !== undefined) {
			const newParent = (body.parentId === null || body.parentId === '') ? null : String(body.parentId);

			if (newParent !== null) {
				await folderUtil.assertFolderOwned(req.user.id, newParent);

				// Reject moving into itself or one of its descendants
				let cursor = newParent;
				let guard = 0;

				while (cursor != null && guard < 100) {
					if (cursor === id) {
						throw bad(400, 'invalid_move', '不能把文件夹移动到它自己或其子文件夹中');
					}

					const [parents] = await pool.query(
						'SELECT parent_id FROM folder WHERE id = ? AND owner_id = ?', [cursor, req.user.id]
					);
					cursor = (parents.length > 0) ? parents[0].parent_id : null;
					guard++;
				}
			}

			sets.push('parent_id = ?');
			params.push(newParent);
		}

		if (sets.length === 0) {
			throw bad(400, 'bad_request', '没有需要更新的字段');
		}

		params.push(id, req.user.id);
		await pool.query('UPDATE folder SET ' + sets.join(', ') + ' WHERE id = ? AND owner_id = ?', params);
		const [updated] = await pool.query('SELECT ' + FOLDER_COLUMNS + ' FROM folder f WHERE f.id = ?', [id]);

		res.json(toMeta(updated[0]));
	} catch (e) {
		next(e);
	}
});

// DELETE /api/folders/:id - contents are moved to the parent folder
router.delete('/:id', async function(req, res, next) {
	try {
		const id = req.params.id;
		const [rows] = await pool.query(
			'SELECT id, parent_id FROM folder WHERE id = ? AND owner_id = ? AND deleted_at IS NULL',
			[id, req.user.id]
		);

		if (rows.length === 0) {
			throw bad(404, 'not_found', '文件夹不存在或已被删除');
		}

		const parentId = rows[0].parent_id || null;

		await pool.query(
			'UPDATE folder SET parent_id = ? WHERE parent_id = ? AND owner_id = ? AND deleted_at IS NULL',
			[parentId, id, req.user.id]
		);
		await pool.query(
			'UPDATE diagram SET folder_id = ? WHERE folder_id = ? AND owner_id = ?',
			[parentId, id, req.user.id]
		);
		await pool.query('DELETE FROM folder WHERE id = ? AND owner_id = ?', [id, req.user.id]);

		res.json({ ok: true });
	} catch (e) {
		next(e);
	}
});

module.exports = router;
