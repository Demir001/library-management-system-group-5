/**
 * One-command Database Initializer (`npm run db:init`)
 * Connects to the PostgreSQL container defined in `docker-compose.yml` (127.0.0.1:5433/library)
 * and loads `database.sql` if tables are not yet initialized.
 */

require('dotenv').config();
const { Pool } = require('pg');
const { ensureDatabaseInitialized } = require('../server/sql-parser');

async function main() {
  const pool = new Pool({
    host: process.env.PGHOST || '127.0.0.1',
    port: Number(process.env.PGPORT || 5433),
    user: process.env.PGUSER || 'admin',
    password: process.env.PGPASSWORD || 'admin123',
    database: process.env.PGDATABASE || 'library',
    connectionTimeoutMillis: 4000
  });

  try {
    const res = await ensureDatabaseInitialized(pool);
    if (res.initialized) {
      console.log('[db:init] Successfully imported database.sql into PostgreSQL (library).');
    } else {
      console.log('[db:init] Schema already exists in PostgreSQL (library) — no overwrite needed.');
    }
  } catch (err) {
    console.error('[db:init] Failed to connect or import into PostgreSQL on port 5433:', err.message);
    console.error('Make sure Docker is running: docker compose up -d');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
