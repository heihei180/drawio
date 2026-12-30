'use strict';

const crypto = require('crypto');
const { promisify } = require('util');
const pool = require('./db');

const pbkdf2 = promisify(crypto.pbkdf2);

const SESSION_COOKIE = 'drawio_session';
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const PBKDF2_ITERATIONS = 100000;
const PBKDF2_KEYLEN = 32;
const PBKDF2_PREFIX = 'pbkdf2_sha256';
const MIN_PASSWORD_LENGTH = 6;
const MAX_PASSWORD_LENGTH = 128;

class HttpError extends Error {
	constructor(status, code, message, extra) {
		super(message);
		this.status = status;
		this.code = code;
		this.extra = extra || null;
	}
}

async function hashPassword(password) {
	const saltHex = crypto.randomBytes(16).toString('hex');
	const derived = await pbkdf2(password, Buffer.from(saltHex, 'hex'), PBKDF2_ITERATIONS, PBKDF2_KEYLEN, 'sha256');
	return PBKDF2_PREFIX + '$' + PBKDF2_ITERATIONS + '$' + saltHex + '$' + derived.toString('hex');
}

async function verifyPassword(password, stored) {
	if (typeof stored !== 'string') {
		return false;
	}
	const parts = stored.split('$');

	if (parts.length !== 4 || parts[0] !== PBKDF2_PREFIX) {
		return false;
	}

	const iterations = parseInt(parts[1], 10);

	if (!Number.isFinite(iterations) || iterations < 1) {
		return false;
	}

	try {
		const keylen = Math.floor(parts[3].length / 2);
		const derived = await pbkdf2(password, Buffer.from(parts[2], 'hex'), iterations, keylen, 'sha256');
		const a = Buffer.from(derived.toString('hex'), 'utf8');
		const b = Buffer.from(parts[3], 'utf8');
		return a.length === b.length && crypto.timingSafeEqual(a, b);
	} catch (e) {
		return false;
	}
}

function sha256Hex(text) {
	return crypto.createHash('sha256').update(text).digest('hex');
}

function parseCookies(header) {
	const result = {};
	if (typeof header !== 'string') {
		return result;
	}
	header.split(';').forEach(function(part) {
		const idx = part.indexOf('=');
		if (idx > 0) {
			const key = part.substring(0, idx).trim();
			try {
				result[key] = decodeURIComponent(part.substring(idx + 1).trim());
			} catch (e) {
				result[key] = part.substring(idx + 1).trim();
			}
		}
	});
	return result;
}

function sessionCookie(token, req, maxAgeSeconds) {
	const proto = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
	const secure = req.secure || proto === 'https';
	return SESSION_COOKIE + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAgeSeconds +
		(secure ? '; Secure' : '');
}

async function createSession(userId) {
	const token = crypto.randomBytes(32).toString('hex');
	const tokenHash = sha256Hex(token);
	const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);
	await pool.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
		[tokenHash, userId, expiresAt]);
	return token;
}

async function getCurrentUser(req) {
	const cookies = parseCookies(req.headers.cookie || '');
	const token = cookies[SESSION_COOKIE];

	if (!token) {
		return null;
	}

	const tokenHash = sha256Hex(token);
	const [rows] = await pool.query(
		'SELECT s.user_id, s.expires_at, u.username, u.role, u.disabled ' +
		'FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?',
		[tokenHash]
	);

	if (rows.length === 0) {
		return null;
	}

	const row = rows[0];

	if (new Date(row.expires_at).getTime() <= Date.now() || Number(row.disabled) !== 0) {
		await pool.query('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
		return null;
	}

	return { id: row.user_id, username: row.username, role: row.role, tokenHash: tokenHash };
}

async function requireAuth(req, res, next) {
	try {
		const user = await getCurrentUser(req);

		if (!user) {
			return res.status(401).json({ code: 'unauthorized', message: '请先登录' });
		}

		req.user = user;
		next();
	} catch (e) {
		next(e);
	}
}

function requireAdmin(req, res, next) {
	if (!req.user || req.user.role !== 'admin') {
		return res.status(403).json({ code: 'forbidden', message: '需要管理员权限' });
	}
	next();
}

function validateUsername(name) {
	const username = (typeof name === 'string') ? name.trim() : '';

	if (username.length < 2 || username.length > 32 || /\s/.test(username)) {
		throw new HttpError(400, 'invalid_username', '用户名需为 2-32 位且不含空白字符');
	}

	return username;
}

function validatePassword(password) {
	if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
		throw new HttpError(400, 'weak_password', '密码至少需要 ' + MIN_PASSWORD_LENGTH + ' 位');
	}
	if (password.length > MAX_PASSWORD_LENGTH) {
		throw new HttpError(400, 'bad_request', '密码过长');
	}

	return password;
}

function userMeta(row) {
	return {
		id: row.id,
		username: row.username,
		role: row.role,
		disabled: !!Number(row.disabled),
		createdAt: row.created_at,
		updatedAt: row.updated_at
	};
}

module.exports = {
	HttpError: HttpError,
	SESSION_TTL_SECONDS: SESSION_TTL_SECONDS,
	hashPassword: hashPassword,
	verifyPassword: verifyPassword,
	sha256Hex: sha256Hex,
	parseCookies: parseCookies,
	sessionCookie: sessionCookie,
	createSession: createSession,
	getCurrentUser: getCurrentUser,
	requireAuth: requireAuth,
	requireAdmin: requireAdmin,
	validateUsername: validateUsername,
	validatePassword: validatePassword,
	userMeta: userMeta,
	SESSION_COOKIE: SESSION_COOKIE
};
