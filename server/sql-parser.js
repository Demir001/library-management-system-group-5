/**
 * Standard SQL Initializer & Parser for `database.sql`
 *
 * Supports clean `CREATE TABLE ...` + `INSERT INTO ... VALUES (...)` syntax:
 *   - In PostgreSQL mode: executes `database.sql` directly inside a transaction if tables don't exist.
 *   - In local offline mode (when Docker isn't running yet): parses `INSERT INTO` rows from `database.sql`.
 */

const fs = require('fs');
const path = require('path');

const SQL_FILE_PATH = path.join(__dirname, '..', 'database.sql');

const SERIAL_PK_MAP = {
  publisher: 'publisher_id',
  category: 'category_id',
  author: 'author_id',
  book: 'book_id',
  book_copy: 'copy_id',
  member: 'member_id',
  employee: 'employee_id',
  loan: 'loan_id',
  fine: 'fine_id'
};

/**
 * Splits a SQL VALUES tuple list `('a', 1, NULL), ('b', 2, 'x')` into arrays of JS values.
 */
function parseSqlValueTuples(valuesBody) {
  const tuples = [];
  let inString = false;
  let depth = 0;
  let token = '';
  let currentTuple = [];

  function pushToken(raw) {
    const t = raw.trim();
    if (!t) return;
    if (/^NULL$/i.test(t)) {
      currentTuple.push(null);
    } else if (t.startsWith("'") && t.endsWith("'")) {
      currentTuple.push(t.slice(1, -1).replace(/''/g, "'"));
    } else if (/^-?\d+\.\d+$/.test(t)) {
      currentTuple.push(parseFloat(t));
    } else if (/^-?\d+$/.test(t)) {
      currentTuple.push(Number(t));
    } else {
      currentTuple.push(t);
    }
  }

  for (let i = 0; i < valuesBody.length; i += 1) {
    const ch = valuesBody[i];

    if (inString) {
      token += ch;
      if (ch === "'") {
        if (valuesBody[i + 1] === "'") {
          token += "'";
          i += 1;
        } else {
          inString = false;
        }
      }
      continue;
    }

    if (ch === "'") {
      inString = true;
      token += ch;
    } else if (ch === '(') {
      if (depth === 0) {
        currentTuple = [];
        token = '';
      } else {
        token += ch;
      }
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        pushToken(token);
        tuples.push(currentTuple);
        token = '';
      } else {
        token += ch;
      }
    } else if (ch === ',' && depth === 1) {
      pushToken(token);
      token = '';
    } else if (depth >= 1) {
      token += ch;
    }
  }

  return tuples;
}

function parseDatabaseSqlFile(sqlPath = SQL_FILE_PATH) {
  const raw = fs.readFileSync(sqlPath, 'utf8');
  const cleaned = raw
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');

  const insertBlocks = [];
  const insertRegex = /INSERT\s+INTO\s+(?:public\.)?([a-zA-Z_]+)\s*\(([^)]+)\)\s*VALUES\s*([\s\S]*?);/gi;

  let match;
  while ((match = insertRegex.exec(cleaned)) !== null) {
    const table = match[1].toLowerCase();
    const columns = match[2]
      .split(',')
      .map((c) => c.trim().replace(/^"|"$/g, '').toLowerCase());
    const tuples = parseSqlValueTuples(match[3]);
    insertBlocks.push({ table, columns, tuples });
  }

  return { rawSql: raw, insertBlocks };
}

/**
 * Initializes PostgreSQL with `database.sql` if `public.book` does not exist yet.
 */
async function ensureDatabaseInitialized(pool) {
  const checkRes = await pool.query(`
    SELECT EXISTS (
      SELECT FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'book'
    ) AS exists;
  `);

  const { rawSql, insertBlocks } = parseDatabaseSqlFile();

  if (checkRes.rows[0] && checkRes.rows[0].exists) {
    // Ensure pre-existing volumes also have hashed_password populated
    await pool.query(
      `ALTER TABLE public.employee ADD COLUMN IF NOT EXISTS hashed_password character varying(255)`
    );
    await pool.query(
      `ALTER TABLE public.member ADD COLUMN IF NOT EXISTS hashed_password character varying(255)`
    );

    const empBlock = insertBlocks.find((b) => b.table === 'employee');
    if (empBlock) {
      const emailIdx = empBlock.columns.indexOf('email');
      const hashIdx = empBlock.columns.indexOf('hashed_password');
      if (emailIdx !== -1 && hashIdx !== -1) {
        for (const tuple of empBlock.tuples) {
          await pool.query(
            `UPDATE public.employee SET hashed_password = $1 WHERE email = $2 AND hashed_password IS NULL`,
            [tuple[hashIdx], tuple[emailIdx]]
          );
        }
      }
    }

    const memBlock = insertBlocks.find((b) => b.table === 'member');
    if (memBlock) {
      const emailIdx = memBlock.columns.indexOf('email');
      const hashIdx = memBlock.columns.indexOf('hashed_password');
      if (emailIdx !== -1 && hashIdx !== -1) {
        for (const tuple of memBlock.tuples) {
          await pool.query(
            `UPDATE public.member SET hashed_password = $1 WHERE email = $2 AND hashed_password IS NULL`,
            [tuple[hashIdx], tuple[emailIdx]]
          );
        }
      }
    }

    return { initialized: false, reason: 'Schema already present in PostgreSQL' };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(rawSql);
    await client.query('COMMIT');
    return { initialized: true };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Hydrates the fallback in-memory store directly from `database.sql` `INSERT INTO` statements.
 */
function buildMemoryStoreFromSqlFile() {
  const { insertBlocks } = parseDatabaseSqlFile();
  const tables = {
    author: [],
    book: [],
    book_author: [],
    book_copy: [],
    category: [],
    employee: [],
    fine: [],
    loan: [],
    member: [],
    publisher: []
  };
  const sequences = {};

  for (const block of insertBlocks) {
    const tbl = block.table;
    if (!tables[tbl]) continue;
    const pkCol = SERIAL_PK_MAP[tbl] || null;

    block.tuples.forEach((tuple) => {
      const row = {};
      if (pkCol && !block.columns.includes(pkCol)) {
        const nextVal = (sequences[tbl] || 0) + 1;
        sequences[tbl] = nextVal;
        row[pkCol] = nextVal;
      }
      block.columns.forEach((col, i) => {
        row[col] = tuple[i] !== undefined ? tuple[i] : null;
      });
      if (pkCol && row[pkCol]) {
        sequences[tbl] = Math.max(sequences[tbl] || 0, Number(row[pkCol]));
      }
      tables[tbl].push(row);
    });
  }

  return { tables, sequences };
}

module.exports = {
  SQL_FILE_PATH,
  parseDatabaseSqlFile,
  ensureDatabaseInitialized,
  buildMemoryStoreFromSqlFile
};
