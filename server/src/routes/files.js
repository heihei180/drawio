'use strict';

const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const auth = require('../auth');
const folderUtil = require('../folder-util');

const router = express.Router();

// All file endpoints require a logged-in user; files are scoped by owner_id
router.use(auth.requireAuth);

const MAX_NAME_LENGTH = 255;
const MAX_XML_BYTES = 50 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;

const BLANK_XML = '<mxfile host="app.diagrams.net" agent="drawio-cloud" version="24.0.0" type="device">' +
	'<diagram id="page-1" name="Page-1">' +
	'<mxGraphModel dx="0" dy="0" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="850" pageHeight="1100" math="0" shadow="0">' +
	'<root><mxCell id="0"/><mxCell id="1" parent="0"/></root>' +
	'</mxGraphModel></diagram></mxfile>';

const META_COLUMNS = 'id, name, version, size, (thumbnail IS NOT NULL) AS hasThumbnail, created_at, updated_at';

function httpError(status, code, message) {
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
		version: row.version,
		size: row.size,
		hasThumbnail: !!Number(row.hasThumbnail),
		createdAt: row.created_at,
		updatedAt: row.updated_at
	};
}

function detectImageType(buf) {
	if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) {
		return 'image/png';
	}
	if (buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
		return 'image/jpeg';
	}
	if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
		return 'image/webp';
	}
	if (buf.length >= 1 && buf.toString('utf8', 0, Math.min(buf.length, 100)).trim().indexOf('<') === 0) {
		return 'image/svg+xml';
	}
	return 'image/png';
}

// GET /api/files?q=&trash=1&page=1&pageSize=50
router.get('/', async function(req, res, next) {
	try {
		const trash = req.query.trash === '1' || req.query.trash === 'true';
		const q = (typeof req.query.q === 'string') ? req.query.q.trim() : '';
		let page = parseInt(req.query.page, 10);
		let pageSize = parseInt(req.query.pageSize, 10);

		if (!Number.isFinite(page) || page < 1) {
			page = 1;
		}
		if (!Number.isFinite(pageSize) || pageSize < 1) {
			pageSize = 50;
		}
		if (pageSize > 200) {
			pageSize = 200;
		}

		const where = ['owner_id = ?', trash ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'];
		const params = [req.user.id];

		if (q.length > 0) {
			where.push("name LIKE ? ESCAPE '\\\\'");
			params.push('%' + q.replace(/[\\%_]/g, '\\$&') + '%');
		}

		// Folder filter applies to normal browsing only; search and trash span all folders.
		// folderId=root lists files without a folder, no folderId lists every file.
		if (q.length === 0 && !trash) {
			const folderParam = req.query.folderId;

			if (folderParam !== undefined && folderParam !== '') {
				if (folderParam === 'root') {
					where.push('folder_id IS NULL');
				} else {
					where.push('folder_id = ?');
					params.push(folderParam);
				}
			}
		}

		const whereSql = where.join(' AND ');
		const [countRows] = await pool.query('SELECT COUNT(*) AS total FROM diagram WHERE ' + whereSql, params);
		const [rows] = await pool.query(
			'SELECT ' + META_COLUMNS + ' FROM diagram WHERE ' + whereSql +
			' ORDER BY updated_at DESC, created_at DESC LIMIT ? OFFSET ?',
			params.concat([pageSize, (page - 1) * pageSize])
		);

		res.json({
			items: rows.map(toMeta),
			total: Number(countRows[0].total),
			page: page,
			pageSize: pageSize
		});
	} catch (e) {
		next(e);
	}
});

// POST /api/files {name, xml}
router.post('/', async function(req, res, next) {
	try {
		const body = req.body || {};
		const name = normalizeName(body.name, '未命名图表');
		const xml = (typeof body.xml === 'string' && body.xml.length > 0) ? body.xml : BLANK_XML;
		const bytes = Buffer.byteLength(xml, 'utf8');

		if (bytes > MAX_XML_BYTES) {
			throw httpError(413, 'too_large', '文件内容超过 50MB 限制');
		}

		const folderId = await folderUtil.assertFolderOwned(req.user.id, body.folderId);
		const id = crypto.randomUUID();
		await pool.query(
			'INSERT INTO diagram (id, name, xml, size, folder_id, owner_id) VALUES (?, ?, ?, ?, ?, ?)',
			[id, name, xml, bytes, folderId, req.user.id]
		);
		const [rows] = await pool.query('SELECT ' + META_COLUMNS + ' FROM diagram WHERE id = ?', [id]);

		res.status(201).json(toMeta(rows[0]));
	} catch (e) {
		next(e);
	}
});

// GET /api/files/:id
router.get('/:id', async function(req, res, next) {
	try {
		const [rows] = await pool.query(
			'SELECT id, name, xml, version, size, (thumbnail IS NOT NULL) AS hasThumbnail, created_at, updated_at ' +
			'FROM diagram WHERE id = ? AND owner_id = ? AND deleted_at IS NULL',
			[req.params.id, req.user.id]
		);

		if (rows.length === 0) {
			throw httpError(404, 'not_found', '文件不存在或已被删除');
		}

		const row = rows[0];
		res.json({
			id: row.id,
			name: row.name,
			xml: row.xml,
			version: row.version,
			size: row.size,
			hasThumbnail: !!Number(row.hasThumbnail),
			createdAt: row.created_at,
			updatedAt: row.updated_at
		});
	} catch (e) {
		next(e);
	}
});

// PUT /api/files/:id {xml, name?, version, overwrite?}
router.put('/:id', async function(req, res, next) {
	try {
		const id = req.params.id;
		const ownerId = req.user.id;
		const body = req.body || {};

		if (typeof body.xml !== 'string') {
			throw httpError(400, 'bad_request', '缺少 xml 内容');
		}

		const bytes = Buffer.byteLength(body.xml, 'utf8');

		if (bytes > MAX_XML_BYTES) {
			throw httpError(413, 'too_large', '文件内容超过 50MB 限制');
		}

		const [rows] = await pool.query(
			'SELECT id, name, version, deleted_at FROM diagram WHERE id = ? AND owner_id = ?',
			[id, ownerId]
		);

		if (rows.length === 0 || rows[0].deleted_at != null) {
			throw httpError(404, 'not_found', '文件不存在或已被删除');
		}

		const current = rows[0];
		const baseVersion = (body.version == null) ? null : parseInt(body.version, 10);
		const overwrite = body.overwrite === true;

		if (!overwrite && baseVersion !== current.version) {
			const err = httpError(409, 'conflict', '文件在其他位置已被修改');
			err.version = current.version;
			throw err;
		}

		const name = (body.name != null) ? normalizeName(body.name, current.name) : current.name;
		await pool.query(
			'UPDATE diagram SET name = ?, xml = ?, size = ?, version = version + 1 WHERE id = ? AND owner_id = ?',
			[name, body.xml, bytes, id, ownerId]
		);
		const [updated] = await pool.query(
			'SELECT ' + META_COLUMNS + ' FROM diagram WHERE id = ? AND owner_id = ?', [id, ownerId]
		);

		res.json(toMeta(updated[0]));
	} catch (e) {
		next(e);
	}
});

// PATCH /api/files/:id {name?, folderId?}
router.patch('/:id', async function(req, res, next) {
	try {
		const id = req.params.id;
		const ownerId = req.user.id;
		const body = req.body || {};
		const [rows] = await pool.query(
			'SELECT id, name, version, deleted_at FROM diagram WHERE id = ? AND owner_id = ?',
			[id, ownerId]
		);

		if (rows.length === 0 || rows[0].deleted_at != null) {
			throw httpError(404, 'not_found', '文件不存在或已被删除');
		}

		const sets = [];
		const params = [];

		if (body.name != null) {
			sets.push('name = ?');
			params.push(normalizeName(body.name, rows[0].name));
		}
		if (body.folderId !== undefined) {
			const folderId = await folderUtil.assertFolderOwned(req.user.id, body.folderId);
			sets.push('folder_id = ?');
			params.push(folderId);
		}
		if (sets.length === 0) {
			throw httpError(400, 'bad_request', '没有需要更新的字段');
		}

		params.push(id, ownerId);
		await pool.query('UPDATE diagram SET ' + sets.join(', ') + ' WHERE id = ? AND owner_id = ?', params);
		const [updated] = await pool.query(
			'SELECT ' + META_COLUMNS + ' FROM diagram WHERE id = ? AND owner_id = ?', [id, ownerId]
		);

		res.json(toMeta(updated[0]));
	} catch (e) {
		next(e);
	}
});

// DELETE /api/files/:id?hard=1
router.delete('/:id', async function(req, res, next) {
	try {
		const id = req.params.id;
		const ownerId = req.user.id;
		const hard = req.query.hard === '1' || req.query.hard === 'true';
		const [result] = hard ?
			await pool.query('DELETE FROM diagram WHERE id = ? AND owner_id = ?', [id, ownerId]) :
			await pool.query('UPDATE diagram SET deleted_at = NOW() WHERE id = ? AND owner_id = ? AND deleted_at IS NULL', [id, ownerId]);

		if (result.affectedRows === 0) {
			throw httpError(404, 'not_found', '文件不存在');
		}

		res.json({ ok: true });
	} catch (e) {
		next(e);
	}
});

// POST /api/files/:id/restore
router.post('/:id/restore', async function(req, res, next) {
	try {
		const [result] = await pool.query(
			'UPDATE diagram SET deleted_at = NULL WHERE id = ? AND owner_id = ? AND deleted_at IS NOT NULL',
			[req.params.id, req.user.id]
		);

		if (result.affectedRows === 0) {
			throw httpError(404, 'not_found', '回收站中没有该文件');
		}

		res.json({ ok: true });
	} catch (e) {
		next(e);
	}
});

// PUT /api/files/:id/thumbnail (raw image body)
router.put('/:id/thumbnail',
	express.raw({ type: ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'], limit: '5mb' }),
	async function(req, res, next) {
		try {
			const buf = req.body;

			if (!Buffer.isBuffer(buf) || buf.length === 0) {
				throw httpError(400, 'bad_request', '缺少缩略图数据');
			}
			if (buf.length > MAX_THUMBNAIL_BYTES) {
				throw httpError(413, 'too_large', '缩略图超过 5MB 限制');
			}

			const [result] = await pool.query(
				'UPDATE diagram SET thumbnail = ?, updated_at = updated_at ' +
				'WHERE id = ? AND owner_id = ? AND deleted_at IS NULL',
				[buf, req.params.id, req.user.id]
			);

			if (result.affectedRows === 0) {
				throw httpError(404, 'not_found', '文件不存在');
			}

			res.json({ ok: true });
		} catch (e) {
			next(e);
		}
	}
);

// GET /api/files/:id/thumbnail
router.get('/:id/thumbnail', async function(req, res, next) {
	try {
		const [rows] = await pool.query(
			'SELECT thumbnail FROM diagram WHERE id = ? AND owner_id = ? AND deleted_at IS NULL',
			[req.params.id, req.user.id]
		);

		if (rows.length === 0 || rows[0].thumbnail == null) {
			throw httpError(404, 'not_found', '缩略图不存在');
		}

		const buf = rows[0].thumbnail;
		res.set('Content-Type', detectImageType(buf));
		res.set('Cache-Control', 'no-cache');
		res.send(buf);
	} catch (e) {
		next(e);
	}
});

module.exports = router;
