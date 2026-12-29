#!/usr/bin/env node
/**
 * Generates a PBKDF2-SHA256 password hash for the users.password_hash column.
 *
 * Usage:
 *   node scripts/hash-password.js <new-password>
 *
 * Output format: pbkdf2_sha256$100000$<saltHex>$<hashHex>
 */
'use strict';

const crypto = require('crypto');

const password = process.argv[2];

if (!password) {
	console.error('Usage: node scripts/hash-password.js <new-password>');
	process.exit(1);
}

const salt = crypto.randomBytes(16).toString('hex');
const hash = crypto.pbkdf2Sync(password, Buffer.from(salt, 'hex'), 100000, 32, 'sha256').toString('hex');

console.log('pbkdf2_sha256$100000$' + salt + '$' + hash);
