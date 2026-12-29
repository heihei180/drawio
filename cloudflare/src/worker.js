/**
 * drawio-cloud: Cloudflare Worker + D1 backend for the cloud storage channel
 * of the draw.io fork (CloudClient.js/CloudFile.js call /api/files).
 *
 * The same Worker also serves the static webapp (../src/main/webapp) through
 * the ASSETS binding, so frontend and API share one origin.
 *
 * Auth: users + sessions tables in D1, HttpOnly cookie "drawio_session",
 * PBKDF2-SHA256 password hashes. Every /api/files request is scoped to the
 * logged-in user (owner_id).
 */

const MAX_NAME_LENGTH = 255;
const MAX_XML_BYTES = 50 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;
const MAX_BODY_BYTES = 60 * 1024 * 1024;

const SESSION_COOKIE = 'drawio_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PBKDF2_ITERATIONS = 100000;
const PBKDF2_PREFIX = 'pbkdf2_sha256';

const BLANK_XML = '<mxfile host="app.diagrams.net" agent="drawio-cloud" version="24.0.0" type="device">' +
	'<diagram id="page-1" name="Page-1">' +
	'<mxGraphModel dx="0" dy="0" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="850" pageHeight="1100" math="0" shadow="0">' +
	'<root><mxCell id="0"/><mxCell id="1" parent="0"/></root>' +
	'</mxGraphModel></diagram></mxfile>';

const META_COLUMNS = 'id, name, version, size, (thumbnail IS NOT NULL) AS hasThumbnail, created_at, updated_at';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

class HttpError extends Error {
	constructor(status, code, message, extra) {
		super(message);
		this.status = status;
		this.code = code;
		this.extra = extra || null;
	}
}

function json(data, status, headers) {
	const h = {
		'Content-Type': 'application/json; charset=utf-8',
		'Cache-Control': 'no-store'
	};

	if (headers) {
		Object.assign(h, headers);
	}

	return new Response(JSON.stringify(data), { status: status || 200, headers: h });
}

function byteLength(str) {
	return encoder.encode(str).length;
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
		hasThumbnail: !!row.hasThumbnail,
		createdAt: row.created_at,
		updatedAt: row.updated_at
	};
}

function toUint8(value) {
	if (value == null) {
		return null;
	}
	if (value instanceof ArrayBuffer) {
		return new Uint8Array(value);
	}
	if (ArrayBuffer.isView(value)) {
		return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	}
	if (Array.isArray(value)) {
		return Uint8Array.from(value);
	}
	return null;
}

function detectImageType(buf) {
	if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) {
		return 'image/png';
	}
	if (buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
		return 'image/jpeg';
	}
	if (buf.length >= 12 &&
		decoder.decode(buf.subarray(0, 4)) === 'RIFF' &&
		decoder.decode(buf.subarray(8, 12)) === 'WEBP') {
		return 'image/webp';
	}
	if (buf.length >= 1) {
		const head = decoder.decode(buf.subarray(0, Math.min(buf.length, 100))).trim();
		if (head.startsWith('<')) {
			return 'image/svg+xml';
		}
	}
	return 'image/png';
}

async function readJson(request) {
	const declared = parseInt(request.headers.get('content-length') || '0', 10);

	if (declared > MAX_BODY_BYTES) {
		throw new HttpError(413, 'too_large', '请求内容过大');
	}

	const text = await request.text();

	if (text.length > MAX_BODY_BYTES) {
		throw new HttpError(413, 'too_large', '请求内容过大');
	}

	try {
		return (text.length > 0) ? JSON.parse(text) : {};
	}
	catch (e) {
		throw new HttpError(400, 'bad_request', '无效的 JSON 请求体');
	}
}

/* ---------- auth helpers ---------- */

function bytesToHex(bytes) {
	let out = '';
	for (let i = 0; i < bytes.length; i++) {
		out += bytes[i].toString(16).padStart(2, '0');
	}
	return out;
}

function hexToBytes(hex) {
	const bytes = new Uint8Array(hex.length / 2);
	for (let i = 0; i < bytes.length; i++) {
		bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
	}
	return bytes;
}

function randomHex(size) {
	const bytes = new Uint8Array(size);
	crypto.getRandomValues(bytes);
	return bytesToHex(bytes);
}

function constantTimeEqual(a, b) {
	if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
		return false;
	}
	let diff = 0;
	for (let i = 0; i < a.length; i++) {
		diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	}
	return diff === 0;
}

async function sha256Hex(text) {
	const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
	return bytesToHex(new Uint8Array(digest));
}

async function pbkdf2(password, saltBytes, iterations) {
	const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
	const bits = await crypto.subtle.deriveBits(
		{ name: 'PBKDF2', salt: saltBytes, iterations: iterations, hash: 'SHA-256' },
		key,
		256
	);
	return new Uint8Array(bits);
}

/**
 * Checks password against a stored hash of the form
 * "pbkdf2_sha256$<iterations>$<saltHex>$<hashHex>".
 */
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
		const derived = await pbkdf2(password, hexToBytes(parts[2]), iterations);
		return constantTimeEqual(bytesToHex(derived), parts[3]);
	}
	catch (e) {
		return false;
	}
}

function getCookie(request, name) {
	const header = request.headers.get('cookie') || '';
	const pairs = header.split(';');

	for (let i = 0; i < pairs.length; i++) {
		const idx = pairs[i].indexOf('=');
		if (idx > 0) {
			const key = pairs[i].substring(0, idx).trim();
			if (key === name) {
				return decodeURIComponent(pairs[i].substring(idx + 1).trim());
			}
		}
	}

	return null;
}

function sessionCookie(token, url, maxAgeSeconds) {
	return SESSION_COOKIE + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAgeSeconds +
		((url.protocol === 'https:') ? '; Secure' : '');
}

/**
 * Returns the logged-in user for the request cookie, or null.
 */
async function getCurrentUser(request, env) {
	const token = getCookie(request, SESSION_COOKIE);

	if (!token) {
		return null;
	}

	const tokenHash = await sha256Hex(token);
	const row = await env.DB.prepare(
		'SELECT s.user_id, s.expires_at, u.username, u.role ' +
		'FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?'
	).bind(tokenHash).first();

	if (!row) {
		return null;
	}

	if (new Date(row.expires_at).getTime() <= Date.now()) {
		await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
		return null;
	}

	return { id: row.user_id, username: row.username, role: row.role };
}

/* ---------- auth handlers ---------- */

async function login(request, env, url) {
	const body = await readJson(request);
	const username = (typeof body.username === 'string') ? body.username.trim() : '';
	const password = (typeof body.password === 'string') ? body.password : '';

	if (username.length === 0 || password.length === 0) {
		throw new HttpError(400, 'bad_request', '请输入用户名和密码');
	}

	const row = await env.DB.prepare('SELECT id, username, password_hash, role FROM users WHERE username = ?')
		.bind(username).first();
	const ok = (row != null) ? await verifyPassword(password, row.password_hash) : false;

	if (!ok) {
		throw new HttpError(401, 'invalid_credentials', '用户名或密码错误');
	}

	const token = randomHex(32);
	const tokenHash = await sha256Hex(token);
	const now = new Date();
	const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();

	await env.DB.prepare(
		'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
	).bind(tokenHash, row.id, expiresAt, now.toISOString()).run();

	return json(
		{ ok: true, user: { id: row.id, username: row.username, role: row.role } },
		200,
		{ 'Set-Cookie': sessionCookie(token, url, Math.floor(SESSION_TTL_MS / 1000)) }
	);
}

async function logout(request, env, url) {
	const token = getCookie(request, SESSION_COOKIE);

	if (token) {
		const tokenHash = await sha256Hex(token);
		await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
	}

	return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', url, 0) });
}

async function me(request, env) {
	const user = await getCurrentUser(request, env);

	if (!user) {
		throw new HttpError(401, 'unauthorized', '未登录');
	}

	return json({ user: { id: user.id, username: user.username, role: user.role } });
}

/* ---------- file handlers (all scoped to the logged-in user) ---------- */

async function health(env) {
	await env.DB.prepare('SELECT 1 AS ok').first();
	return json({ ok: true, db: 'up' });
}

async function listFiles(request, env, url, user) {
	const trash = url.searchParams.get('trash') === '1' || url.searchParams.get('trash') === 'true';
	const q = (url.searchParams.get('q') || '').trim();
	let page = parseInt(url.searchParams.get('page') || '1', 10);
	let pageSize = parseInt(url.searchParams.get('pageSize') || '50', 10);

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
	const params = [user.id];

	if (q.length > 0) {
		where.push("name LIKE ? ESCAPE '\\'");
		params.push('%' + q.replace(/[\\%_]/g, '\\$&') + '%');
	}

	const whereSql = where.join(' AND ');
	const countRow = await env.DB.prepare('SELECT COUNT(*) AS total FROM diagram WHERE ' + whereSql)
		.bind(...params).first();
	const list = await env.DB.prepare(
		'SELECT ' + META_COLUMNS + ' FROM diagram WHERE ' + whereSql +
		' ORDER BY updated_at DESC, created_at DESC LIMIT ? OFFSET ?'
	).bind(...params, pageSize, (page - 1) * pageSize).all();

	return json({
		items: (list.results || []).map(toMeta),
		total: Number(countRow ? countRow.total : 0),
		page: page,
		pageSize: pageSize
	});
}

async function createFile(request, env, user) {
	const body = await readJson(request);
	const name = normalizeName(body.name, '未命名图表');
	const xml = (typeof body.xml === 'string' && body.xml.length > 0) ? body.xml : BLANK_XML;
	const bytes = byteLength(xml);

	if (bytes > MAX_XML_BYTES) {
		throw new HttpError(413, 'too_large', '文件内容超过 50MB 限制');
	}

	const id = crypto.randomUUID();
	const now = new Date().toISOString();

	await env.DB.prepare(
		'INSERT INTO diagram (id, name, xml, size, folder_id, owner_id, created_at, updated_at) ' +
		'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
	).bind(id, name, xml, bytes, body.folderId || null, user.id, now, now).run();

	const row = await env.DB.prepare('SELECT ' + META_COLUMNS + ' FROM diagram WHERE id = ?').bind(id).first();
	return json(toMeta(row), 201);
}

async function getFile(env, id, user) {
	const row = await env.DB.prepare(
		'SELECT id, name, xml, version, size, created_at, updated_at FROM diagram ' +
		'WHERE id = ? AND owner_id = ? AND deleted_at IS NULL'
	).bind(id, user.id).first();

	if (!row) {
		throw new HttpError(404, 'not_found', '文件不存在或已被删除');
	}

	return json({
		id: row.id,
		name: row.name,
		xml: row.xml,
		version: row.version,
		size: row.size,
		createdAt: row.created_at,
		updatedAt: row.updated_at
	});
}

async function putFile(request, env, id, user) {
	const body = await readJson(request);

	if (typeof body.xml !== 'string') {
		throw new HttpError(400, 'bad_request', '缺少 xml 内容');
	}

	const bytes = byteLength(body.xml);

	if (bytes > MAX_XML_BYTES) {
		throw new HttpError(413, 'too_large', '文件内容超过 50MB 限制');
	}

	const current = await env.DB.prepare(
		'SELECT id, name, version, deleted_at FROM diagram WHERE id = ? AND owner_id = ?'
	).bind(id, user.id).first();

	if (!current || current.deleted_at != null) {
		throw new HttpError(404, 'not_found', '文件不存在或已被删除');
	}

	const baseVersion = (body.version == null) ? null : parseInt(body.version, 10);
	const overwrite = body.overwrite === true;

	if (!overwrite && baseVersion !== current.version) {
		throw new HttpError(409, 'conflict', '文件在其他位置已被修改', { version: current.version });
	}

	const name = (body.name != null) ? normalizeName(body.name, current.name) : current.name;
	const now = new Date().toISOString();
	let res;

	if (overwrite) {
		res = await env.DB.prepare(
			'UPDATE diagram SET name = ?, xml = ?, size = ?, version = version + 1, updated_at = ? ' +
			'WHERE id = ? AND owner_id = ? AND deleted_at IS NULL'
		).bind(name, body.xml, bytes, now, id, user.id).run();
	}
	else {
		res = await env.DB.prepare(
			'UPDATE diagram SET name = ?, xml = ?, size = ?, version = version + 1, updated_at = ? ' +
			'WHERE id = ? AND owner_id = ? AND version = ? AND deleted_at IS NULL'
		).bind(name, body.xml, bytes, now, id, user.id, current.version).run();
	}

	if (!res.meta || res.meta.changes === 0) {
		const latest = await env.DB.prepare('SELECT version FROM diagram WHERE id = ? AND owner_id = ?')
			.bind(id, user.id).first();
		throw new HttpError(409, 'conflict', '文件在其他位置已被修改',
			{ version: latest ? latest.version : current.version });
	}

	const updated = await env.DB.prepare('SELECT ' + META_COLUMNS + ' FROM diagram WHERE id = ? AND owner_id = ?')
		.bind(id, user.id).first();
	return json(toMeta(updated));
}

async function patchFile(request, env, id, user) {
	const body = await readJson(request);
	const current = await env.DB.prepare('SELECT id, name, version, deleted_at FROM diagram WHERE id = ? AND owner_id = ?')
		.bind(id, user.id).first();

	if (!current || current.deleted_at != null) {
		throw new HttpError(404, 'not_found', '文件不存在或已被删除');
	}

	const sets = [];
	const params = [];

	if (body.name != null) {
		sets.push('name = ?');
		params.push(normalizeName(body.name, current.name));
	}
	if (body.folderId !== undefined) {
		sets.push('folder_id = ?');
		params.push(body.folderId || null);
	}
	if (sets.length === 0) {
		throw new HttpError(400, 'bad_request', '没有需要更新的字段');
	}

	sets.push('updated_at = ?');
	params.push(new Date().toISOString());

	await env.DB.prepare('UPDATE diagram SET ' + sets.join(', ') + ' WHERE id = ? AND owner_id = ?')
		.bind(...params, id, user.id).run();
	const updated = await env.DB.prepare('SELECT ' + META_COLUMNS + ' FROM diagram WHERE id = ? AND owner_id = ?')
		.bind(id, user.id).first();
	return json(toMeta(updated));
}

async function deleteFile(env, url, id, user) {
	const hard = url.searchParams.get('hard') === '1' || url.searchParams.get('hard') === 'true';
	let res;

	if (hard) {
		res = await env.DB.prepare('DELETE FROM diagram WHERE id = ? AND owner_id = ?').bind(id, user.id).run();
	}
	else {
		res = await env.DB.prepare('UPDATE diagram SET deleted_at = ? WHERE id = ? AND owner_id = ? AND deleted_at IS NULL')
			.bind(new Date().toISOString(), id, user.id).run();
	}

	if (!res.meta || res.meta.changes === 0) {
		throw new HttpError(404, 'not_found', '文件不存在');
	}

	return json({ ok: true });
}

async function restoreFile(env, id, user) {
	const res = await env.DB.prepare(
		'UPDATE diagram SET deleted_at = NULL WHERE id = ? AND owner_id = ? AND deleted_at IS NOT NULL'
	).bind(id, user.id).run();

	if (!res.meta || res.meta.changes === 0) {
		throw new HttpError(404, 'not_found', '回收站中没有该文件');
	}

	return json({ ok: true });
}

async function putThumbnail(request, env, id, user) {
	const ct = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();

	if (!ct.startsWith('image/')) {
		throw new HttpError(400, 'bad_request', 'Content-Type 必须为图片类型');
	}

	const declared = parseInt(request.headers.get('content-length') || '0', 10);

	if (declared > MAX_THUMBNAIL_BYTES) {
		throw new HttpError(413, 'too_large', '缩略图超过 5MB 限制');
	}

	const buf = await request.arrayBuffer();

	if (buf.byteLength === 0) {
		throw new HttpError(400, 'bad_request', '缺少缩略图数据');
	}
	if (buf.byteLength > MAX_THUMBNAIL_BYTES) {
		throw new HttpError(413, 'too_large', '缩略图超过 5MB 限制');
	}

	const res = await env.DB.prepare(
		'UPDATE diagram SET thumbnail = ?, updated_at = updated_at ' +
		'WHERE id = ? AND owner_id = ? AND deleted_at IS NULL'
	).bind(buf, id, user.id).run();

	if (!res.meta || res.meta.changes === 0) {
		throw new HttpError(404, 'not_found', '文件不存在');
	}

	return json({ ok: true });
}

async function getThumbnail(env, id, user) {
	const row = await env.DB.prepare(
		'SELECT thumbnail FROM diagram WHERE id = ? AND owner_id = ? AND deleted_at IS NULL'
	).bind(id, user.id).first();
	const bytes = (row != null) ? toUint8(row.thumbnail) : null;

	if (!bytes || bytes.length === 0) {
		throw new HttpError(404, 'not_found', '缩略图不存在');
	}

	return new Response(bytes, {
		status: 200,
		headers: {
			'Content-Type': detectImageType(bytes),
			'Cache-Control': 'no-cache'
		}
	});
}

/* ---------- router ---------- */

async function handleApi(request, env, url) {
	const method = request.method.toUpperCase();
	const parts = url.pathname.split('/').filter(function(p) { return p.length > 0; });
	// parts[0] === 'api'

	if (parts.length === 2 && parts[1] === 'health') {
		if (method === 'GET') {
			return health(env);
		}
		throw new HttpError(405, 'method_not_allowed', '不支持的请求方法');
	}

	if (parts.length === 3 && parts[1] === 'auth') {
		if (parts[2] === 'login') {
			if (method === 'POST') {
				return login(request, env, url);
			}
			throw new HttpError(405, 'method_not_allowed', '不支持的请求方法');
		}
		if (parts[2] === 'logout') {
			if (method === 'POST') {
				return logout(request, env, url);
			}
			throw new HttpError(405, 'method_not_allowed', '不支持的请求方法');
		}
		if (parts[2] === 'me') {
			if (method === 'GET') {
				return me(request, env);
			}
			throw new HttpError(405, 'method_not_allowed', '不支持的请求方法');
		}
		throw new HttpError(404, 'not_found', '接口不存在');
	}

	if (parts.length < 2 || parts.length > 4 || parts[1] !== 'files') {
		throw new HttpError(404, 'not_found', '接口不存在');
	}

	const user = await getCurrentUser(request, env);

	if (!user) {
		throw new HttpError(401, 'unauthorized', '请先登录');
	}

	const id = (parts.length >= 3) ? decodeURIComponent(parts[2]) : null;
	const sub = (parts.length >= 4) ? parts[3] : null;

	if (id == null) {
		if (method === 'GET') {
			return listFiles(request, env, url, user);
		}
		if (method === 'POST') {
			return createFile(request, env, user);
		}
		throw new HttpError(405, 'method_not_allowed', '不支持的请求方法');
	}

	if (sub === 'thumbnail') {
		if (method === 'PUT') {
			return putThumbnail(request, env, id, user);
		}
		if (method === 'GET') {
			return getThumbnail(env, id, user);
		}
		throw new HttpError(405, 'method_not_allowed', '不支持的请求方法');
	}

	if (sub === 'restore') {
		if (method === 'POST') {
			return restoreFile(env, id, user);
		}
		throw new HttpError(405, 'method_not_allowed', '不支持的请求方法');
	}

	if (sub == null) {
		switch (method) {
			case 'GET': return getFile(env, id, user);
			case 'PUT': return putFile(request, env, id, user);
			case 'PATCH': return patchFile(request, env, id, user);
			case 'DELETE': return deleteFile(env, url, id, user);
		}
	}

	throw new HttpError(404, 'not_found', '接口不存在');
}

export default {
	async fetch(request, env) {
		const url = new URL(request.url);

		if (url.pathname === '/' && (request.method === 'GET' || request.method === 'HEAD')) {
			return Response.redirect(new URL('/home.html', url).toString(), 302);
		}

		if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
			try {
				return await handleApi(request, env, url);
			}
			catch (err) {
				if (err instanceof HttpError) {
					const body = { code: err.code, message: err.message };
					if (err.extra) {
						Object.assign(body, err.extra);
					}
					return json(body, err.status);
				}
				console.error('[drawio-cloud] error:', (err && err.stack) || err);
				return json({ code: 'error', message: '服务器内部错误' }, 500);
			}
		}

		return env.ASSETS.fetch(request);
	}
};
