'use strict';

const express = require('express');
const crypto = require('crypto');
const pool = require('../db');
const auth = require('../auth');

const router = express.Router();

const USER_COLUMNS = 'id, username, role, disabled, created_at, updated_at';

// All user management endpoints require a logged-in administrator
router.use(auth.requireAuth, auth.requireAdmin);

async function countEnabledAdmins() {
	const [rows] = await pool.query("SELECT COUNT(*) AS total FROM users WHERE role = 'admin' AND disabled = 0");
	return Number(rows[0].total);
}

// GET /api/users
router.get('/', async function(req, res, next) {
	try {
		const [rows] = await pool.query('SELECT ' + USER_COLUMNS + ' FROM users ORDER BY created_at ASC');
		res.json({ users: rows.map(auth.userMeta) });
	} catch (e) {
		next(e);
	}
});

// POST /api/users {username, password, role?}
router.post('/', async function(req, res, next) {
	try {
		const body = req.body || {};
		const username = auth.validateUsername(body.username);
		const password = auth.validatePassword(body.password);
		const role = (body.role === 'admin') ? 'admin' : 'user';

		const [exists] = await pool.query('SELECT id FROM users WHERE username = ?', [username]);

		if (exists.length > 0) {
			throw new auth.HttpError(409, 'username_exists', '用户名已存在');
		}

		const id = crypto.randomUUID();
		const hash = await auth.hashPassword(password);
		await pool.query(
			'INSERT INTO users (id, username, password_hash, role, disabled) VALUES (?, ?, ?, ?, 0)',
			[id, username, hash, role]
		);
		const [rows] = await pool.query('SELECT ' + USER_COLUMNS + ' FROM users WHERE id = ?', [id]);
		res.status(201).json({ user: auth.userMeta(rows[0]) });
	} catch (e) {
		next(e);
	}
});

// PATCH /api/users/:id {disabled?, password?, role?}
router.patch('/:id', async function(req, res, next) {
	try {
		const id = req.params.id;
		const actor = req.user;
		const body = req.body || {};
		const [targetRows] = await pool.query('SELECT ' + USER_COLUMNS + ' FROM users WHERE id = ?', [id]);

		if (targetRows.length === 0) {
			throw new auth.HttpError(404, 'not_found', '用户不存在');
		}

		const target = targetRows[0];
		const sets = [];
		const params = [];
		let disableTarget = false;
		let resetPassword = false;

		if (body.disabled !== undefined) {
			const disabled = body.disabled === true;

			if (disabled && target.id === actor.id) {
				throw new auth.HttpError(400, 'cannot_disable_self', '不能禁用自己的账号');
			}
			if (disabled && Number(target.disabled) === 0 && target.role === 'admin' &&
				(await countEnabledAdmins()) <= 1) {
				throw new auth.HttpError(400, 'last_admin', '至少保留一个可用的管理员');
			}

			sets.push('disabled = ?');
			params.push(disabled ? 1 : 0);
			disableTarget = disabled;
		}

		if (body.role !== undefined) {
			if (body.role !== 'admin' && body.role !== 'user') {
				throw new auth.HttpError(400, 'bad_request', '无效的角色');
			}
			if (target.id === actor.id && body.role !== target.role) {
				throw new auth.HttpError(400, 'cannot_change_own_role', '不能修改自己的角色');
			}
			if (target.role === 'admin' && body.role !== 'admin' && Number(target.disabled) === 0 &&
				(await countEnabledAdmins()) <= 1) {
				throw new auth.HttpError(400, 'last_admin', '至少保留一个可用的管理员');
			}

			sets.push('role = ?');
			params.push(body.role);
		}

		if (body.password !== undefined) {
			const password = auth.validatePassword(body.password);
			sets.push('password_hash = ?');
			params.push(await auth.hashPassword(password));
			resetPassword = true;
		}

		if (sets.length === 0) {
			throw new auth.HttpError(400, 'bad_request', '没有需要更新的字段');
		}

		params.push(id);
		await pool.query('UPDATE users SET ' + sets.join(', ') + ' WHERE id = ?', params);

		if (disableTarget || resetPassword) {
			// Force logout after disabling or resetting the password
			await pool.query('DELETE FROM sessions WHERE user_id = ?', [id]);
		}

		const [updatedRows] = await pool.query('SELECT ' + USER_COLUMNS + ' FROM users WHERE id = ?', [id]);
		res.json({ user: auth.userMeta(updatedRows[0]) });
	} catch (e) {
		next(e);
	}
});

module.exports = router;
