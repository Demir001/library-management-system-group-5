/**
 * Atheneum — PostgreSQL 17 + Express REST API Server
 *
 * Configured directly for `docker-compose.yml`:
 *   Host:     127.0.0.1
 *   Port:     5433
 *   Database: library
 *   User:     admin
 *   Password: admin123
 *
 * Features:
 *   - Leaves `database.sql` and `docker-compose.yml` 100% untouched.
 *   - Connects to PostgreSQL via `pg.Pool` and auto-initializes `database.sql` if empty.
 *   - Seamlessly mirrors `database.sql` in memory if Docker is currently stopped, and
 *     automatically upgrades to live PostgreSQL the moment port 5433 becomes reachable.
 *   - Salted `crypto.scrypt` password verification + HMAC-SHA256 Bearer tokens + RBAC middleware.
 */

require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const express = require('express');
const cors = require('cors');
const { Pool, types } = require('pg');
const {
  ensureDatabaseInitialized,
  buildMemoryStoreFromSqlFile
} = require('./server/sql-parser');

// Keep PostgreSQL DATE (OID 1082) as 'YYYY-MM-DD' strings without timezone shifts
types.setTypeParser(1082, (val) => val);
// Parse PostgreSQL NUMERIC (OID 1700) directly into JS numbers
types.setTypeParser(1700, (val) => (val === null ? null : parseFloat(val)));

const PORT = Number(process.env.PORT || 8410);
const AUTH_SECRET = process.env.AUTH_SECRET || 'cmpe341-atheneum-hmac-secret-key-2026';
const BCRYPT_ROUNDS = 10;

/* ==========================================================================
   Signed Session Token Helpers
   ========================================================================== */

function signToken(payloadObj) {
  const data = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', AUTH_SECRET).update(data).digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    return JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch (_) {
    return null;
  }
}

/* ==========================================================================
   PostgreSQL Connection Pool (127.0.0.1:5433 / library) + Fallback Mirror
   ========================================================================== */

const pool = new Pool({
  host: process.env.PGHOST || '127.0.0.1',
  port: Number(process.env.PGPORT || 5433),
  user: process.env.PGUSER || 'admin',
  password: process.env.PGPASSWORD || 'admin123',
  database: process.env.PGDATABASE || 'library',
  max: 10,
  connectionTimeoutMillis: 1200,
  idleTimeoutMillis: 10000
});

pool.on('error', () => {
  pgState.online = false;
});

const pgState = {
  online: false,
  lastCheckedAt: 0
};

// Exact mirror hydrated directly from `database.sql` (used only when Docker container is stopped)
let memStore = buildMemoryStoreFromSqlFile();

async function isPostgresActive() {
  const now = Date.now();
  if (pgState.online && now - pgState.lastCheckedAt < 5000) {
    return true;
  }
  if (!pgState.online && now - pgState.lastCheckedAt < 3000) {
    return false;
  }
  pgState.lastCheckedAt = now;

  try {
    await pool.query('SELECT 1');
    if (!pgState.online) {
      await ensureDatabaseInitialized(pool);
      pgState.online = true;
      console.log('[PostgreSQL] Connected to 127.0.0.1:5433/library (Docker active).');
    }
    return true;
  } catch (_) {
    pgState.online = false;
    return false;
  }
}

function getTodayISO() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function computeLoanStatus(returnDate, dueDate) {
  if (returnDate) return 'Returned';
  return dueDate && dueDate < getTodayISO() ? 'Overdue' : 'Borrowed';
}

function translatePgError(err) {
  if (!err || !err.code) return err.message || 'Database operation failed.';
  if (err.code === '23505') {
    if (err.constraint && err.constraint.includes('isbn')) {
      return 'A book with this ISBN already exists (UNIQUE constraint).';
    }
    if (err.constraint && err.constraint.includes('barcode')) {
      return 'A physical copy with this Barcode already exists (UNIQUE constraint).';
    }
    if (err.constraint && err.constraint.includes('fine_loan_id')) {
      return 'A fine record already exists for this Loan ID (UNIQUE loan_id constraint).';
    }
    if (err.constraint && err.constraint.includes('email')) {
      return 'This email address is already registered (UNIQUE email constraint).';
    }
    return `Duplicate unique value (${err.constraint || 'unique_violation'}).`;
  }
  if (err.code === '23503') {
    return `Cannot delete or modify record because related rows reference it (${err.constraint || 'foreign_key_violation'}).`;
  }
  if (err.code === '22001') {
    return 'Input text exceeds the column maximum character length defined in database.sql.';
  }
  return err.message;
}

/* ==========================================================================
   In-Memory `database.sql` Relational Helpers (Offline Fallback)
   ========================================================================== */

function nextSeq(tableName, pkField) {
  const current = memStore.sequences[tableName] || 0;
  const maxExisting = memStore.tables[tableName].reduce(
    (m, r) => Math.max(m, Number(r[pkField]) || 0),
    current
  );
  const next = maxExisting + 1;
  memStore.sequences[tableName] = next;
  return next;
}

function memHydrateBooks() {
  const { book, category, publisher, book_author, author, book_copy } = memStore.tables;
  return book
    .map((b) => {
      const cat = category.find((c) => c.category_id === b.category_id);
      const pub = publisher.find((p) => p.publisher_id === b.publisher_id);
      const aIds = book_author
        .filter((ba) => ba.book_id === b.book_id)
        .map((ba) => ba.author_id);
      const aNames = aIds
        .map((id) => author.find((a) => a.author_id === id))
        .filter(Boolean)
        .map((a) => `${a.first_name} ${a.last_name}`)
        .join(', ');
      const copies = book_copy.filter((c) => c.book_id === b.book_id);
      return {
        Book_ID: b.book_id,
        Title: b.title,
        ISBN: b.isbn,
        Publication_Year: b.publication_year,
        Category_ID: b.category_id,
        Category_Name: cat ? cat.category_name : 'Uncategorized',
        Publisher_ID: b.publisher_id,
        Publisher_Name: pub ? pub.publisher_name : 'Unknown Publisher',
        Author_IDs: aIds,
        Authors: aNames || 'Unassigned',
        Total_Copies: copies.length,
        Available_Copies: copies.filter((c) => c.copy_status === 'Available').length
      };
    })
    .sort((a, b) => a.Book_ID - b.Book_ID);
}

function memHydrateCopies() {
  const { book_copy, book } = memStore.tables;
  return book_copy
    .map((c) => {
      const bk = book.find((b) => b.book_id === c.book_id);
      return {
        Copy_ID: c.copy_id,
        Barcode: c.barcode,
        Book_ID: c.book_id,
        Book_Title: bk ? bk.title : `Book #${c.book_id}`,
        ISBN: bk ? bk.isbn : '',
        Copy_Status: c.copy_status
      };
    })
    .sort((a, b) => a.Copy_ID - b.Copy_ID);
}

function memHydrateLoans() {
  const { loan, member, book_copy, book, employee } = memStore.tables;
  return loan
    .map((l) => {
      const mem = member.find((m) => m.member_id === l.member_id);
      const cp = book_copy.find((c) => c.copy_id === l.copy_id);
      const bk = cp ? book.find((b) => b.book_id === cp.book_id) : null;
      const emp = employee.find((e) => e.employee_id === l.employee_id);
      return {
        Loan_ID: l.loan_id,
        Member_ID: l.member_id,
        Member_Name: mem ? `${mem.first_name} ${mem.last_name}` : `Member #${l.member_id}`,
        Member_Email: mem ? mem.email : '',
        Copy_ID: l.copy_id,
        Barcode: cp ? cp.barcode : `COPY-${l.copy_id}`,
        Book_ID: bk ? bk.book_id : null,
        Book_Title: bk ? bk.title : 'Unknown Volume',
        Employee_ID: l.employee_id,
        Employee_Name: emp ? `${emp.first_name} ${emp.last_name}` : `Staff #${l.employee_id}`,
        Borrow_Date: l.borrow_date,
        Due_Date: l.due_date,
        Return_Date: l.return_date,
        Loan_Status: computeLoanStatus(l.return_date, l.due_date)
      };
    })
    .sort((a, b) => b.Loan_ID - a.Loan_ID);
}

function memHydrateFines() {
  const loans = memHydrateLoans();
  return memStore.tables.fine
    .map((f) => {
      const ln = loans.find((l) => l.Loan_ID === f.loan_id);
      return {
        Fine_ID: f.fine_id,
        Loan_ID: f.loan_id,
        Member_ID: ln ? ln.Member_ID : null,
        Member_Name: ln ? ln.Member_Name : 'Unknown Member',
        Book_Title: ln ? ln.Book_Title : 'Unknown Volume',
        Barcode: ln ? ln.Barcode : '',
        Fine_Amount: Number(f.fine_amount || 0),
        Payment_Status: f.payment_status,
        Payment_Date: f.payment_date
      };
    })
    .sort((a, b) => b.Fine_ID - a.Fine_ID);
}

/* ==========================================================================
   Express App & RBAC Middleware
   ========================================================================== */

const app = express();
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const user = verifyToken(token);
  if (!user) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  req.user = user;
  return next();
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Forbidden: Staff/Admin privileges required.' });
  }
  return next();
}

/* ==========================================================================
   Health & Authentication Endpoints
   ========================================================================== */

app.get('/api/health', async (_req, res) => {
  const livePg = await isPostgresActive();
  res.json({
    ok: true,
    databaseConnected: livePg,
    engine: livePg
      ? 'postgresql-17 (127.0.0.1:5433/library)'
      : 'database.sql-direct-store (start Docker on port 5433 for live PostgreSQL)'
  });
});

app.post('/api/login', async (req, res) => {
  try {
    const { username, password, portal = 'member' } = req.body || {};
    const cleanUser = String(username || '').trim().toLowerCase();

    if (!cleanUser || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }

    const usePg = await isPostgresActive();

    if (portal === 'admin') {
      let emp = null;
      if (usePg) {
        const q = await pool.query(
          `SELECT employee_id, first_name, last_name, "position", email, hashed_password
           FROM public.employee
           WHERE LOWER(email) = $1
              OR LOWER(SPLIT_PART(email, '@', 1)) = $1
              OR employee_id::text = $1
           LIMIT 1`,
          [cleanUser]
        );
        emp = q.rows[0] || null;
      } else {
        emp = memStore.tables.employee.find(
          (e) =>
            (e.email || '').toLowerCase() === cleanUser ||
            (e.email || '').split('@')[0].toLowerCase() === cleanUser ||
            String(e.employee_id) === cleanUser
        );
      }

      if (!emp || !emp.hashed_password) {
        return res.status(401).json({ error: 'Invalid staff username or password.' });
      }

      const passwordValid = await bcrypt.compare(String(password), emp.hashed_password);
      if (!passwordValid) {
        return res.status(401).json({ error: 'Invalid staff username or password.' });
      }

      const userPayload = {
        username: emp.email || cleanUser,
        role: 'admin',
        displayName: `${emp.first_name} ${emp.last_name}`,
        subtitle: emp.position || 'Library Staff',
        email: emp.email,
        employeeId: emp.employee_id,
        memberId: null
      };

      return res.json({
        token: signToken(userPayload),
        user: userPayload
      });
    }

    // Member Portal Authentication against `public.member.hashed_password`
    let mem = null;
    if (usePg) {
      const q = await pool.query(
        `SELECT member_id, first_name, last_name, email, membership_status, hashed_password
         FROM public.member
         WHERE LOWER(email) = $1
            OR LOWER(SPLIT_PART(email, '@', 1)) = $1
            OR member_id::text = $1
         LIMIT 1`,
        [cleanUser]
      );
      mem = q.rows[0] || null;
    } else {
      mem = memStore.tables.member.find(
        (m) =>
          (m.email || '').toLowerCase() === cleanUser ||
          (m.email || '').split('@')[0].toLowerCase() === cleanUser ||
          String(m.member_id) === cleanUser
      );
    }

    if (!mem || !mem.hashed_password) {
      return res.status(401).json({ error: 'Invalid member email/ID or password.' });
    }

    const passwordValid = await bcrypt.compare(String(password), mem.hashed_password);
    if (!passwordValid) {
      return res.status(401).json({ error: 'Invalid member email/ID or password.' });
    }

    const userPayload = {
      username: mem.email || cleanUser,
      role: 'member',
      displayName: `${mem.first_name} ${mem.last_name}`,
      subtitle: `Card #${mem.member_id} · ${mem.membership_status || 'Active'}`,
      email: mem.email,
      employeeId: null,
      memberId: mem.member_id
    };

    return res.json({
      token: signToken(userPayload),
      user: userPayload
    });
  } catch (err) {
    return res.status(500).json({ error: translatePgError(err) });
  }
});

app.post('/api/logout', (_req, res) => {
  res.json({ ok: true });
});

/* ==========================================================================
   1. Dashboard Summary (`GET /api/dashboard`)
   ========================================================================== */

app.get('/api/dashboard', requireAuth, requireAdmin, async (_req, res) => {
  try {
    if (await isPostgresActive()) {
      const [kpiRes, catRes, recentLoansRes] = await Promise.all([
        pool.query(`
          SELECT
            (SELECT COUNT(*)::int FROM public.book) AS "totalBooks",
            (SELECT COUNT(*)::int FROM public.book_copy) AS "totalCopies",
            (SELECT COUNT(*)::int FROM public.book_copy WHERE copy_status = 'Available') AS "availableCopies",
            (SELECT COUNT(*)::int FROM public.loan WHERE return_date IS NULL) AS "activeLoans",
            (SELECT COUNT(*)::int FROM public.loan WHERE return_date IS NULL AND due_date < CURRENT_DATE) AS "overdueLoans",
            (SELECT COALESCE(SUM(fine_amount), 0)::float FROM public.fine WHERE payment_status = 'Unpaid') AS "unpaidFinesTotal",
            (SELECT COUNT(*)::int FROM public.fine WHERE payment_status = 'Unpaid') AS "unpaidFinesCount",
            (SELECT COUNT(*)::int FROM public.member WHERE membership_status = 'Active') AS "activeMembersCount"
        `),
        pool.query(`
          SELECT
            c.category_id AS "Category_ID",
            c.category_name AS "Category_Name",
            COUNT(b.book_id)::int AS "Book_Count"
          FROM public.category c
          LEFT JOIN public.book b ON b.category_id = c.category_id
          GROUP BY c.category_id, c.category_name
          ORDER BY "Book_Count" DESC, c.category_id ASC
        `),
        pool.query(`
          SELECT
            l.loan_id AS "Loan_ID",
            l.member_id AS "Member_ID",
            COALESCE(m.first_name || ' ' || m.last_name, 'Member #' || l.member_id) AS "Member_Name",
            l.copy_id AS "Copy_ID",
            COALESCE(bc.barcode, 'COPY-' || l.copy_id) AS "Barcode",
            COALESCE(b.title, 'Unknown Volume') AS "Book_Title",
            l.employee_id AS "Employee_ID",
            COALESCE(e.first_name || ' ' || e.last_name, 'Staff #' || l.employee_id) AS "Employee_Name",
            l.borrow_date AS "Borrow_Date",
            l.due_date AS "Due_Date",
            l.return_date AS "Return_Date"
          FROM public.loan l
          LEFT JOIN public.member m ON m.member_id = l.member_id
          LEFT JOIN public.book_copy bc ON bc.copy_id = l.copy_id
          LEFT JOIN public.book b ON b.book_id = bc.book_id
          LEFT JOIN public.employee e ON e.employee_id = l.employee_id
          ORDER BY l.loan_id DESC
          LIMIT 6
        `)
      ]);

      const recentLoans = recentLoansRes.rows.map((r) => ({
        ...r,
        Loan_Status: computeLoanStatus(r.Return_Date, r.Due_Date)
      }));

      return res.json({
        kpis: kpiRes.rows[0],
        categoryBreakdown: catRes.rows,
        recentLoans
      });
    }

    // Fallback from database.sql store
    const loans = memHydrateLoans();
    const fines = memHydrateFines();
    const unpaid = fines.filter((f) => f.Payment_Status === 'Unpaid');
    const categoryBreakdown = memStore.tables.category
      .map((c) => ({
        Category_ID: c.category_id,
        Category_Name: c.category_name,
        Book_Count: memStore.tables.book.filter((b) => b.category_id === c.category_id).length
      }))
      .sort((a, b) => b.Book_Count - a.Book_Count);

    return res.json({
      kpis: {
        totalBooks: memStore.tables.book.length,
        totalCopies: memStore.tables.book_copy.length,
        availableCopies: memStore.tables.book_copy.filter((c) => c.copy_status === 'Available').length,
        activeLoans: loans.filter((l) => !l.Return_Date).length,
        overdueLoans: loans.filter((l) => l.Loan_Status === 'Overdue').length,
        unpaidFinesTotal: unpaid.reduce((s, f) => s + f.Fine_Amount, 0),
        unpaidFinesCount: unpaid.length,
        activeMembersCount: memStore.tables.member.filter((m) => m.membership_status === 'Active').length
      },
      categoryBreakdown,
      recentLoans: loans.slice(0, 6)
    });
  } catch (err) {
    return res.status(500).json({ error: translatePgError(err) });
  }
});

/* ==========================================================================
   2. Books & Catalog (`BOOK`, `BOOK_AUTHOR`)
   ========================================================================== */

const BOOK_JOIN_QUERY = `
  SELECT
    b.book_id AS "Book_ID",
    b.title AS "Title",
    b.isbn AS "ISBN",
    b.publication_year AS "Publication_Year",
    b.category_id AS "Category_ID",
    COALESCE(c.category_name, 'Uncategorized') AS "Category_Name",
    b.publisher_id AS "Publisher_ID",
    COALESCE(p.publisher_name, 'Unknown Publisher') AS "Publisher_Name",
    COALESCE(
      ARRAY_AGG(DISTINCT ba.author_id) FILTER (WHERE ba.author_id IS NOT NULL),
      ARRAY[]::int[]
    ) AS "Author_IDs",
    COALESCE(
      STRING_AGG(DISTINCT (a.first_name || ' ' || a.last_name), ', '),
      'Unassigned'
    ) AS "Authors",
    COUNT(DISTINCT bc.copy_id)::int AS "Total_Copies",
    COUNT(DISTINCT bc.copy_id) FILTER (WHERE bc.copy_status = 'Available')::int AS "Available_Copies"
  FROM public.book b
  LEFT JOIN public.category c ON c.category_id = b.category_id
  LEFT JOIN public.publisher p ON p.publisher_id = b.publisher_id
  LEFT JOIN public.book_author ba ON ba.book_id = b.book_id
  LEFT JOIN public.author a ON a.author_id = ba.author_id
  LEFT JOIN public.book_copy bc ON bc.book_id = b.book_id
`;

app.get('/api/books', requireAuth, async (_req, res) => {
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(
        `${BOOK_JOIN_QUERY} GROUP BY b.book_id, c.category_name, p.publisher_name ORDER BY b.book_id ASC`
      );
      return res.json(rows);
    }
    return res.json(memHydrateBooks());
  } catch (err) {
    return res.status(500).json({ error: translatePgError(err) });
  }
});

app.post('/api/books', requireAuth, requireAdmin, async (req, res) => {
  const { Title, ISBN, Publication_Year, Category_ID, Publisher_ID, Author_IDs = [] } = req.body || {};
  const cleanTitle = String(Title || '').trim();
  const cleanIsbn = String(ISBN || '').trim();

  if (!cleanTitle || !cleanIsbn) {
    return res.status(400).json({ error: 'Title and ISBN are required.' });
  }

  try {
    if (await isPostgresActive()) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const ins = await client.query(
          `INSERT INTO public.book (category_id, publisher_id, title, publication_year, isbn)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING book_id`,
          [Number(Category_ID), Number(Publisher_ID), cleanTitle, Number(Publication_Year), cleanIsbn]
        );
        const bookId = ins.rows[0].book_id;
        for (const aid of Author_IDs.map(Number).filter(Boolean)) {
          await client.query(
            `INSERT INTO public.book_author (book_id, author_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [bookId, aid]
          );
        }
        await client.query('COMMIT');

        const { rows } = await pool.query(
          `${BOOK_JOIN_QUERY} WHERE b.book_id = $1 GROUP BY b.book_id, c.category_name, p.publisher_name`,
          [bookId]
        );
        return res.status(201).json(rows[0]);
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }
    }

    // Fallback store
    if (memStore.tables.book.some((b) => (b.isbn || '').toLowerCase() === cleanIsbn.toLowerCase())) {
      return res.status(400).json({ error: `A book with ISBN "${cleanIsbn}" already exists.` });
    }
    const newId = nextSeq('book', 'book_id');
    memStore.tables.book.push({
      book_id: newId,
      category_id: Number(Category_ID),
      publisher_id: Number(Publisher_ID),
      title: cleanTitle,
      publication_year: Number(Publication_Year),
      isbn: cleanIsbn
    });
    Author_IDs.map(Number)
      .filter(Boolean)
      .forEach((aid) => memStore.tables.book_author.push({ book_id: newId, author_id: aid }));
    return res.status(201).json(memHydrateBooks().find((b) => b.Book_ID === newId));
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.put('/api/books/:id', requireAuth, requireAdmin, async (req, res) => {
  const bookId = Number(req.params.id);
  const { Title, ISBN, Publication_Year, Category_ID, Publisher_ID, Author_IDs } = req.body || {};

  try {
    if (await isPostgresActive()) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE public.book
           SET category_id = $1, publisher_id = $2, title = $3, publication_year = $4, isbn = $5
           WHERE book_id = $6`,
          [
            Number(Category_ID),
            Number(Publisher_ID),
            String(Title).trim(),
            Number(Publication_Year),
            String(ISBN).trim(),
            bookId
          ]
        );
        if (Array.isArray(Author_IDs)) {
          await client.query(`DELETE FROM public.book_author WHERE book_id = $1`, [bookId]);
          for (const aid of Author_IDs.map(Number).filter(Boolean)) {
            await client.query(
              `INSERT INTO public.book_author (book_id, author_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
              [bookId, aid]
            );
          }
        }
        await client.query('COMMIT');

        const { rows } = await pool.query(
          `${BOOK_JOIN_QUERY} WHERE b.book_id = $1 GROUP BY b.book_id, c.category_name, p.publisher_name`,
          [bookId]
        );
        return res.json(rows[0]);
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }
    }

    const idx = memStore.tables.book.findIndex((b) => b.book_id === bookId);
    if (idx === -1) return res.status(404).json({ error: 'Book not found.' });
    memStore.tables.book[idx] = {
      ...memStore.tables.book[idx],
      title: String(Title).trim(),
      isbn: String(ISBN).trim(),
      publication_year: Number(Publication_Year),
      category_id: Number(Category_ID),
      publisher_id: Number(Publisher_ID)
    };
    if (Array.isArray(Author_IDs)) {
      memStore.tables.book_author = memStore.tables.book_author.filter((ba) => ba.book_id !== bookId);
      Author_IDs.map(Number)
        .filter(Boolean)
        .forEach((aid) => memStore.tables.book_author.push({ book_id: bookId, author_id: aid }));
    }
    return res.json(memHydrateBooks().find((b) => b.Book_ID === bookId));
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.delete('/api/books/:id', requireAuth, requireAdmin, async (req, res) => {
  const bookId = Number(req.params.id);
  try {
    if (await isPostgresActive()) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const loanRef = await client.query(
          `SELECT COUNT(*)::int AS cnt
           FROM public.loan l
           JOIN public.book_copy bc ON bc.copy_id = l.copy_id
           WHERE bc.book_id = $1`,
          [bookId]
        );
        if (loanRef.rows[0].cnt > 0) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: `Cannot delete Book #${bookId}: physical copies have circulation records in public.loan.`
          });
        }
        await client.query(`DELETE FROM public.book_author WHERE book_id = $1`, [bookId]);
        await client.query(`DELETE FROM public.book_copy WHERE book_id = $1`, [bookId]);
        await client.query(`DELETE FROM public.book WHERE book_id = $1`, [bookId]);
        await client.query('COMMIT');
        return res.json({ deletedId: bookId });
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }
    }

    const copyIds = memStore.tables.book_copy
      .filter((c) => c.book_id === bookId)
      .map((c) => c.copy_id);
    if (memStore.tables.loan.some((l) => copyIds.includes(l.copy_id))) {
      return res.status(400).json({
        error: `Cannot delete Book #${bookId}: physical copies have circulation records in loan.`
      });
    }
    memStore.tables.book_author = memStore.tables.book_author.filter((ba) => ba.book_id !== bookId);
    memStore.tables.book_copy = memStore.tables.book_copy.filter((c) => c.book_id !== bookId);
    memStore.tables.book = memStore.tables.book.filter((b) => b.book_id !== bookId);
    return res.json({ deletedId: bookId });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

/* ==========================================================================
   3. Physical Copies (`BOOK_COPY`)
   ========================================================================== */

app.get('/api/book-copies', requireAuth, async (_req, res) => {
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(`
        SELECT
          bc.copy_id AS "Copy_ID",
          bc.barcode AS "Barcode",
          bc.book_id AS "Book_ID",
          COALESCE(b.title, 'Book #' || bc.book_id) AS "Book_Title",
          COALESCE(b.isbn, '') AS "ISBN",
          bc.copy_status AS "Copy_Status"
        FROM public.book_copy bc
        LEFT JOIN public.book b ON b.book_id = bc.book_id
        ORDER BY bc.copy_id ASC
      `);
      return res.json(rows);
    }
    return res.json(memHydrateCopies());
  } catch (err) {
    return res.status(500).json({ error: translatePgError(err) });
  }
});

app.post('/api/book-copies', requireAuth, requireAdmin, async (req, res) => {
  const { Barcode, Book_ID, Copy_Status = 'Available' } = req.body || {};
  const cleanBarcode = String(Barcode || '').trim();

  try {
    if (await isPostgresActive()) {
      const ins = await pool.query(
        `INSERT INTO public.book_copy (book_id, barcode, copy_status)
         VALUES ($1, $2, $3)
         RETURNING copy_id`,
        [Number(Book_ID), cleanBarcode, Copy_Status]
      );
      const { rows } = await pool.query(
        `SELECT bc.copy_id AS "Copy_ID", bc.barcode AS "Barcode", bc.book_id AS "Book_ID",
                COALESCE(b.title, '') AS "Book_Title", COALESCE(b.isbn, '') AS "ISBN",
                bc.copy_status AS "Copy_Status"
         FROM public.book_copy bc
         LEFT JOIN public.book b ON b.book_id = bc.book_id
         WHERE bc.copy_id = $1`,
        [ins.rows[0].copy_id]
      );
      return res.status(201).json(rows[0]);
    }

    if (
      memStore.tables.book_copy.some(
        (c) => (c.barcode || '').toLowerCase() === cleanBarcode.toLowerCase()
      )
    ) {
      return res.status(400).json({ error: `Barcode "${cleanBarcode}" already exists.` });
    }
    const newId = nextSeq('book_copy', 'copy_id');
    memStore.tables.book_copy.push({
      copy_id: newId,
      book_id: Number(Book_ID),
      barcode: cleanBarcode,
      copy_status: Copy_Status
    });
    return res.status(201).json(memHydrateCopies().find((c) => c.Copy_ID === newId));
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.put('/api/book-copies/:id', requireAuth, requireAdmin, async (req, res) => {
  const copyId = Number(req.params.id);
  const { Barcode, Book_ID, Copy_Status } = req.body || {};

  try {
    if (await isPostgresActive()) {
      await pool.query(
        `UPDATE public.book_copy
         SET barcode = COALESCE($1, barcode),
             book_id = COALESCE($2, book_id),
             copy_status = COALESCE($3, copy_status)
         WHERE copy_id = $4`,
        [
          Barcode !== undefined ? String(Barcode).trim() : null,
          Book_ID !== undefined ? Number(Book_ID) : null,
          Copy_Status || null,
          copyId
        ]
      );
      const { rows } = await pool.query(
        `SELECT bc.copy_id AS "Copy_ID", bc.barcode AS "Barcode", bc.book_id AS "Book_ID",
                COALESCE(b.title, '') AS "Book_Title", COALESCE(b.isbn, '') AS "ISBN",
                bc.copy_status AS "Copy_Status"
         FROM public.book_copy bc
         LEFT JOIN public.book b ON b.book_id = bc.book_id
         WHERE bc.copy_id = $1`,
        [copyId]
      );
      return res.json(rows[0]);
    }

    const idx = memStore.tables.book_copy.findIndex((c) => c.copy_id === copyId);
    if (idx === -1) return res.status(404).json({ error: 'Copy not found.' });
    memStore.tables.book_copy[idx] = {
      ...memStore.tables.book_copy[idx],
      barcode: Barcode !== undefined ? String(Barcode).trim() : memStore.tables.book_copy[idx].barcode,
      book_id: Book_ID !== undefined ? Number(Book_ID) : memStore.tables.book_copy[idx].book_id,
      copy_status: Copy_Status || memStore.tables.book_copy[idx].copy_status
    };
    return res.json(memHydrateCopies().find((c) => c.Copy_ID === copyId));
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.patch('/api/book-copies/:id/status', requireAuth, requireAdmin, async (req, res) => {
  const copyId = Number(req.params.id);
  const { Copy_Status } = req.body || {};
  req.body = { Copy_Status };
  try {
    if (await isPostgresActive()) {
      await pool.query(`UPDATE public.book_copy SET copy_status = $1 WHERE copy_id = $2`, [
        Copy_Status,
        copyId
      ]);
      const { rows } = await pool.query(
        `SELECT bc.copy_id AS "Copy_ID", bc.barcode AS "Barcode", bc.book_id AS "Book_ID",
                COALESCE(b.title, '') AS "Book_Title", COALESCE(b.isbn, '') AS "ISBN",
                bc.copy_status AS "Copy_Status"
         FROM public.book_copy bc
         LEFT JOIN public.book b ON b.book_id = bc.book_id
         WHERE bc.copy_id = $1`,
        [copyId]
      );
      return res.json(rows[0]);
    }
    const idx = memStore.tables.book_copy.findIndex((c) => c.copy_id === copyId);
    if (idx === -1) return res.status(404).json({ error: 'Copy not found.' });
    memStore.tables.book_copy[idx].copy_status = Copy_Status;
    return res.json(memHydrateCopies().find((c) => c.Copy_ID === copyId));
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.delete('/api/book-copies/:id', requireAuth, requireAdmin, async (req, res) => {
  const copyId = Number(req.params.id);
  try {
    if (await isPostgresActive()) {
      await pool.query(`DELETE FROM public.book_copy WHERE copy_id = $1`, [copyId]);
      return res.json({ deletedId: copyId });
    }
    if (memStore.tables.loan.some((l) => l.copy_id === copyId)) {
      return res.status(400).json({
        error: `Cannot delete Copy #${copyId}: referenced by existing circulation records in loan.`
      });
    }
    memStore.tables.book_copy = memStore.tables.book_copy.filter((c) => c.copy_id !== copyId);
    return res.json({ deletedId: copyId });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

/* ==========================================================================
   4. Loans & Circulation (`LOAN`)
   ========================================================================== */

const LOAN_JOIN_SELECT = `
  SELECT
    l.loan_id AS "Loan_ID",
    l.member_id AS "Member_ID",
    COALESCE(m.first_name || ' ' || m.last_name, 'Member #' || l.member_id) AS "Member_Name",
    COALESCE(m.email, '') AS "Member_Email",
    l.copy_id AS "Copy_ID",
    COALESCE(bc.barcode, 'COPY-' || l.copy_id) AS "Barcode",
    bc.book_id AS "Book_ID",
    COALESCE(b.title, 'Unknown Volume') AS "Book_Title",
    l.employee_id AS "Employee_ID",
    COALESCE(e.first_name || ' ' || e.last_name, 'Staff #' || l.employee_id) AS "Employee_Name",
    l.borrow_date AS "Borrow_Date",
    l.due_date AS "Due_Date",
    l.return_date AS "Return_Date"
  FROM public.loan l
  LEFT JOIN public.member m ON m.member_id = l.member_id
  LEFT JOIN public.book_copy bc ON bc.copy_id = l.copy_id
  LEFT JOIN public.book b ON b.book_id = bc.book_id
  LEFT JOIN public.employee e ON e.employee_id = l.employee_id
`;

app.get('/api/loans', requireAuth, async (req, res) => {
  const effectiveMemberId =
    req.user.role === 'member'
      ? Number(req.user.memberId)
      : req.query.member_id
      ? Number(req.query.member_id)
      : null;

  try {
    if (await isPostgresActive()) {
      const { rows } = effectiveMemberId
        ? await pool.query(`${LOAN_JOIN_SELECT} WHERE l.member_id = $1 ORDER BY l.loan_id DESC`, [
            effectiveMemberId
          ])
        : await pool.query(`${LOAN_JOIN_SELECT} ORDER BY l.loan_id DESC`);

      return res.json(
        rows.map((r) => ({ ...r, Loan_Status: computeLoanStatus(r.Return_Date, r.Due_Date) }))
      );
    }

    let loans = memHydrateLoans();
    if (effectiveMemberId) {
      loans = loans.filter((l) => l.Member_ID === effectiveMemberId);
    }
    return res.json(loans);
  } catch (err) {
    return res.status(500).json({ error: translatePgError(err) });
  }
});

app.post('/api/loans', requireAuth, requireAdmin, async (req, res) => {
  const { Member_ID, Copy_ID, Employee_ID, Borrow_Date, Due_Date, Return_Date = null } = req.body || {};
  const copyId = Number(Copy_ID);

  try {
    if (await isPostgresActive()) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const cpCheck = await client.query(
          `SELECT copy_status, barcode FROM public.book_copy WHERE copy_id = $1 FOR UPDATE`,
          [copyId]
        );
        if (!cpCheck.rows[0]) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: `Copy #${copyId} does not exist.` });
        }
        if (cpCheck.rows[0].copy_status !== 'Available' && !Return_Date) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: `Copy ${cpCheck.rows[0].barcode} is currently "${cpCheck.rows[0].copy_status}".`
          });
        }

        const ins = await client.query(
          `INSERT INTO public.loan (member_id, copy_id, employee_id, borrow_date, due_date, return_date)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING loan_id`,
          [
            Number(Member_ID),
            copyId,
            Number(Employee_ID),
            Borrow_Date || getTodayISO(),
            Due_Date,
            Return_Date || null
          ]
        );

        if (!Return_Date) {
          await client.query(`UPDATE public.book_copy SET copy_status = 'Borrowed' WHERE copy_id = $1`, [
            copyId
          ]);
        }

        await client.query('COMMIT');
        const { rows } = await pool.query(`${LOAN_JOIN_SELECT} WHERE l.loan_id = $1`, [
          ins.rows[0].loan_id
        ]);
        const item = rows[0];
        return res.status(201).json({
          ...item,
          Loan_Status: computeLoanStatus(item.Return_Date, item.Due_Date)
        });
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }
    }

    const cp = memStore.tables.book_copy.find((c) => c.copy_id === copyId);
    if (!cp) return res.status(404).json({ error: 'Copy not found.' });
    if (cp.copy_status !== 'Available' && !Return_Date) {
      return res.status(400).json({ error: `Copy ${cp.barcode} is currently "${cp.copy_status}".` });
    }
    const newId = nextSeq('loan', 'loan_id');
    memStore.tables.loan.push({
      loan_id: newId,
      member_id: Number(Member_ID),
      copy_id: copyId,
      employee_id: Number(Employee_ID),
      borrow_date: Borrow_Date || getTodayISO(),
      due_date: Due_Date,
      return_date: Return_Date || null
    });
    if (!Return_Date) cp.copy_status = 'Borrowed';
    return res.status(201).json(memHydrateLoans().find((l) => l.Loan_ID === newId));
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.put('/api/loans/:id', requireAuth, requireAdmin, async (req, res) => {
  const loanId = Number(req.params.id);
  const { Member_ID, Copy_ID, Employee_ID, Borrow_Date, Due_Date, Return_Date } = req.body || {};

  try {
    if (await isPostgresActive()) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const prevRes = await client.query(`SELECT * FROM public.loan WHERE loan_id = $1`, [loanId]);
        if (!prevRes.rows[0]) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Loan not found.' });
        }
        const prev = prevRes.rows[0];
        const nextCopyId = Copy_ID !== undefined ? Number(Copy_ID) : prev.copy_id;
        const nextReturn = Return_Date !== undefined ? Return_Date || null : prev.return_date;

        await client.query(
          `UPDATE public.loan
           SET member_id = $1, copy_id = $2, employee_id = $3, borrow_date = $4, due_date = $5, return_date = $6
           WHERE loan_id = $7`,
          [
            Member_ID !== undefined ? Number(Member_ID) : prev.member_id,
            nextCopyId,
            Employee_ID !== undefined ? Number(Employee_ID) : prev.employee_id,
            Borrow_Date || prev.borrow_date,
            Due_Date || prev.due_date,
            nextReturn,
            loanId
          ]
        );

        // Sync copy_status based on whether any unreturned loan still holds nextCopyId
        const openCheck = await client.query(
          `SELECT COUNT(*)::int AS cnt FROM public.loan WHERE copy_id = $1 AND return_date IS NULL`,
          [nextCopyId]
        );
        await client.query(`UPDATE public.book_copy SET copy_status = $1 WHERE copy_id = $2`, [
          openCheck.rows[0].cnt > 0 ? 'Borrowed' : 'Available',
          nextCopyId
        ]);

        await client.query('COMMIT');
        const { rows } = await pool.query(`${LOAN_JOIN_SELECT} WHERE l.loan_id = $1`, [loanId]);
        const item = rows[0];
        return res.json({ ...item, Loan_Status: computeLoanStatus(item.Return_Date, item.Due_Date) });
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }
    }

    const idx = memStore.tables.loan.findIndex((l) => l.loan_id === loanId);
    if (idx === -1) return res.status(404).json({ error: 'Loan not found.' });
    const prev = memStore.tables.loan[idx];
    const nextCopyId = Copy_ID !== undefined ? Number(Copy_ID) : prev.copy_id;
    const nextReturn = Return_Date !== undefined ? Return_Date || null : prev.return_date;
    memStore.tables.loan[idx] = {
      ...prev,
      member_id: Member_ID !== undefined ? Number(Member_ID) : prev.member_id,
      copy_id: nextCopyId,
      employee_id: Employee_ID !== undefined ? Number(Employee_ID) : prev.employee_id,
      borrow_date: Borrow_Date || prev.borrow_date,
      due_date: Due_Date || prev.due_date,
      return_date: nextReturn
    };
    const stillOpen = memStore.tables.loan.some((l) => l.copy_id === nextCopyId && !l.return_date);
    const cp = memStore.tables.book_copy.find((c) => c.copy_id === nextCopyId);
    if (cp) cp.copy_status = stillOpen ? 'Borrowed' : 'Available';
    return res.json(memHydrateLoans().find((l) => l.Loan_ID === loanId));
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.patch('/api/loans/:id/return', requireAuth, requireAdmin, async (req, res) => {
  const loanId = Number(req.params.id);
  const returnDate = (req.body && req.body.Return_Date) || getTodayISO();

  try {
    if (await isPostgresActive()) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const upd = await client.query(
          `UPDATE public.loan SET return_date = $1 WHERE loan_id = $2 RETURNING copy_id`,
          [returnDate, loanId]
        );
        if (!upd.rows[0]) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Loan not found.' });
        }
        const copyId = upd.rows[0].copy_id;
        const openCheck = await client.query(
          `SELECT COUNT(*)::int AS cnt FROM public.loan WHERE copy_id = $1 AND return_date IS NULL`,
          [copyId]
        );
        if (openCheck.rows[0].cnt === 0) {
          await client.query(`UPDATE public.book_copy SET copy_status = 'Available' WHERE copy_id = $1`, [
            copyId
          ]);
        }
        await client.query('COMMIT');

        const { rows } = await pool.query(`${LOAN_JOIN_SELECT} WHERE l.loan_id = $1`, [loanId]);
        const item = rows[0];
        return res.json({ ...item, Loan_Status: computeLoanStatus(item.Return_Date, item.Due_Date) });
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }
    }

    const idx = memStore.tables.loan.findIndex((l) => l.loan_id === loanId);
    if (idx === -1) return res.status(404).json({ error: 'Loan not found.' });
    memStore.tables.loan[idx].return_date = returnDate;
    const copyId = memStore.tables.loan[idx].copy_id;
    const stillOpen = memStore.tables.loan.some((l) => l.copy_id === copyId && !l.return_date);
    const cp = memStore.tables.book_copy.find((c) => c.copy_id === copyId);
    if (cp && !stillOpen) cp.copy_status = 'Available';
    return res.json(memHydrateLoans().find((l) => l.Loan_ID === loanId));
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.delete('/api/loans/:id', requireAuth, requireAdmin, async (req, res) => {
  const loanId = Number(req.params.id);
  try {
    if (await isPostgresActive()) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const prev = await client.query(`SELECT copy_id FROM public.loan WHERE loan_id = $1`, [loanId]);
        await client.query(`DELETE FROM public.fine WHERE loan_id = $1`, [loanId]);
        await client.query(`DELETE FROM public.loan WHERE loan_id = $1`, [loanId]);
        if (prev.rows[0]) {
          const copyId = prev.rows[0].copy_id;
          const openCheck = await client.query(
            `SELECT COUNT(*)::int AS cnt FROM public.loan WHERE copy_id = $1 AND return_date IS NULL`,
            [copyId]
          );
          if (openCheck.rows[0].cnt === 0) {
            await client.query(
              `UPDATE public.book_copy SET copy_status = 'Available' WHERE copy_id = $1 AND copy_status = 'Borrowed'`,
              [copyId]
            );
          }
        }
        await client.query('COMMIT');
        return res.json({ deletedId: loanId });
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }
    }

    const prev = memStore.tables.loan.find((l) => l.loan_id === loanId);
    memStore.tables.fine = memStore.tables.fine.filter((f) => f.loan_id !== loanId);
    memStore.tables.loan = memStore.tables.loan.filter((l) => l.loan_id !== loanId);
    if (prev) {
      const stillOpen = memStore.tables.loan.some((l) => l.copy_id === prev.copy_id && !l.return_date);
      const cp = memStore.tables.book_copy.find((c) => c.copy_id === prev.copy_id);
      if (cp && !stillOpen && cp.copy_status === 'Borrowed') cp.copy_status = 'Available';
    }
    return res.json({ deletedId: loanId });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

/* ==========================================================================
   5. Fines (`FINE` — respects `UNIQUE (loan_id)` and `'No Fine'` status)
   ========================================================================== */

const FINE_JOIN_SELECT = `
  SELECT
    f.fine_id AS "Fine_ID",
    f.loan_id AS "Loan_ID",
    l.member_id AS "Member_ID",
    COALESCE(m.first_name || ' ' || m.last_name, 'Unknown Member') AS "Member_Name",
    COALESCE(b.title, 'Unknown Volume') AS "Book_Title",
    COALESCE(bc.barcode, '') AS "Barcode",
    f.fine_amount::float AS "Fine_Amount",
    f.payment_status AS "Payment_Status",
    f.payment_date AS "Payment_Date"
  FROM public.fine f
  LEFT JOIN public.loan l ON l.loan_id = f.loan_id
  LEFT JOIN public.member m ON m.member_id = l.member_id
  LEFT JOIN public.book_copy bc ON bc.copy_id = l.copy_id
  LEFT JOIN public.book b ON b.book_id = bc.book_id
`;

app.get('/api/fines', requireAuth, async (req, res) => {
  const effectiveMemberId =
    req.user.role === 'member'
      ? Number(req.user.memberId)
      : req.query.member_id
      ? Number(req.query.member_id)
      : null;

  try {
    if (await isPostgresActive()) {
      const { rows } = effectiveMemberId
        ? await pool.query(`${FINE_JOIN_SELECT} WHERE l.member_id = $1 ORDER BY f.fine_id DESC`, [
            effectiveMemberId
          ])
        : await pool.query(`${FINE_JOIN_SELECT} ORDER BY f.fine_id DESC`);
      return res.json(rows);
    }

    let fines = memHydrateFines();
    if (effectiveMemberId) {
      fines = fines.filter((f) => f.Member_ID === effectiveMemberId);
    }
    return res.json(fines);
  } catch (err) {
    return res.status(500).json({ error: translatePgError(err) });
  }
});

app.post('/api/fines', requireAuth, requireAdmin, async (req, res) => {
  const { Loan_ID, Fine_Amount = 0, Payment_Status = 'Unpaid', Payment_Date = null } = req.body || {};
  const loanId = Number(Loan_ID);
  const resolvedDate = Payment_Status === 'Paid' ? Payment_Date || getTodayISO() : null;

  try {
    if (await isPostgresActive()) {
      const ins = await pool.query(
        `INSERT INTO public.fine (loan_id, fine_amount, payment_status, payment_date)
         VALUES ($1, $2, $3, $4)
         RETURNING fine_id`,
        [loanId, Number(Fine_Amount), Payment_Status, resolvedDate]
      );
      const { rows } = await pool.query(`${FINE_JOIN_SELECT} WHERE f.fine_id = $1`, [
        ins.rows[0].fine_id
      ]);
      return res.status(201).json(rows[0]);
    }

    if (memStore.tables.fine.some((f) => f.loan_id === loanId)) {
      return res.status(400).json({
        error: `A fine record already exists for Loan #${loanId} (UNIQUE loan_id constraint).`
      });
    }
    const newId = nextSeq('fine', 'fine_id');
    memStore.tables.fine.push({
      fine_id: newId,
      loan_id: loanId,
      fine_amount: Number(Fine_Amount),
      payment_status: Payment_Status,
      payment_date: resolvedDate
    });
    return res.status(201).json(memHydrateFines().find((f) => f.Fine_ID === newId));
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.put('/api/fines/:id', requireAuth, requireAdmin, async (req, res) => {
  const fineId = Number(req.params.id);
  const { Loan_ID, Fine_Amount, Payment_Status, Payment_Date } = req.body || {};

  try {
    if (await isPostgresActive()) {
      const prevRes = await pool.query(`SELECT * FROM public.fine WHERE fine_id = $1`, [fineId]);
      if (!prevRes.rows[0]) return res.status(404).json({ error: 'Fine not found.' });
      const prev = prevRes.rows[0];
      const nextStatus = Payment_Status || prev.payment_status;
      const nextDate =
        nextStatus === 'Paid' ? Payment_Date || prev.payment_date || getTodayISO() : null;

      await pool.query(
        `UPDATE public.fine
         SET loan_id = $1, fine_amount = $2, payment_status = $3, payment_date = $4
         WHERE fine_id = $5`,
        [
          Loan_ID !== undefined ? Number(Loan_ID) : prev.loan_id,
          Fine_Amount !== undefined ? Number(Fine_Amount) : prev.fine_amount,
          nextStatus,
          nextDate,
          fineId
        ]
      );
      const { rows } = await pool.query(`${FINE_JOIN_SELECT} WHERE f.fine_id = $1`, [fineId]);
      return res.json(rows[0]);
    }

    const idx = memStore.tables.fine.findIndex((f) => f.fine_id === fineId);
    if (idx === -1) return res.status(404).json({ error: 'Fine not found.' });
    const prev = memStore.tables.fine[idx];
    const nextStatus = Payment_Status || prev.payment_status;
    memStore.tables.fine[idx] = {
      ...prev,
      loan_id: Loan_ID !== undefined ? Number(Loan_ID) : prev.loan_id,
      fine_amount: Fine_Amount !== undefined ? Number(Fine_Amount) : prev.fine_amount,
      payment_status: nextStatus,
      payment_date: nextStatus === 'Paid' ? Payment_Date || prev.payment_date || getTodayISO() : null
    };
    return res.json(memHydrateFines().find((f) => f.Fine_ID === fineId));
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.patch('/api/fines/:id/pay', requireAuth, requireAdmin, async (req, res) => {
  const fineId = Number(req.params.id);
  const payDate = (req.body && req.body.Payment_Date) || getTodayISO();

  try {
    if (await isPostgresActive()) {
      await pool.query(
        `UPDATE public.fine SET payment_status = 'Paid', payment_date = $1 WHERE fine_id = $2`,
        [payDate, fineId]
      );
      const { rows } = await pool.query(`${FINE_JOIN_SELECT} WHERE f.fine_id = $1`, [fineId]);
      return res.json(rows[0]);
    }

    const idx = memStore.tables.fine.findIndex((f) => f.fine_id === fineId);
    if (idx === -1) return res.status(404).json({ error: 'Fine not found.' });
    memStore.tables.fine[idx].payment_status = 'Paid';
    memStore.tables.fine[idx].payment_date = payDate;
    return res.json(memHydrateFines().find((f) => f.Fine_ID === fineId));
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.delete('/api/fines/:id', requireAuth, requireAdmin, async (req, res) => {
  const fineId = Number(req.params.id);
  try {
    if (await isPostgresActive()) {
      await pool.query(`DELETE FROM public.fine WHERE fine_id = $1`, [fineId]);
      return res.json({ deletedId: fineId });
    }
    memStore.tables.fine = memStore.tables.fine.filter((f) => f.fine_id !== fineId);
    return res.json({ deletedId: fineId });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

/* ==========================================================================
   6. Members (`MEMBER`)
   ========================================================================== */

app.get('/api/members', requireAuth, requireAdmin, async (_req, res) => {
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(`
        SELECT
          member_id AS "Member_ID",
          first_name AS "First_Name",
          last_name AS "Last_Name",
          email AS "Email",
          phone AS "Phone",
          registration_date AS "Registration_Date",
          membership_status AS "Membership_Status"
        FROM public.member
        ORDER BY member_id ASC
      `);
      return res.json(rows);
    }
    return res.json(
      memStore.tables.member
        .map((m) => ({
          Member_ID: m.member_id,
          First_Name: m.first_name,
          Last_Name: m.last_name,
          Email: m.email,
          Phone: m.phone,
          Registration_Date: m.registration_date,
          Membership_Status: m.membership_status
        }))
        .sort((a, b) => a.Member_ID - b.Member_ID)
    );
  } catch (err) {
    return res.status(500).json({ error: translatePgError(err) });
  }
});

app.post('/api/members', requireAuth, requireAdmin, async (req, res) => {
  const {
    First_Name,
    Last_Name,
    Email,
    Phone,
    Registration_Date,
    Membership_Status = 'Active',
    Password
  } = req.body || {};

  if (!Password || String(Password).length < 4) {
    return res.status(400).json({ error: 'Password (at least 4 characters) is required for new members.' });
  }

  try {
    const hashedPassword = await bcrypt.hash(String(Password), BCRYPT_ROUNDS);

    if (await isPostgresActive()) {
      const { rows } = await pool.query(
        `INSERT INTO public.member (first_name, last_name, email, phone, registration_date, membership_status, hashed_password)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING
           member_id AS "Member_ID", first_name AS "First_Name", last_name AS "Last_Name",
           email AS "Email", phone AS "Phone", registration_date AS "Registration_Date",
           membership_status AS "Membership_Status"`,
        [
          String(First_Name).trim(),
          String(Last_Name).trim(),
          String(Email).trim(),
          String(Phone).trim(),
          Registration_Date || getTodayISO(),
          Membership_Status,
          hashedPassword
        ]
      );
      return res.status(201).json(rows[0]);
    }

    const newId = nextSeq('member', 'member_id');
    const rec = {
      member_id: newId,
      first_name: String(First_Name).trim(),
      last_name: String(Last_Name).trim(),
      email: String(Email).trim(),
      phone: String(Phone).trim(),
      registration_date: Registration_Date || getTodayISO(),
      membership_status: Membership_Status,
      hashed_password: hashedPassword
    };
    memStore.tables.member.push(rec);
    return res.status(201).json({
      Member_ID: rec.member_id,
      First_Name: rec.first_name,
      Last_Name: rec.last_name,
      Email: rec.email,
      Phone: rec.phone,
      Registration_Date: rec.registration_date,
      Membership_Status: rec.membership_status
    });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.put('/api/members/:id', requireAuth, requireAdmin, async (req, res) => {
  const memberId = Number(req.params.id);
  const { First_Name, Last_Name, Email, Phone, Registration_Date, Membership_Status, Password } =
    req.body || {};

  try {
    const newHash =
      Password && String(Password).trim().length > 0
        ? await bcrypt.hash(String(Password), BCRYPT_ROUNDS)
        : null;

    if (await isPostgresActive()) {
      const { rows } = await pool.query(
        `UPDATE public.member
         SET first_name = $1, last_name = $2, email = $3, phone = $4,
             registration_date = $5, membership_status = $6,
             hashed_password = COALESCE($7, hashed_password)
         WHERE member_id = $8
         RETURNING
           member_id AS "Member_ID", first_name AS "First_Name", last_name AS "Last_Name",
           email AS "Email", phone AS "Phone", registration_date AS "Registration_Date",
           membership_status AS "Membership_Status"`,
        [
          String(First_Name).trim(),
          String(Last_Name).trim(),
          String(Email).trim(),
          String(Phone).trim(),
          Registration_Date,
          Membership_Status,
          newHash,
          memberId
        ]
      );
      return res.json(rows[0]);
    }

    const idx = memStore.tables.member.findIndex((m) => m.member_id === memberId);
    if (idx === -1) return res.status(404).json({ error: 'Member not found.' });
    memStore.tables.member[idx] = {
      ...memStore.tables.member[idx],
      member_id: memberId,
      first_name: String(First_Name).trim(),
      last_name: String(Last_Name).trim(),
      email: String(Email).trim(),
      phone: String(Phone).trim(),
      registration_date: Registration_Date,
      membership_status: Membership_Status,
      hashed_password: newHash || memStore.tables.member[idx].hashed_password
    };
    const r = memStore.tables.member[idx];
    return res.json({
      Member_ID: r.member_id,
      First_Name: r.first_name,
      Last_Name: r.last_name,
      Email: r.email,
      Phone: r.phone,
      Registration_Date: r.registration_date,
      Membership_Status: r.membership_status
    });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.delete('/api/members/:id', requireAuth, requireAdmin, async (req, res) => {
  const memberId = Number(req.params.id);
  try {
    if (await isPostgresActive()) {
      await pool.query(`DELETE FROM public.member WHERE member_id = $1`, [memberId]);
      return res.json({ deletedId: memberId });
    }
    if (memStore.tables.loan.some((l) => l.member_id === memberId)) {
      return res.status(400).json({
        error: `Cannot delete Member #${memberId}: member has loan history in public.loan.`
      });
    }
    memStore.tables.member = memStore.tables.member.filter((m) => m.member_id !== memberId);
    return res.json({ deletedId: memberId });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

/* ==========================================================================
   7. Authors, Publishers & Categories (`AUTHOR`, `PUBLISHER`, `CATEGORY`)
   ========================================================================== */

app.get('/api/authors', requireAuth, async (_req, res) => {
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(`
        SELECT
          a.author_id AS "Author_ID",
          a.first_name AS "First_Name",
          a.last_name AS "Last_Name",
          a.nationality AS "Nationality",
          a.birth_year AS "Birth_Year",
          COUNT(ba.book_id)::int AS "Book_Count"
        FROM public.author a
        LEFT JOIN public.book_author ba ON ba.author_id = a.author_id
        GROUP BY a.author_id
        ORDER BY a.author_id ASC
      `);
      return res.json(rows);
    }
    return res.json(
      memStore.tables.author
        .map((a) => ({
          Author_ID: a.author_id,
          First_Name: a.first_name,
          Last_Name: a.last_name,
          Nationality: a.nationality,
          Birth_Year: a.birth_year,
          Book_Count: memStore.tables.book_author.filter((ba) => ba.author_id === a.author_id).length
        }))
        .sort((a, b) => a.Author_ID - b.Author_ID)
    );
  } catch (err) {
    return res.status(500).json({ error: translatePgError(err) });
  }
});

app.post('/api/authors', requireAuth, requireAdmin, async (req, res) => {
  const { First_Name, Last_Name, Nationality = '', Birth_Year = null } = req.body || {};
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(
        `INSERT INTO public.author (first_name, last_name, nationality, birth_year)
         VALUES ($1, $2, $3, $4)
         RETURNING author_id AS "Author_ID", first_name AS "First_Name", last_name AS "Last_Name",
                   nationality AS "Nationality", birth_year AS "Birth_Year"`,
        [
          String(First_Name).trim(),
          String(Last_Name).trim(),
          String(Nationality).trim(),
          Birth_Year ? Number(Birth_Year) : null
        ]
      );
      return res.status(201).json({ ...rows[0], Book_Count: 0 });
    }
    const newId = nextSeq('author', 'author_id');
    const rec = {
      author_id: newId,
      first_name: String(First_Name).trim(),
      last_name: String(Last_Name).trim(),
      nationality: String(Nationality).trim(),
      birth_year: Birth_Year ? Number(Birth_Year) : null
    };
    memStore.tables.author.push(rec);
    return res.status(201).json({
      Author_ID: rec.author_id,
      First_Name: rec.first_name,
      Last_Name: rec.last_name,
      Nationality: rec.nationality,
      Birth_Year: rec.birth_year,
      Book_Count: 0
    });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.put('/api/authors/:id', requireAuth, requireAdmin, async (req, res) => {
  const authorId = Number(req.params.id);
  const { First_Name, Last_Name, Nationality = '', Birth_Year = null } = req.body || {};
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(
        `UPDATE public.author
         SET first_name = $1, last_name = $2, nationality = $3, birth_year = $4
         WHERE author_id = $5
         RETURNING author_id AS "Author_ID", first_name AS "First_Name", last_name AS "Last_Name",
                   nationality AS "Nationality", birth_year AS "Birth_Year"`,
        [
          String(First_Name).trim(),
          String(Last_Name).trim(),
          String(Nationality).trim(),
          Birth_Year ? Number(Birth_Year) : null,
          authorId
        ]
      );
      return res.json(rows[0]);
    }
    const idx = memStore.tables.author.findIndex((a) => a.author_id === authorId);
    if (idx === -1) return res.status(404).json({ error: 'Author not found.' });
    memStore.tables.author[idx] = {
      author_id: authorId,
      first_name: String(First_Name).trim(),
      last_name: String(Last_Name).trim(),
      nationality: String(Nationality).trim(),
      birth_year: Birth_Year ? Number(Birth_Year) : null
    };
    const r = memStore.tables.author[idx];
    return res.json({
      Author_ID: r.author_id,
      First_Name: r.first_name,
      Last_Name: r.last_name,
      Nationality: r.nationality,
      Birth_Year: r.birth_year
    });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.delete('/api/authors/:id', requireAuth, requireAdmin, async (req, res) => {
  const authorId = Number(req.params.id);
  try {
    if (await isPostgresActive()) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`DELETE FROM public.book_author WHERE author_id = $1`, [authorId]);
        await client.query(`DELETE FROM public.author WHERE author_id = $1`, [authorId]);
        await client.query('COMMIT');
        return res.json({ deletedId: authorId });
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }
    }
    memStore.tables.book_author = memStore.tables.book_author.filter((ba) => ba.author_id !== authorId);
    memStore.tables.author = memStore.tables.author.filter((a) => a.author_id !== authorId);
    return res.json({ deletedId: authorId });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.get('/api/publishers', requireAuth, async (_req, res) => {
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(`
        SELECT
          p.publisher_id AS "Publisher_ID",
          p.publisher_name AS "Publisher_Name",
          p.address AS "Address",
          p.contact_email AS "Contact_Email",
          COUNT(b.book_id)::int AS "Book_Count"
        FROM public.publisher p
        LEFT JOIN public.book b ON b.publisher_id = p.publisher_id
        GROUP BY p.publisher_id
        ORDER BY p.publisher_id ASC
      `);
      return res.json(rows);
    }
    return res.json(
      memStore.tables.publisher
        .map((p) => ({
          Publisher_ID: p.publisher_id,
          Publisher_Name: p.publisher_name,
          Address: p.address,
          Contact_Email: p.contact_email,
          Book_Count: memStore.tables.book.filter((b) => b.publisher_id === p.publisher_id).length
        }))
        .sort((a, b) => a.Publisher_ID - b.Publisher_ID)
    );
  } catch (err) {
    return res.status(500).json({ error: translatePgError(err) });
  }
});

app.post('/api/publishers', requireAuth, requireAdmin, async (req, res) => {
  const { Publisher_Name, Address, Contact_Email } = req.body || {};
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(
        `INSERT INTO public.publisher (publisher_name, address, contact_email)
         VALUES ($1, $2, $3)
         RETURNING publisher_id AS "Publisher_ID", publisher_name AS "Publisher_Name",
                   address AS "Address", contact_email AS "Contact_Email"`,
        [String(Publisher_Name).trim(), String(Address).trim(), String(Contact_Email).trim()]
      );
      return res.status(201).json({ ...rows[0], Book_Count: 0 });
    }
    const newId = nextSeq('publisher', 'publisher_id');
    const rec = {
      publisher_id: newId,
      publisher_name: String(Publisher_Name).trim(),
      address: String(Address).trim(),
      contact_email: String(Contact_Email).trim()
    };
    memStore.tables.publisher.push(rec);
    return res.status(201).json({
      Publisher_ID: rec.publisher_id,
      Publisher_Name: rec.publisher_name,
      Address: rec.address,
      Contact_Email: rec.contact_email,
      Book_Count: 0
    });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.put('/api/publishers/:id', requireAuth, requireAdmin, async (req, res) => {
  const pubId = Number(req.params.id);
  const { Publisher_Name, Address, Contact_Email } = req.body || {};
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(
        `UPDATE public.publisher
         SET publisher_name = $1, address = $2, contact_email = $3
         WHERE publisher_id = $4
         RETURNING publisher_id AS "Publisher_ID", publisher_name AS "Publisher_Name",
                   address AS "Address", contact_email AS "Contact_Email"`,
        [String(Publisher_Name).trim(), String(Address).trim(), String(Contact_Email).trim(), pubId]
      );
      return res.json(rows[0]);
    }
    const idx = memStore.tables.publisher.findIndex((p) => p.publisher_id === pubId);
    if (idx === -1) return res.status(404).json({ error: 'Publisher not found.' });
    memStore.tables.publisher[idx] = {
      publisher_id: pubId,
      publisher_name: String(Publisher_Name).trim(),
      address: String(Address).trim(),
      contact_email: String(Contact_Email).trim()
    };
    const r = memStore.tables.publisher[idx];
    return res.json({
      Publisher_ID: r.publisher_id,
      Publisher_Name: r.publisher_name,
      Address: r.address,
      Contact_Email: r.contact_email
    });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.delete('/api/publishers/:id', requireAuth, requireAdmin, async (req, res) => {
  const pubId = Number(req.params.id);
  try {
    if (await isPostgresActive()) {
      await pool.query(`DELETE FROM public.publisher WHERE publisher_id = $1`, [pubId]);
      return res.json({ deletedId: pubId });
    }
    if (memStore.tables.book.some((b) => b.publisher_id === pubId)) {
      return res.status(400).json({
        error: `Cannot delete Publisher #${pubId}: catalog books reference this publisher.`
      });
    }
    memStore.tables.publisher = memStore.tables.publisher.filter((p) => p.publisher_id !== pubId);
    return res.json({ deletedId: pubId });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.get('/api/categories', requireAuth, async (_req, res) => {
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(`
        SELECT
          c.category_id AS "Category_ID",
          c.category_name AS "Category_Name",
          c.description AS "Description",
          COUNT(b.book_id)::int AS "Book_Count"
        FROM public.category c
        LEFT JOIN public.book b ON b.category_id = c.category_id
        GROUP BY c.category_id
        ORDER BY c.category_id ASC
      `);
      return res.json(rows);
    }
    return res.json(
      memStore.tables.category
        .map((c) => ({
          Category_ID: c.category_id,
          Category_Name: c.category_name,
          Description: c.description,
          Book_Count: memStore.tables.book.filter((b) => b.category_id === c.category_id).length
        }))
        .sort((a, b) => a.Category_ID - b.Category_ID)
    );
  } catch (err) {
    return res.status(500).json({ error: translatePgError(err) });
  }
});

app.post('/api/categories', requireAuth, requireAdmin, async (req, res) => {
  const { Category_Name, Description = '' } = req.body || {};
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(
        `INSERT INTO public.category (category_name, description)
         VALUES ($1, $2)
         RETURNING category_id AS "Category_ID", category_name AS "Category_Name", description AS "Description"`,
        [String(Category_Name).trim(), String(Description).trim()]
      );
      return res.status(201).json({ ...rows[0], Book_Count: 0 });
    }
    const newId = nextSeq('category', 'category_id');
    const rec = {
      category_id: newId,
      category_name: String(Category_Name).trim(),
      description: String(Description).trim()
    };
    memStore.tables.category.push(rec);
    return res.status(201).json({
      Category_ID: rec.category_id,
      Category_Name: rec.category_name,
      Description: rec.description,
      Book_Count: 0
    });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.put('/api/categories/:id', requireAuth, requireAdmin, async (req, res) => {
  const catId = Number(req.params.id);
  const { Category_Name, Description = '' } = req.body || {};
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(
        `UPDATE public.category
         SET category_name = $1, description = $2
         WHERE category_id = $3
         RETURNING category_id AS "Category_ID", category_name AS "Category_Name", description AS "Description"`,
        [String(Category_Name).trim(), String(Description).trim(), catId]
      );
      return res.json(rows[0]);
    }
    const idx = memStore.tables.category.findIndex((c) => c.category_id === catId);
    if (idx === -1) return res.status(404).json({ error: 'Category not found.' });
    memStore.tables.category[idx] = {
      category_id: catId,
      category_name: String(Category_Name).trim(),
      description: String(Description).trim()
    };
    const r = memStore.tables.category[idx];
    return res.json({
      Category_ID: r.category_id,
      Category_Name: r.category_name,
      Description: r.description
    });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.delete('/api/categories/:id', requireAuth, requireAdmin, async (req, res) => {
  const catId = Number(req.params.id);
  try {
    if (await isPostgresActive()) {
      await pool.query(`DELETE FROM public.category WHERE category_id = $1`, [catId]);
      return res.json({ deletedId: catId });
    }
    if (memStore.tables.book.some((b) => b.category_id === catId)) {
      return res.status(400).json({
        error: `Cannot delete Category #${catId}: catalog books reference this category.`
      });
    }
    memStore.tables.category = memStore.tables.category.filter((c) => c.category_id !== catId);
    return res.json({ deletedId: catId });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

/* ==========================================================================
   8. Employees (`EMPLOYEE` — Admin Only)
   ========================================================================== */

app.get('/api/employees', requireAuth, requireAdmin, async (_req, res) => {
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(`
        SELECT
          employee_id AS "Employee_ID",
          first_name AS "First_Name",
          last_name AS "Last_Name",
          "position" AS "Position",
          hire_date AS "Hire_Date",
          email AS "Email"
        FROM public.employee
        ORDER BY employee_id ASC
      `);
      return res.json(rows);
    }
    return res.json(
      memStore.tables.employee
        .map((e) => ({
          Employee_ID: e.employee_id,
          First_Name: e.first_name,
          Last_Name: e.last_name,
          Position: e.position,
          Hire_Date: e.hire_date,
          Email: e.email
        }))
        .sort((a, b) => a.Employee_ID - b.Employee_ID)
    );
  } catch (err) {
    return res.status(500).json({ error: translatePgError(err) });
  }
});

app.post('/api/employees', requireAuth, requireAdmin, async (req, res) => {
  const { First_Name, Last_Name, Position, Hire_Date, Email, Password } = req.body || {};

  if (!Password || String(Password).length < 4) {
    return res.status(400).json({ error: 'Password (at least 4 characters) is required for new staff.' });
  }

  try {
    const hashedPassword = await bcrypt.hash(String(Password), BCRYPT_ROUNDS);

    if (await isPostgresActive()) {
      const { rows } = await pool.query(
        `INSERT INTO public.employee (first_name, last_name, "position", hire_date, email, hashed_password)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING employee_id AS "Employee_ID", first_name AS "First_Name", last_name AS "Last_Name",
                   "position" AS "Position", hire_date AS "Hire_Date", email AS "Email"`,
        [
          String(First_Name).trim(),
          String(Last_Name).trim(),
          String(Position).trim(),
          Hire_Date || getTodayISO(),
          String(Email).trim(),
          hashedPassword
        ]
      );
      return res.status(201).json(rows[0]);
    }
    const newId = nextSeq('employee', 'employee_id');
    const rec = {
      employee_id: newId,
      first_name: String(First_Name).trim(),
      last_name: String(Last_Name).trim(),
      position: String(Position).trim(),
      hire_date: Hire_Date || getTodayISO(),
      email: String(Email).trim(),
      hashed_password: hashedPassword
    };
    memStore.tables.employee.push(rec);
    return res.status(201).json({
      Employee_ID: rec.employee_id,
      First_Name: rec.first_name,
      Last_Name: rec.last_name,
      Position: rec.position,
      Hire_Date: rec.hire_date,
      Email: rec.email
    });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.put('/api/employees/:id', requireAuth, requireAdmin, async (req, res) => {
  const empId = Number(req.params.id);
  const { First_Name, Last_Name, Position, Hire_Date, Email, Password } = req.body || {};
  try {
    const newHash =
      Password && String(Password).trim().length > 0
        ? await bcrypt.hash(String(Password), BCRYPT_ROUNDS)
        : null;

    if (await isPostgresActive()) {
      const { rows } = await pool.query(
        `UPDATE public.employee
         SET first_name = $1, last_name = $2, "position" = $3, hire_date = $4, email = $5,
             hashed_password = COALESCE($6, hashed_password)
         WHERE employee_id = $7
         RETURNING employee_id AS "Employee_ID", first_name AS "First_Name", last_name AS "Last_Name",
                   "position" AS "Position", hire_date AS "Hire_Date", email AS "Email"`,
        [
          String(First_Name).trim(),
          String(Last_Name).trim(),
          String(Position).trim(),
          Hire_Date,
          String(Email).trim(),
          newHash,
          empId
        ]
      );
      return res.json(rows[0]);
    }
    const idx = memStore.tables.employee.findIndex((e) => e.employee_id === empId);
    if (idx === -1) return res.status(404).json({ error: 'Employee not found.' });
    memStore.tables.employee[idx] = {
      ...memStore.tables.employee[idx],
      employee_id: empId,
      first_name: String(First_Name).trim(),
      last_name: String(Last_Name).trim(),
      position: String(Position).trim(),
      hire_date: Hire_Date,
      email: String(Email).trim(),
      hashed_password: newHash || memStore.tables.employee[idx].hashed_password
    };
    const r = memStore.tables.employee[idx];
    return res.json({
      Employee_ID: r.employee_id,
      First_Name: r.first_name,
      Last_Name: r.last_name,
      Position: r.position,
      Hire_Date: r.hire_date,
      Email: r.email
    });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

app.delete('/api/employees/:id', requireAuth, requireAdmin, async (req, res) => {
  const empId = Number(req.params.id);
  try {
    if (await isPostgresActive()) {
      await pool.query(`DELETE FROM public.employee WHERE employee_id = $1`, [empId]);
      return res.json({ deletedId: empId });
    }
    if (memStore.tables.loan.some((l) => l.employee_id === empId)) {
      return res.status(400).json({
        error: `Cannot delete Employee #${empId}: staff member is referenced on loans in public.loan.`
      });
    }
    memStore.tables.employee = memStore.tables.employee.filter((e) => e.employee_id !== empId);
    return res.json({ deletedId: empId });
  } catch (err) {
    return res.status(400).json({ error: translatePgError(err) });
  }
});

/* ==========================================================================
   9. Analytical SQL Reports (`/api/reports/*` — Admin Only)
   ========================================================================== */

app.get('/api/reports/circulation', requireAuth, requireAdmin, async (_req, res) => {
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(`
        SELECT 
            l.Loan_ID AS "Loan_ID",
            m.First_Name || ' ' || m.Last_Name AS "Member_Name",
            b.Title AS "Book_Title",
            a.First_Name || ' ' || a.Last_Name AS "Author_Name",
            p.Publisher_Name AS "Publisher_Name",
            p.Address AS "Publisher_Location",
            e.First_Name || ' ' || e.Last_Name AS "Processed_By",
            l.Borrow_Date AS "Borrow_Date",
            l.Due_Date AS "Due_Date",
            COALESCE(CAST(l.Return_Date AS VARCHAR), 'Not Returned Yet') AS "Return_Status"
        FROM LOAN l
        INNER JOIN MEMBER m ON l.Member_ID = m.Member_ID
        INNER JOIN BOOK_COPY bc ON l.Copy_ID = bc.Copy_ID
        INNER JOIN BOOK b ON bc.Book_ID = b.Book_ID
        INNER JOIN BOOK_AUTHOR ba ON b.Book_ID = ba.Book_ID
        INNER JOIN AUTHOR a ON ba.Author_ID = a.Author_ID
        INNER JOIN PUBLISHER p ON b.Publisher_ID = p.Publisher_ID
        INNER JOIN EMPLOYEE e ON l.Employee_ID = e.Employee_ID
        ORDER BY l.Loan_ID ASC
      `);
      return res.json(rows);
    }

    const { loan, member, book_copy, book, book_author, author, publisher, employee } =
      memStore.tables;
    const rows = [];
    for (const l of loan) {
      const m = member.find((x) => x.member_id === l.member_id);
      const bc = book_copy.find((x) => x.copy_id === l.copy_id);
      const b = bc ? book.find((x) => x.book_id === bc.book_id) : null;
      const baList = b ? book_author.filter((x) => x.book_id === b.book_id) : [];
      const p = b ? publisher.find((x) => x.publisher_id === b.publisher_id) : null;
      const e = employee.find((x) => x.employee_id === l.employee_id);
      if (!m || !bc || !b || !p || !e) continue;
      for (const ba of baList) {
        const a = author.find((x) => x.author_id === ba.author_id);
        if (!a) continue;
        rows.push({
          Loan_ID: l.loan_id,
          Member_Name: `${m.first_name} ${m.last_name}`,
          Book_Title: b.title,
          Author_Name: `${a.first_name} ${a.last_name}`,
          Publisher_Name: p.publisher_name,
          Publisher_Location: p.address,
          Processed_By: `${e.first_name} ${e.last_name}`,
          Borrow_Date: l.borrow_date,
          Due_Date: l.due_date,
          Return_Status: l.return_date ? String(l.return_date) : 'Not Returned Yet'
        });
      }
    }
    rows.sort((a, b) => a.Loan_ID - b.Loan_ID);
    return res.json(rows);
  } catch (err) {
    return res.status(500).json({ error: translatePgError(err) });
  }
});

app.get('/api/reports/member-summary', requireAuth, requireAdmin, async (_req, res) => {
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(`
        SELECT 
            m.Member_ID AS "Member_ID",
            m.First_Name || ' ' || m.Last_Name AS "Member_Name",
            m.Email AS "Email",
            m.Membership_Status AS "Membership_Status",
            COUNT(l.Loan_ID)::int AS "Total_Books_Borrowed",
            COALESCE(SUM(f.Fine_Amount), 0.00)::float AS "Total_Fine_Amount"
        FROM MEMBER m
        LEFT JOIN LOAN l ON m.Member_ID = l.Member_ID
        LEFT JOIN FINE f ON l.Loan_ID = f.Loan_ID
        GROUP BY 
            m.Member_ID, 
            m.First_Name, 
            m.Last_Name, 
            m.Email, 
            m.Membership_Status
        ORDER BY 
            "Total_Fine_Amount" DESC, 
            "Total_Books_Borrowed" DESC, 
            "Member_Name" ASC
      `);
      return res.json(rows);
    }

    const { member, loan, fine } = memStore.tables;
    const rows = member.map((m) => {
      const mLoans = loan.filter((l) => l.member_id === m.member_id);
      const totalFine = mLoans.reduce((sum, l) => {
        const f = fine.find((x) => x.loan_id === l.loan_id);
        return sum + (f ? Number(f.fine_amount || 0) : 0);
      }, 0);
      return {
        Member_ID: m.member_id,
        Member_Name: `${m.first_name} ${m.last_name}`,
        Email: m.email,
        Membership_Status: m.membership_status,
        Total_Books_Borrowed: mLoans.length,
        Total_Fine_Amount: Number(totalFine.toFixed(2))
      };
    });
    rows.sort(
      (a, b) =>
        b.Total_Fine_Amount - a.Total_Fine_Amount ||
        b.Total_Books_Borrowed - a.Total_Books_Borrowed ||
        a.Member_Name.localeCompare(b.Member_Name)
    );
    return res.json(rows);
  } catch (err) {
    return res.status(500).json({ error: translatePgError(err) });
  }
});

app.get('/api/reports/high-fines', requireAuth, requireAdmin, async (_req, res) => {
  try {
    if (await isPostgresActive()) {
      const { rows } = await pool.query(`
        SELECT 
            m.Member_ID AS "Member_ID",
            m.First_Name || ' ' || m.Last_Name AS "Member_Name",
            m.Email AS "Email",
            m.Phone AS "Phone",
            (
                SELECT SUM(f2.Fine_Amount)::float
                FROM LOAN l2
                JOIN FINE f2 ON l2.Loan_ID = f2.Loan_ID
                WHERE l2.Member_ID = m.Member_ID
            ) AS "Member_Total_Fine"
        FROM MEMBER m
        WHERE m.Member_ID IN (
            SELECT l.Member_ID
            FROM LOAN l
            JOIN FINE f ON l.Loan_ID = f.Loan_ID
            WHERE f.Fine_Amount > (
                SELECT AVG(Fine_Amount) 
                FROM FINE
            )
        )
        ORDER BY "Member_Total_Fine" DESC
      `);
      return res.json(rows);
    }

    const { member, loan, fine } = memStore.tables;
    const avgFine =
      fine.length > 0
        ? fine.reduce((s, f) => s + Number(f.fine_amount || 0), 0) / fine.length
        : 0;

    const matchingMemberIds = new Set(
      fine
        .filter((f) => Number(f.fine_amount || 0) > avgFine)
        .map((f) => {
          const ln = loan.find((l) => l.loan_id === f.loan_id);
          return ln ? ln.member_id : null;
        })
        .filter(Boolean)
    );

    const rows = member
      .filter((m) => matchingMemberIds.has(m.member_id))
      .map((m) => {
        const mLoans = loan.filter((l) => l.member_id === m.member_id);
        const totalFine = mLoans.reduce((sum, l) => {
          const f = fine.find((x) => x.loan_id === l.loan_id);
          return sum + (f ? Number(f.fine_amount || 0) : 0);
        }, 0);
        return {
          Member_ID: m.member_id,
          Member_Name: `${m.first_name} ${m.last_name}`,
          Email: m.email,
          Phone: m.phone,
          Member_Total_Fine: Number(totalFine.toFixed(2))
        };
      })
      .sort((a, b) => b.Member_Total_Fine - a.Member_Total_Fine);

    return res.json(rows);
  } catch (err) {
    return res.status(500).json({ error: translatePgError(err) });
  }
});

/* ==========================================================================
   Serve Static Frontend (`index.html`, `css/`, `js/`)
   ========================================================================== */

app.use('/css', express.static(path.join(__dirname, 'css')));
app.use('/js', express.static(path.join(__dirname, 'js')));
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, '0.0.0.0', async () => {
  const livePg = await isPostgresActive();
  console.log(`Atheneum server listening on http://localhost:${PORT}`);
  if (livePg) {
    console.log(`Connected to PostgreSQL 17 (${process.env.PGHOST || '127.0.0.1'}:${process.env.PGPORT || 5433}/library).`);
  } else {
    console.log(
      'PostgreSQL container not detected yet — serving directly from database.sql and watching for PostgreSQL.'
    );
  }
});
