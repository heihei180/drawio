'use strict';

const path = require('path');

const dbServer = {
	host: process.env.DB_HOST || '127.0.0.1',
	port: parseInt(process.env.DB_PORT || '3306', 10),
	user: process.env.DB_USER || 'root',
	password: process.env.DB_PASSWORD || 'root@123456',
	charset: 'utf8mb4'
};

module.exports = {
	port: parseInt(process.env.PORT || '8080', 10),
	dbServer: dbServer,
	db: Object.assign({ database: process.env.DB_NAME || 'drawio' }, dbServer),
	// Default: repo layout (server/src -> ../../src/main/webapp)
	webappDir: process.env.WEBAPP_DIR || path.resolve(__dirname, '../../src/main/webapp')
};
