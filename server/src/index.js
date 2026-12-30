'use strict';

const express = require('express');
const config = require('./config');
const pool = require('./db');
const filesRouter = require('./routes/files');
const foldersRouter = require('./routes/folders');
const authRouter = require('./routes/auth');
const usersRouter = require('./routes/users');

const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '60mb' }));

// Simple request log for API calls
app.use(function(req, res, next) {
	if (req.path.indexOf('/api/') === 0 || req.path === '/api') {
		const start = Date.now();
		res.on('finish', function() {
			console.log('[' + new Date().toISOString().substring(11, 23) + '] ' +
				req.method + ' ' + req.originalUrl + ' -> ' + res.statusCode +
				' (' + (Date.now() - start) + 'ms)');
		});
	}
	next();
});

// Health check
app.get('/api/health', async function(req, res, next) {
	try {
		await pool.query('SELECT 1');
		res.json({ ok: true, db: 'up' });
	} catch (e) {
		next(e);
	}
});

app.use('/api/auth', authRouter);
app.use('/api/users', usersRouter);
app.use('/api/folders', foldersRouter);
app.use('/api/files', filesRouter);

// API 404
app.use('/api', function(req, res) {
	res.status(404).json({ code: 'not_found', message: '接口不存在' });
});

// API error handler
app.use(function(err, req, res, next) {
	if (req.path.indexOf('/api/') !== 0 && req.path !== '/api') {
		return next(err);
	}

	const status = err.status || err.statusCode || 500;

	if (status >= 500) {
		console.error('[error]', err);
	}

	const body = { code: err.code || 'error', message: (status >= 500) ? '服务器内部错误' : err.message };

	if (err.version != null) {
		body.version = err.version;
	}
	if (err.extra) {
		Object.assign(body, err.extra);
	}

	res.status(status).json(body);
});

// Static webapp (draw.io) - no browser cache in dev, files are served from the fork
app.use(express.static(config.webappDir, {
	etag: true,
	lastModified: true,
	setHeaders: function(res) {
		res.setHeader('Cache-Control', 'no-cache');
	}
}));

const server = app.listen(config.port, function() {
	console.log('drawio-server listening on http://localhost:' + config.port);
	console.log('  home:   http://localhost:' + config.port + '/home.html');
	console.log('  editor: http://localhost:' + config.port + '/index.html?dev=1&cloud=1#N<id>');
	console.log('  webapp: ' + config.webappDir);
});

process.on('SIGINT', function() {
	server.close(function() {
		pool.end().finally(function() {
			process.exit(0);
		});
	});
});
