'use strict';

const express = require('express');
const pool = require('../db');
const auth = require('../auth');

const router = express.Router();

router.post('/login', async function(req, res, next) {
	try {
		const body = req.body || {};
		const username = (typeof body.username === 'string') ? body.username.trim() : '';
		const password = (typeof body.password === 'string') ? body.password : '';

		if (username.length === 0 || password.length === 0) {
			throw new auth.HttpError(400, 'bad_request', '请输入用户名和密码');
		}

		const [rows] = await pool.query(
			'SELECT id, username, password_hash, role, disabled FROM users WHERE username = ?',
			[username]
		);
		const row = rows[0];
		const ok = row ? await auth.verifyPassword(password, row.password_hash) : false;

		if (!ok) {
			throw new auth.HttpError(401, 'invalid_credentials', '用户名或密码错误');
		}
		if (Number(row.disabled) !== 0) {
			throw new auth.HttpError(403, 'account_disabled', '账号已被禁用，请联系管理员');
		}

		const token = await auth.createSession(row.id);
		res.setHeader('Set-Cookie', auth.sessionCookie(token, req, auth.SESSION_TTL_SECONDS));
		res.json({ ok: true, user: { id: row.id, username: row.username, role: row.role } });
	} catch (e) {
		next(e);
	}
});

router.post('/logout', async function(req, res, next) {
	try {
		const cookies = auth.parseCookies(req.headers.cookie || '');
		const token = cookies[auth.SESSION_COOKIE];

		if (token) {
			await pool.query('DELETE FROM sessions WHERE token_hash = ?', [auth.sha256Hex(token)]);
		}

		res.setHeader('Set-Cookie', auth.sessionCookie('', req, 0));
		res.json({ ok: true });
	} catch (e) {
		next(e);
	}
});

router.get('/me', async function(req, res, next) {
	try {
		const user = await auth.getCurrentUser(req);

		if (!user) {
			throw new auth.HttpError(401, 'unauthorized', '未登录');
		}

		res.json({ user: { id: user.id, username: user.username, role: user.role } });
	} catch (e) {
		next(e);
	}
});

router.post('/change-password', auth.requireAuth, async function(req, res, next) {
	try {
		const body = req.body || {};
		const oldPassword = (typeof body.oldPassword === 'string') ? body.oldPassword : '';
		const newPassword = auth.validatePassword(body.newPassword);

		if (oldPassword.length === 0) {
			throw new auth.HttpError(400, 'bad_request', '请输入原密码');
		}

		const [rows] = await pool.query('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);

		if (rows.length === 0 || !(await auth.verifyPassword(oldPassword, rows[0].password_hash))) {
			throw new auth.HttpError(400, 'invalid_old_password', '原密码不正确');
		}

		const hash = await auth.hashPassword(newPassword);
		await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [hash, req.user.id]);
		// Log out other sessions, keep the current one
		await pool.query('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?',
			[req.user.id, req.user.tokenHash]);

		res.json({ ok: true });
	} catch (e) {
		next(e);
	}
});

module.exports = router;
