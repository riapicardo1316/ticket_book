#!/usr/bin/env node
/**
 * Seed an admin user for the dashboard.
 * Usage: node scripts/add-admin.js --email admin@example.com --password secret123
 */
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';
import crypto from 'crypto';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const Database = require('better-sqlite3');

// Parse args
const args = process.argv.slice(2);
const emailIdx = args.indexOf('--email');
const passIdx = args.indexOf('--password');

if (emailIdx === -1 || passIdx === -1 || !args[emailIdx + 1] || !args[passIdx + 1]) {
  console.error('Usage: node scripts/add-admin.js --email <email> --password <password>');
  process.exit(1);
}

const email = args[emailIdx + 1];
const password = args[passIdx + 1];

// Hash password with bcryptjs
const bcrypt = require('bcryptjs');
const hash = bcrypt.hashSync(password, 12);

const dbPath = path.join(__dirname, '..', 'data', 'gateway.db');
const db = new Database(dbPath);

// Ensure table exists
db.exec(`
  CREATE TABLE IF NOT EXISTS admin_users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  )
`);

const id = crypto.randomUUID();
try {
  db.prepare(
    'INSERT INTO admin_users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)'
  ).run(id, email, hash, new Date().toISOString());
  console.log(`Admin user created: ${email}`);
} catch (err) {
  if (err.message?.includes('UNIQUE constraint')) {
    console.log(`Admin user ${email} already exists — updating password`);
    db.prepare('UPDATE admin_users SET password_hash = ? WHERE email = ?').run(hash, email);
    console.log('Password updated.');
  } else {
    throw err;
  }
}

db.close();
