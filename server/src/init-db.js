'use strict';

const mysql = require('mysql2/promise');
const config = require('./config');
const schema = require('./schema');

async function main() {
	const conn = await mysql.createConnection(config.dbServer);

	try {
		// Create the database only when it does not exist yet, so a restricted
		// application account works when the database was provisioned already.
		const [rows] = await conn.query(
			'SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = ?',
			[schema.DATABASE]
		);

		if (rows.length === 0) {
			await conn.query('CREATE DATABASE IF NOT EXISTS `' + schema.DATABASE +
				'` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
		}

		await conn.query('USE `' + schema.DATABASE + '`');

		for (const sql of schema.statements) {
			await conn.query(sql);
		}
	} finally {
		await conn.end();
	}

	console.log('[init-db] database "' + schema.DATABASE + '" is ready');
}

main().catch(function(err) {
	console.error('[init-db] failed:', err.message);
	process.exit(1);
});
