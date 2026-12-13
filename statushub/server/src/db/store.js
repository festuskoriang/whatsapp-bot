import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA } from './sql.js';
import { logger } from '../logger.js';

function pgify(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

export async function openStore(config) {
  if (config.databaseUrl) {
    return openPostgres(config.databaseUrl);
  }
  fs.mkdirSync(path.dirname(config.appDbPath), { recursive: true });
  const db = new DatabaseSync(config.appDbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(SCHEMA);
  logger.info('Opened SQLite application database');
  return {
    kind: 'sqlite',
    async query(sql, params = []) {
      const stmt = db.prepare(sql);
      return stmt.all(...params);
    },
    async queryOne(sql, params = []) {
      const stmt = db.prepare(sql);
      return stmt.get(...params) || null;
    },
    async run(sql, params = []) {
      const stmt = db.prepare(sql);
      return stmt.run(...params);
    },
    async transaction(fn) {
      const self = {
        async query(sql, params = []) {
          return db.prepare(sql).all(...params);
        },
        async queryOne(sql, params = []) {
          return db.prepare(sql).get(...params) || null;
        },
        async run(sql, params = []) {
          return db.prepare(sql).run(...params);
        }
      };
      db.exec('BEGIN');
      try {
        const result = await fn(self);
        db.exec('COMMIT');
        return result;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    async health() {
      db.prepare('SELECT 1').get();
      return 'ok';
    },
    async close() {
      db.close();
    }
  };
}

async function openPostgres(databaseUrl) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 10
  });
  const { PG_SCHEMA } = await import('./sql.js');
  await pool.query(PG_SCHEMA);
  logger.info('Opened PostgreSQL application database');
  return {
    kind: 'postgres',
    async query(sql, params = []) {
      const result = await pool.query(pgify(sql), params);
      return result.rows;
    },
    async queryOne(sql, params = []) {
      const result = await pool.query(pgify(sql), params);
      return result.rows[0] || null;
    },
    async run(sql, params = []) {
      const result = await pool.query(pgify(sql), params);
      return result;
    },
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const wrapped = {
          async query(sql, params = []) {
            const result = await client.query(pgify(sql), params);
            return result.rows;
          },
          async queryOne(sql, params = []) {
            const result = await client.query(pgify(sql), params);
            return result.rows[0] || null;
          },
          async run(sql, params = []) {
            return client.query(pgify(sql), params);
          }
        };
        const result = await fn(wrapped);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
    async health() {
      await pool.query('SELECT 1');
      return 'ok';
    },
    async close() {
      await pool.end();
    }
  };
}
