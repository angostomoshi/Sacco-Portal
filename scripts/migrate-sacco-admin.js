require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

if (!process.argv.includes('--apply')) {
  console.log('No database changes made. Review sql/sacco-admin.sql, then rerun with --apply to create the additive staff invitation tables.');
  process.exit(0);
}

const pool = new Pool({
  host: process.env.DB_HOST || '192.168.4.10',
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME || 'metrosacco',
  user: process.env.DB_USER || 'centre',
  password: process.env.DB_PASSWORD,
  ssl: false,
  connectionTimeoutMillis: 10000,
});

(async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const sql = fs.readFileSync(path.join(__dirname, '..', 'sql', 'sacco-admin.sql'), 'utf8');
    await client.query(sql);
    await client.query('COMMIT');
    console.log('SACCO staff and invitation tables are installed. No member rows or passwords were changed.');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
})().catch((error) => {
  console.error('SACCO admin migration failed:', error.message);
  process.exitCode = 1;
});
