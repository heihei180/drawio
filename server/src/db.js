'use strict';

const mysql = require('mysql2/promise');
const config = require('./config');

const pool = mysql.createPool(Object.assign({
	waitForConnections: true,
	connectionLimit: 10,
	queueLimit: 0
}, config.db));

module.exports = pool;
