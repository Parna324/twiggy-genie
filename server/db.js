// Postgres in production. Without DATABASE_URL we use PGlite, which is Postgres
// running inside Node, so local setup and tests need no database server.
import { readFileSync } from 'node:fs';
import pg from 'pg';

pg.types.setTypeParser(1184, (v) => new Date(v));
let query;
let transaction;

export async function connect(url = process.env.DATABASE_URL, localDir) {
  if (url) {
    const pool = new pg.Pool({ connectionString: url, max: 5 });
    pool.on('error', (err) => console.error('Idle database connection failed:', err.message));
    query = async (sql, params) => (await pool.query(sql, params)).rows;
    transaction = async (fn) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(async (sql, params) => (await client.query(sql, params)).rows);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    };
    await pool.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const lite = await PGlite.create(localDir);
    query = async (sql, params) => (await lite.query(sql, params)).rows;
    transaction = (fn) => lite.transaction((t) => fn(async (sql, params) => (await t.query(sql, params)).rows));
    await lite.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  }
}

export const db = (sql, params) => query(sql, params);
export const tx = (fn) => transaction(fn);
