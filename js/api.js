/**
 * Centralized REST API Service Module (api.js)
 *
 * Strictly decoupled data-access layer for the Library Management System.
 * - Pre-configured for REST endpoints (`fetch('/api/...')`) with Bearer/Session auth headers.
 * - Out-of-the-box relational mock store (persisted in sessionStorage) aligned 1:1 with the
 *   10-table PostgreSQL schema so the interface runs immediately prior to backend wiring.
 *
 * TO CONNECT YOUR BACKEND:
 *   Set `API_CONFIG.useMockData = false` and adjust `API_CONFIG.baseUrl` if hosted on another port.
 */

const API_CONFIG = {
  baseUrl: '/api',
  useMockData: window.location.protocol === 'file:',
  mockLatencyMs: 40,
  dbStorageKey: 'lms_341_mock_db_v2',
  sessionStorageKey: 'lms_341_auth_session_v2'
};

/* ==========================================================================
   Internal Storage, Date, and HTTP Transport Helpers
   ========================================================================== */

function getTodayISO() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function loadMockDB() {
  try {
    const raw = sessionStorage.getItem(API_CONFIG.dbStorageKey);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch (_) {
    // Fallback to in-memory seed if sessionStorage is restricted
  }
  const seeded = deepClone(window.MOCK_SEED_DATA);
  saveMockDB(seeded);
  return seeded;
}

function saveMockDB(db) {
  try {
    sessionStorage.setItem(API_CONFIG.dbStorageKey, JSON.stringify(db));
  } catch (_) {
    window.__FALLBACK_MOCK_DB = db;
  }
}

function waitMock() {
  if (!API_CONFIG.mockLatencyMs) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, API_CONFIG.mockLatencyMs));
}

function nextId(collection, key, fallbackStart = 1) {
  if (!collection || collection.length === 0) return fallbackStart;
  return Math.max(...collection.map((item) => Number(item[key]) || 0)) + 1;
}

function getSession() {
  try {
    const raw = sessionStorage.getItem(API_CONFIG.sessionStorageKey);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function saveSession(sessionObj) {
  try {
    if (!sessionObj) {
      sessionStorage.removeItem(API_CONFIG.sessionStorageKey);
    } else {
      sessionStorage.setItem(API_CONFIG.sessionStorageKey, JSON.stringify(sessionObj));
    }
  } catch (_) {
    // Ignore storage errors
  }
}

/**
 * Core HTTP Fetch Wrapper with Bearer Token & Session Cookie Support
 */
async function apiRequest(endpoint, options = {}) {
  const session = getSession();
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...(session && session.token ? { Authorization: `Bearer ${session.token}` } : {}),
    ...(options.headers || {})
  };

  const response = await fetch(`${API_CONFIG.baseUrl}${endpoint}`, {
    credentials: 'include',
    ...options,
    headers
  });

  if (response.status === 204) {
    return null;
  }

  let payload = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    payload = await response.json();
  } else {
    const text = await response.text();
    payload = text ? { message: text } : null;
  }

  if (!response.ok) {
    if (response.status === 401 && endpoint !== '/login') {
      saveSession(null);
    }
    const errMessage =
      (payload && (payload.error || payload.message || payload.detail)) ||
      `Request failed with status ${response.status}`;
    throw new Error(errMessage);
  }

  return payload;
}

/* ==========================================================================
   Relational View Hydrators (Mock SQL JOIN Equivalents)
   ========================================================================== */

function hydrateBooks(db) {
  const categoryMap = new Map(db.CATEGORY.map((c) => [Number(c.Category_ID), c]));
  const publisherMap = new Map(db.PUBLISHER.map((p) => [Number(p.Publisher_ID), p]));
  const authorMap = new Map(db.AUTHOR.map((a) => [Number(a.Author_ID), a]));

  return db.BOOK.map((book) => {
    const bookId = Number(book.Book_ID);
    const cat = categoryMap.get(Number(book.Category_ID));
    const pub = publisherMap.get(Number(book.Publisher_ID));

    const authorIds = db.BOOK_AUTHOR
      .filter((ba) => Number(ba.Book_ID) === bookId)
      .map((ba) => Number(ba.Author_ID));

    const authorObjects = authorIds
      .map((aid) => authorMap.get(aid))
      .filter(Boolean);

    const authorsFormatted = authorObjects
      .map((a) => `${a.First_Name} ${a.Last_Name}`)
      .join(', ');

    const copies = db.BOOK_COPY.filter((cp) => Number(cp.Book_ID) === bookId);
    const availableCopies = copies.filter((cp) => cp.Copy_Status === 'Available').length;

    return {
      ...book,
      Category_Name: cat ? cat.Category_Name : 'Uncategorized',
      Publisher_Name: pub ? pub.Publisher_Name : 'Unknown Publisher',
      Author_IDs: authorIds,
      Authors: authorsFormatted || 'Unassigned',
      Total_Copies: copies.length,
      Available_Copies: availableCopies
    };
  }).sort((a, b) => Number(a.Book_ID) - Number(b.Book_ID));
}

function hydrateCopies(db) {
  const bookMap = new Map(db.BOOK.map((b) => [Number(b.Book_ID), b]));
  return db.BOOK_COPY.map((copy) => {
    const book = bookMap.get(Number(copy.Book_ID));
    return {
      ...copy,
      Book_Title: book ? book.Title : `Book #${copy.Book_ID}`,
      ISBN: book ? book.ISBN : ''
    };
  }).sort((a, b) => Number(a.Copy_ID) - Number(b.Copy_ID));
}

function hydrateLoans(db) {
  const today = getTodayISO();
  const memberMap = new Map(db.MEMBER.map((m) => [Number(m.Member_ID), m]));
  const copyMap = new Map(db.BOOK_COPY.map((c) => [Number(c.Copy_ID), c]));
  const bookMap = new Map(db.BOOK.map((b) => [Number(b.Book_ID), b]));
  const empMap = new Map(db.EMPLOYEE.map((e) => [Number(e.Employee_ID), e]));

  return db.LOAN.map((loan) => {
    const member = memberMap.get(Number(loan.Member_ID));
    const copy = copyMap.get(Number(loan.Copy_ID));
    const book = copy ? bookMap.get(Number(copy.Book_ID)) : null;
    const emp = empMap.get(Number(loan.Employee_ID));

    const isReturned = Boolean(loan.Return_Date);
    const isOverdue = !isReturned && loan.Due_Date < today;
    const computedStatus = isReturned ? 'Returned' : isOverdue ? 'Overdue' : 'Borrowed';

    return {
      ...loan,
      Member_Name: member ? `${member.First_Name} ${member.Last_Name}` : `Member #${loan.Member_ID}`,
      Member_Email: member ? member.Email : '',
      Barcode: copy ? copy.Barcode : `COPY-${loan.Copy_ID}`,
      Book_ID: book ? book.Book_ID : null,
      Book_Title: book ? book.Title : 'Unknown Title',
      Employee_Name: emp ? `${emp.First_Name} ${emp.Last_Name}` : `Employee #${loan.Employee_ID}`,
      Loan_Status: computedStatus
    };
  }).sort((a, b) => Number(b.Loan_ID) - Number(a.Loan_ID));
}

function hydrateFines(db) {
  const loansHydrated = hydrateLoans(db);
  const loanMap = new Map(loansHydrated.map((l) => [Number(l.Loan_ID), l]));

  return db.FINE.map((fine) => {
    const loan = loanMap.get(Number(fine.Loan_ID));
    return {
      ...fine,
      Fine_Amount: Number(fine.Fine_Amount),
      Member_ID: loan ? Number(loan.Member_ID) : null,
      Member_Name: loan ? loan.Member_Name : 'Unknown Member',
      Book_Title: loan ? loan.Book_Title : 'Unknown Book',
      Barcode: loan ? loan.Barcode : ''
    };
  }).sort((a, b) => Number(b.Fine_ID) - Number(a.Fine_ID));
}

/* ==========================================================================
   1. Authentication & Session Endpoints
   ========================================================================== */

async function login({ username, password, portal = 'member' }) {
  if (!API_CONFIG.useMockData) {
    const session = await apiRequest('/login', {
      method: 'POST',
      body: JSON.stringify({ username, password, portal })
    });
    saveSession(session);
    return session;
  }

  await waitMock();
  const db = loadMockDB();
  const cleanUser = String(username || '').trim().toLowerCase();

  if (!cleanUser || !password) {
    throw new Error('Please enter both your username and password.');
  }

  let resolvedSession = null;

  if (portal === 'admin') {
    const matchedEmp =
      db.EMPLOYEE.find(
        (e) =>
          e.Email.toLowerCase() === cleanUser ||
          e.Email.split('@')[0].toLowerCase() === cleanUser ||
          `${e.First_Name}.${e.Last_Name}`.toLowerCase() === cleanUser
      ) || db.EMPLOYEE[0];

    resolvedSession = {
      token: `jwt-admin-${matchedEmp.Employee_ID}`,
      user: {
        username: cleanUser,
        role: 'admin',
        displayName: `${matchedEmp.First_Name} ${matchedEmp.Last_Name}`,
        subtitle: matchedEmp.Position,
        email: matchedEmp.Email,
        employeeId: matchedEmp.Employee_ID,
        memberId: null
      }
    };
  } else {
    const matchedMember =
      db.MEMBER.find(
        (m) =>
          m.Email.toLowerCase() === cleanUser ||
          m.Email.split('@')[0].toLowerCase() === cleanUser ||
          `${m.First_Name}.${m.Last_Name}`.toLowerCase() === cleanUser ||
          String(m.Member_ID) === cleanUser
      ) || db.MEMBER[0];

    resolvedSession = {
      token: `jwt-member-${matchedMember.Member_ID}`,
      user: {
        username: cleanUser,
        role: 'member',
        displayName: `${matchedMember.First_Name} ${matchedMember.Last_Name}`,
        subtitle: `Card #${matchedMember.Member_ID} · ${matchedMember.Membership_Status} Member`,
        email: matchedMember.Email,
        employeeId: null,
        memberId: matchedMember.Member_ID
      }
    };
  }

  saveSession(resolvedSession);
  return resolvedSession;
}

async function logout() {
  if (!API_CONFIG.useMockData) {
    try {
      await apiRequest('/logout', { method: 'POST' });
    } catch (_) {
      // Clear local session regardless of network failure
    }
  }
  saveSession(null);
  return { ok: true };
}

async function switchDemoRole(role) {
  return login({
    username: role === 'admin' ? 'e.vance@library.university.edu' : 'clara.lin@university.edu',
    password: 'session-switch',
    portal: role
  });
}

async function resetMockDatabase() {
  await waitMock();
  const fresh = deepClone(window.MOCK_SEED_DATA);
  saveMockDB(fresh);
  return { ok: true };
}

/* ==========================================================================
   2. Dashboard Overview Endpoint
   ========================================================================== */

async function getDashboardSummary() {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/dashboard', { method: 'GET' });
  }

  await waitMock();
  const db = loadMockDB();
  const loans = hydrateLoans(db);
  const fines = hydrateFines(db);

  const totalBooks = db.BOOK.length;
  const totalCopies = db.BOOK_COPY.length;
  const availableCopies = db.BOOK_COPY.filter((c) => c.Copy_Status === 'Available').length;
  const activeLoans = loans.filter((l) => !l.Return_Date).length;
  const overdueLoans = loans.filter((l) => l.Loan_Status === 'Overdue').length;

  const unpaidFinesRecords = fines.filter((f) => f.Payment_Status === 'Unpaid');
  const unpaidFinesTotal = unpaidFinesRecords.reduce(
    (sum, f) => sum + (Number(f.Fine_Amount) || 0),
    0
  );

  const categoryBreakdown = db.CATEGORY.map((cat) => {
    const count = db.BOOK.filter((b) => Number(b.Category_ID) === Number(cat.Category_ID)).length;
    return {
      Category_ID: cat.Category_ID,
      Category_Name: cat.Category_Name,
      Book_Count: count
    };
  }).sort((a, b) => b.Book_Count - a.Book_Count);

  return {
    kpis: {
      totalBooks,
      totalCopies,
      availableCopies,
      activeLoans,
      overdueLoans,
      unpaidFinesTotal,
      unpaidFinesCount: unpaidFinesRecords.length,
      activeMembersCount: db.MEMBER.filter((m) => m.Membership_Status === 'Active').length
    },
    categoryBreakdown,
    recentLoans: loans.slice(0, 6)
  };
}

/* ==========================================================================
   3. Books & Catalog Endpoints (BOOK + BOOK_AUTHOR)
   ========================================================================== */

async function getBooks() {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/books', { method: 'GET' });
  }
  await waitMock();
  const db = loadMockDB();
  return hydrateBooks(db);
}

async function createBook(data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/books', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();

  const isbnClean = String(data.ISBN || '').trim();
  if (db.BOOK.some((b) => b.ISBN.toLowerCase() === isbnClean.toLowerCase())) {
    throw new Error(`A catalog record with ISBN "${isbnClean}" already exists.`);
  }

  const newId = nextId(db.BOOK, 'Book_ID', 1001);
  const newBook = {
    Book_ID: newId,
    Title: String(data.Title).trim(),
    ISBN: isbnClean,
    Publication_Year: Number(data.Publication_Year),
    Category_ID: Number(data.Category_ID),
    Publisher_ID: Number(data.Publisher_ID)
  };

  db.BOOK.push(newBook);

  const authorIds = Array.isArray(data.Author_IDs)
    ? data.Author_IDs.map(Number).filter(Boolean)
    : [];
  authorIds.forEach((aid) => {
    db.BOOK_AUTHOR.push({ Book_ID: newId, Author_ID: aid });
  });

  saveMockDB(db);
  return hydrateBooks(db).find((b) => b.Book_ID === newId);
}

async function updateBook(id, data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/books/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const bookId = Number(id);
  const idx = db.BOOK.findIndex((b) => Number(b.Book_ID) === bookId);
  if (idx === -1) throw new Error(`Book #${bookId} not found.`);

  const isbnClean = String(data.ISBN || '').trim();
  if (
    db.BOOK.some(
      (b) => Number(b.Book_ID) !== bookId && b.ISBN.toLowerCase() === isbnClean.toLowerCase()
    )
  ) {
    throw new Error(`Another book already uses ISBN "${isbnClean}".`);
  }

  db.BOOK[idx] = {
    ...db.BOOK[idx],
    Title: String(data.Title).trim(),
    ISBN: isbnClean,
    Publication_Year: Number(data.Publication_Year),
    Category_ID: Number(data.Category_ID),
    Publisher_ID: Number(data.Publisher_ID)
  };

  if (Array.isArray(data.Author_IDs)) {
    db.BOOK_AUTHOR = db.BOOK_AUTHOR.filter((ba) => Number(ba.Book_ID) !== bookId);
    data.Author_IDs.map(Number)
      .filter(Boolean)
      .forEach((aid) => {
        db.BOOK_AUTHOR.push({ Book_ID: bookId, Author_ID: aid });
      });
  }

  saveMockDB(db);
  return hydrateBooks(db).find((b) => b.Book_ID === bookId);
}

async function deleteBook(id) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/books/${id}`, { method: 'DELETE' });
  }

  await waitMock();
  const db = loadMockDB();
  const bookId = Number(id);

  // Guard against deleting books that currently have active unreturned loans
  const copyIds = db.BOOK_COPY
    .filter((c) => Number(c.Book_ID) === bookId)
    .map((c) => Number(c.Copy_ID));

  const hasActiveLoan = db.LOAN.some(
    (l) => copyIds.includes(Number(l.Copy_ID)) && !l.Return_Date
  );
  if (hasActiveLoan) {
    throw new Error(
      `Cannot delete Book #${bookId}: one or more physical copies have active unreturned loans.`
    );
  }

  db.BOOK = db.BOOK.filter((b) => Number(b.Book_ID) !== bookId);
  db.BOOK_AUTHOR = db.BOOK_AUTHOR.filter((ba) => Number(ba.Book_ID) !== bookId);
  db.BOOK_COPY = db.BOOK_COPY.filter((c) => Number(c.Book_ID) !== bookId);

  saveMockDB(db);
  return { deletedId: bookId };
}

/* ==========================================================================
   4. Physical Copies Endpoints (BOOK_COPY)
   ========================================================================== */

async function getBookCopies() {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/book-copies', { method: 'GET' });
  }
  await waitMock();
  const db = loadMockDB();
  return hydrateCopies(db);
}

async function createBookCopy(data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/book-copies', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const barcodeClean = String(data.Barcode || '').trim();

  if (db.BOOK_COPY.some((c) => c.Barcode.toLowerCase() === barcodeClean.toLowerCase())) {
    throw new Error(`A physical copy with Barcode "${barcodeClean}" already exists.`);
  }

  const newId = nextId(db.BOOK_COPY, 'Copy_ID', 501);
  const newCopy = {
    Copy_ID: newId,
    Barcode: barcodeClean,
    Book_ID: Number(data.Book_ID),
    Copy_Status: data.Copy_Status || 'Available'
  };

  db.BOOK_COPY.push(newCopy);
  saveMockDB(db);
  return hydrateCopies(db).find((c) => c.Copy_ID === newId);
}

async function updateBookCopy(id, data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/book-copies/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const copyId = Number(id);
  const idx = db.BOOK_COPY.findIndex((c) => Number(c.Copy_ID) === copyId);
  if (idx === -1) throw new Error(`Copy #${copyId} not found.`);

  const barcodeClean = String(
    data.Barcode !== undefined ? data.Barcode : db.BOOK_COPY[idx].Barcode
  ).trim();

  if (
    db.BOOK_COPY.some(
      (c) => Number(c.Copy_ID) !== copyId && c.Barcode.toLowerCase() === barcodeClean.toLowerCase()
    )
  ) {
    throw new Error(`Another physical copy already uses Barcode "${barcodeClean}".`);
  }

  db.BOOK_COPY[idx] = {
    ...db.BOOK_COPY[idx],
    Barcode: barcodeClean,
    Book_ID: data.Book_ID !== undefined ? Number(data.Book_ID) : db.BOOK_COPY[idx].Book_ID,
    Copy_Status: data.Copy_Status || db.BOOK_COPY[idx].Copy_Status
  };

  saveMockDB(db);
  return hydrateCopies(db).find((c) => c.Copy_ID === copyId);
}

async function updateBookCopyStatus(id, Copy_Status) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/book-copies/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ Copy_Status })
    });
  }
  return updateBookCopy(id, { Copy_Status });
}

async function deleteBookCopy(id) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/book-copies/${id}`, { method: 'DELETE' });
  }

  await waitMock();
  const db = loadMockDB();
  const copyId = Number(id);

  const activeLoan = db.LOAN.find((l) => Number(l.Copy_ID) === copyId && !l.Return_Date);
  if (activeLoan) {
    throw new Error(
      `Cannot delete Copy #${copyId}: currently checked out under active Loan #${activeLoan.Loan_ID}.`
    );
  }

  db.BOOK_COPY = db.BOOK_COPY.filter((c) => Number(c.Copy_ID) !== copyId);
  saveMockDB(db);
  return { deletedId: copyId };
}

/* ==========================================================================
   5. Loans & Circulation Endpoints (LOAN)
   ========================================================================== */

async function getLoans(filters = {}) {
  if (!API_CONFIG.useMockData) {
    const qs = filters.memberId ? `?member_id=${encodeURIComponent(filters.memberId)}` : '';
    return apiRequest(`/loans${qs}`, { method: 'GET' });
  }

  await waitMock();
  const db = loadMockDB();
  let loans = hydrateLoans(db);

  if (filters.memberId) {
    loans = loans.filter((l) => Number(l.Member_ID) === Number(filters.memberId));
  }
  return loans;
}

async function createLoan(data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/loans', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const copyId = Number(data.Copy_ID);
  const copyIdx = db.BOOK_COPY.findIndex((c) => Number(c.Copy_ID) === copyId);
  if (copyIdx === -1) throw new Error(`Physical copy #${copyId} does not exist.`);

  if (db.BOOK_COPY[copyIdx].Copy_Status !== 'Available' && !data.Return_Date) {
    throw new Error(
      `Copy ${db.BOOK_COPY[copyIdx].Barcode} is currently "${db.BOOK_COPY[copyIdx].Copy_Status}" and cannot be issued.`
    );
  }

  const newId = nextId(db.LOAN, 'Loan_ID', 9001);
  const newLoan = {
    Loan_ID: newId,
    Member_ID: Number(data.Member_ID),
    Copy_ID: copyId,
    Employee_ID: Number(data.Employee_ID),
    Borrow_Date: data.Borrow_Date || getTodayISO(),
    Due_Date: data.Due_Date,
    Return_Date: data.Return_Date || null
  };

  db.LOAN.push(newLoan);

  if (!newLoan.Return_Date) {
    db.BOOK_COPY[copyIdx].Copy_Status = 'Borrowed';
  }

  saveMockDB(db);
  return hydrateLoans(db).find((l) => l.Loan_ID === newId);
}

async function updateLoan(id, data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/loans/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const loanId = Number(id);
  const idx = db.LOAN.findIndex((l) => Number(l.Loan_ID) === loanId);
  if (idx === -1) throw new Error(`Loan #${loanId} not found.`);

  const prevLoan = db.LOAN[idx];
  const updatedReturnDate =
    data.Return_Date !== undefined ? data.Return_Date || null : prevLoan.Return_Date;
  const nextCopyId = data.Copy_ID !== undefined ? Number(data.Copy_ID) : Number(prevLoan.Copy_ID);

  // Sync physical copy statuses if copy changed or loan returned/reopened
  if (Number(prevLoan.Copy_ID) !== nextCopyId) {
    const oldCopy = db.BOOK_COPY.find((c) => Number(c.Copy_ID) === Number(prevLoan.Copy_ID));
    if (oldCopy && oldCopy.Copy_Status === 'Loaned') oldCopy.Copy_Status = 'Available';
  }

  const targetCopy = db.BOOK_COPY.find((c) => Number(c.Copy_ID) === nextCopyId);
  if (targetCopy) {
    targetCopy.Copy_Status = updatedReturnDate ? 'Available' : 'Borrowed';
  }

  db.LOAN[idx] = {
    ...prevLoan,
    Member_ID: data.Member_ID !== undefined ? Number(data.Member_ID) : prevLoan.Member_ID,
    Copy_ID: nextCopyId,
    Employee_ID: data.Employee_ID !== undefined ? Number(data.Employee_ID) : prevLoan.Employee_ID,
    Borrow_Date: data.Borrow_Date || prevLoan.Borrow_Date,
    Due_Date: data.Due_Date || prevLoan.Due_Date,
    Return_Date: updatedReturnDate
  };

  saveMockDB(db);
  return hydrateLoans(db).find((l) => l.Loan_ID === loanId);
}

async function markLoanReturned(id, returnDate = getTodayISO()) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/loans/${id}/return`, {
      method: 'PATCH',
      body: JSON.stringify({ Return_Date: returnDate })
    });
  }
  return updateLoan(id, { Return_Date: returnDate });
}

async function deleteLoan(id) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/loans/${id}`, { method: 'DELETE' });
  }

  await waitMock();
  const db = loadMockDB();
  const loanId = Number(id);
  const loan = db.LOAN.find((l) => Number(l.Loan_ID) === loanId);

  if (loan && !loan.Return_Date) {
    const copy = db.BOOK_COPY.find((c) => Number(c.Copy_ID) === Number(loan.Copy_ID));
    if (copy && copy.Copy_Status === 'Loaned') {
      copy.Copy_Status = 'Available';
    }
  }

  db.FINE = db.FINE.filter((f) => Number(f.Loan_ID) !== loanId);
  db.LOAN = db.LOAN.filter((l) => Number(l.Loan_ID) !== loanId);
  saveMockDB(db);
  return { deletedId: loanId };
}

/* ==========================================================================
   6. Fines Endpoints (FINE)
   ========================================================================== */

async function getFines(filters = {}) {
  if (!API_CONFIG.useMockData) {
    const qs = filters.memberId ? `?member_id=${encodeURIComponent(filters.memberId)}` : '';
    return apiRequest(`/fines${qs}`, { method: 'GET' });
  }

  await waitMock();
  const db = loadMockDB();
  let fines = hydrateFines(db);

  if (filters.memberId) {
    fines = fines.filter((f) => Number(f.Member_ID) === Number(filters.memberId));
  }
  return fines;
}

async function createFine(data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/fines', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const status = data.Payment_Status || 'Unpaid';
  const newId = nextId(db.FINE, 'Fine_ID', 701);

  const newFine = {
    Fine_ID: newId,
    Loan_ID: Number(data.Loan_ID),
    Fine_Amount: Number(parseFloat(data.Fine_Amount).toFixed(2)),
    Payment_Status: status,
    Payment_Date: status === 'Paid' ? data.Payment_Date || getTodayISO() : null
  };

  db.FINE.push(newFine);
  saveMockDB(db);
  return hydrateFines(db).find((f) => f.Fine_ID === newId);
}

async function updateFine(id, data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/fines/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const fineId = Number(id);
  const idx = db.FINE.findIndex((f) => Number(f.Fine_ID) === fineId);
  if (idx === -1) throw new Error(`Fine #${fineId} not found.`);

  const nextStatus = data.Payment_Status || db.FINE[idx].Payment_Status;
  const nextPaymentDate =
    nextStatus === 'Paid'
      ? data.Payment_Date || db.FINE[idx].Payment_Date || getTodayISO()
      : null;

  db.FINE[idx] = {
    ...db.FINE[idx],
    Loan_ID: data.Loan_ID !== undefined ? Number(data.Loan_ID) : db.FINE[idx].Loan_ID,
    Fine_Amount:
      data.Fine_Amount !== undefined
        ? Number(parseFloat(data.Fine_Amount).toFixed(2))
        : db.FINE[idx].Fine_Amount,
    Payment_Status: nextStatus,
    Payment_Date: nextPaymentDate
  };

  saveMockDB(db);
  return hydrateFines(db).find((f) => f.Fine_ID === fineId);
}

async function markFinePaid(id, paymentDate = getTodayISO()) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/fines/${id}/pay`, {
      method: 'PATCH',
      body: JSON.stringify({ Payment_Status: 'Paid', Payment_Date: paymentDate })
    });
  }
  return updateFine(id, { Payment_Status: 'Paid', Payment_Date: paymentDate });
}

async function deleteFine(id) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/fines/${id}`, { method: 'DELETE' });
  }

  await waitMock();
  const db = loadMockDB();
  const fineId = Number(id);
  db.FINE = db.FINE.filter((f) => Number(f.Fine_ID) !== fineId);
  saveMockDB(db);
  return { deletedId: fineId };
}

/* ==========================================================================
   7. Members Endpoints (MEMBER)
   ========================================================================== */

async function getMembers() {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/members', { method: 'GET' });
  }
  await waitMock();
  const db = loadMockDB();
  return [...db.MEMBER].sort((a, b) => Number(a.Member_ID) - Number(b.Member_ID));
}

async function createMember(data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/members', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const newId = nextId(db.MEMBER, 'Member_ID', 101);
  const member = {
    Member_ID: newId,
    First_Name: String(data.First_Name).trim(),
    Last_Name: String(data.Last_Name).trim(),
    Email: String(data.Email).trim(),
    Phone: String(data.Phone).trim(),
    Registration_Date: data.Registration_Date || getTodayISO(),
    Membership_Status: data.Membership_Status || 'Active'
  };

  db.MEMBER.push(member);
  saveMockDB(db);
  return member;
}

async function updateMember(id, data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/members/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const memberId = Number(id);
  const idx = db.MEMBER.findIndex((m) => Number(m.Member_ID) === memberId);
  if (idx === -1) throw new Error(`Member #${memberId} not found.`);

  db.MEMBER[idx] = {
    ...db.MEMBER[idx],
    First_Name: String(data.First_Name).trim(),
    Last_Name: String(data.Last_Name).trim(),
    Email: String(data.Email).trim(),
    Phone: String(data.Phone).trim(),
    Registration_Date: data.Registration_Date || db.MEMBER[idx].Registration_Date,
    Membership_Status: data.Membership_Status || db.MEMBER[idx].Membership_Status
  };

  saveMockDB(db);
  return db.MEMBER[idx];
}

async function deleteMember(id) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/members/${id}`, { method: 'DELETE' });
  }

  await waitMock();
  const db = loadMockDB();
  const memberId = Number(id);

  const activeLoan = db.LOAN.find((l) => Number(l.Member_ID) === memberId && !l.Return_Date);
  if (activeLoan) {
    throw new Error(
      `Cannot delete Member #${memberId}: active unreturned Loan #${activeLoan.Loan_ID} exists.`
    );
  }

  db.MEMBER = db.MEMBER.filter((m) => Number(m.Member_ID) !== memberId);
  saveMockDB(db);
  return { deletedId: memberId };
}

/* ==========================================================================
   8. Authors, Publishers & Categories Endpoints (AUTHOR, PUBLISHER, CATEGORY)
   ========================================================================== */

async function getAuthors() {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/authors', { method: 'GET' });
  }
  await waitMock();
  const db = loadMockDB();
  return db.AUTHOR.map((a) => ({
    ...a,
    Book_Count: db.BOOK_AUTHOR.filter((ba) => Number(ba.Author_ID) === Number(a.Author_ID)).length
  })).sort((a, b) => Number(a.Author_ID) - Number(b.Author_ID));
}

async function createAuthor(data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/authors', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const newId = nextId(db.AUTHOR, 'Author_ID', 1);
  const author = {
    Author_ID: newId,
    First_Name: String(data.First_Name).trim(),
    Last_Name: String(data.Last_Name).trim(),
    Nationality: String(data.Nationality || '').trim(),
    Birth_Year: data.Birth_Year ? Number(data.Birth_Year) : null
  };

  db.AUTHOR.push(author);
  saveMockDB(db);
  return { ...author, Book_Count: 0 };
}

async function updateAuthor(id, data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/authors/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const authorId = Number(id);
  const idx = db.AUTHOR.findIndex((a) => Number(a.Author_ID) === authorId);
  if (idx === -1) throw new Error(`Author #${authorId} not found.`);

  db.AUTHOR[idx] = {
    ...db.AUTHOR[idx],
    First_Name: String(data.First_Name).trim(),
    Last_Name: String(data.Last_Name).trim(),
    Nationality: String(data.Nationality || '').trim(),
    Birth_Year: data.Birth_Year ? Number(data.Birth_Year) : null
  };

  saveMockDB(db);
  return db.AUTHOR[idx];
}

async function deleteAuthor(id) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/authors/${id}`, { method: 'DELETE' });
  }

  await waitMock();
  const db = loadMockDB();
  const authorId = Number(id);
  db.BOOK_AUTHOR = db.BOOK_AUTHOR.filter((ba) => Number(ba.Author_ID) !== authorId);
  db.AUTHOR = db.AUTHOR.filter((a) => Number(a.Author_ID) !== authorId);
  saveMockDB(db);
  return { deletedId: authorId };
}

async function getPublishers() {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/publishers', { method: 'GET' });
  }
  await waitMock();
  const db = loadMockDB();
  return db.PUBLISHER.map((p) => ({
    ...p,
    Book_Count: db.BOOK.filter((b) => Number(b.Publisher_ID) === Number(p.Publisher_ID)).length
  })).sort((a, b) => Number(a.Publisher_ID) - Number(b.Publisher_ID));
}

async function createPublisher(data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/publishers', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const newId = nextId(db.PUBLISHER, 'Publisher_ID', 1);
  const publisher = {
    Publisher_ID: newId,
    Publisher_Name: String(data.Publisher_Name).trim(),
    Address: String(data.Address || '').trim(),
    Contact_Email: String(data.Contact_Email || '').trim()
  };

  db.PUBLISHER.push(publisher);
  saveMockDB(db);
  return { ...publisher, Book_Count: 0 };
}

async function updatePublisher(id, data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/publishers/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const pubId = Number(id);
  const idx = db.PUBLISHER.findIndex((p) => Number(p.Publisher_ID) === pubId);
  if (idx === -1) throw new Error(`Publisher #${pubId} not found.`);

  db.PUBLISHER[idx] = {
    ...db.PUBLISHER[idx],
    Publisher_Name: String(data.Publisher_Name).trim(),
    Address: String(data.Address || '').trim(),
    Contact_Email: String(data.Contact_Email || '').trim()
  };

  saveMockDB(db);
  return db.PUBLISHER[idx];
}

async function deletePublisher(id) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/publishers/${id}`, { method: 'DELETE' });
  }

  await waitMock();
  const db = loadMockDB();
  const pubId = Number(id);
  const linkedBooks = db.BOOK.filter((b) => Number(b.Publisher_ID) === pubId);
  if (linkedBooks.length > 0) {
    throw new Error(
      `Cannot delete Publisher #${pubId}: ${linkedBooks.length} catalog book(s) reference this publisher.`
    );
  }

  db.PUBLISHER = db.PUBLISHER.filter((p) => Number(p.Publisher_ID) !== pubId);
  saveMockDB(db);
  return { deletedId: pubId };
}

async function getCategories() {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/categories', { method: 'GET' });
  }
  await waitMock();
  const db = loadMockDB();
  return db.CATEGORY.map((c) => ({
    ...c,
    Book_Count: db.BOOK.filter((b) => Number(b.Category_ID) === Number(c.Category_ID)).length
  })).sort((a, b) => Number(a.Category_ID) - Number(b.Category_ID));
}

async function createCategory(data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/categories', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const newId = nextId(db.CATEGORY, 'Category_ID', 1);
  const category = {
    Category_ID: newId,
    Category_Name: String(data.Category_Name).trim(),
    Description: String(data.Description || '').trim()
  };

  db.CATEGORY.push(category);
  saveMockDB(db);
  return { ...category, Book_Count: 0 };
}

async function updateCategory(id, data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/categories/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const catId = Number(id);
  const idx = db.CATEGORY.findIndex((c) => Number(c.Category_ID) === catId);
  if (idx === -1) throw new Error(`Category #${catId} not found.`);

  db.CATEGORY[idx] = {
    ...db.CATEGORY[idx],
    Category_Name: String(data.Category_Name).trim(),
    Description: String(data.Description || '').trim()
  };

  saveMockDB(db);
  return db.CATEGORY[idx];
}

async function deleteCategory(id) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/categories/${id}`, { method: 'DELETE' });
  }

  await waitMock();
  const db = loadMockDB();
  const catId = Number(id);
  const linkedBooks = db.BOOK.filter((b) => Number(b.Category_ID) === catId);
  if (linkedBooks.length > 0) {
    throw new Error(
      `Cannot delete Category #${catId}: ${linkedBooks.length} catalog book(s) are assigned to this category.`
    );
  }

  db.CATEGORY = db.CATEGORY.filter((c) => Number(c.Category_ID) !== catId);
  saveMockDB(db);
  return { deletedId: catId };
}

/* ==========================================================================
   9. Employees Endpoints (EMPLOYEE — Admin Only)
   ========================================================================== */

async function getEmployees() {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/employees', { method: 'GET' });
  }
  await waitMock();
  const db = loadMockDB();
  return [...db.EMPLOYEE].sort((a, b) => Number(a.Employee_ID) - Number(b.Employee_ID));
}

async function createEmployee(data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/employees', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const newId = nextId(db.EMPLOYEE, 'Employee_ID', 1);
  const emp = {
    Employee_ID: newId,
    First_Name: String(data.First_Name).trim(),
    Last_Name: String(data.Last_Name).trim(),
    Position: String(data.Position).trim(),
    Hire_Date: data.Hire_Date || getTodayISO(),
    Email: String(data.Email).trim()
  };

  db.EMPLOYEE.push(emp);
  saveMockDB(db);
  return emp;
}

async function updateEmployee(id, data) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/employees/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  }

  await waitMock();
  const db = loadMockDB();
  const empId = Number(id);
  const idx = db.EMPLOYEE.findIndex((e) => Number(e.Employee_ID) === empId);
  if (idx === -1) throw new Error(`Employee #${empId} not found.`);

  db.EMPLOYEE[idx] = {
    ...db.EMPLOYEE[idx],
    First_Name: String(data.First_Name).trim(),
    Last_Name: String(data.Last_Name).trim(),
    Position: String(data.Position).trim(),
    Hire_Date: data.Hire_Date || db.EMPLOYEE[idx].Hire_Date,
    Email: String(data.Email).trim()
  };

  saveMockDB(db);
  return db.EMPLOYEE[idx];
}

async function deleteEmployee(id) {
  if (!API_CONFIG.useMockData) {
    return apiRequest(`/employees/${id}`, { method: 'DELETE' });
  }

  await waitMock();
  const db = loadMockDB();
  const empId = Number(id);
  db.EMPLOYEE = db.EMPLOYEE.filter((e) => Number(e.Employee_ID) !== empId);
  saveMockDB(db);
  return { deletedId: empId };
}

/* ==========================================================================
   10. Analytical SQL Reports Endpoints (Admin Only)
   ========================================================================== */

async function getCirculationReport() {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/reports/circulation', { method: 'GET' });
  }
  await waitMock();
  const db = loadMockDB();
  return hydrateLoans(db).map((l) => ({
    Loan_ID: l.Loan_ID,
    Member_Name: l.Member_Name,
    Book_Title: l.Book_Title,
    Author_Name: '',
    Publisher_Name: '',
    Publisher_Location: '',
    Processed_By: l.Employee_Name,
    Borrow_Date: l.Borrow_Date,
    Due_Date: l.Due_Date,
    Return_Status: l.Return_Date || 'Not Returned Yet'
  }));
}

async function getMemberSummaryReport() {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/reports/member-summary', { method: 'GET' });
  }
  await waitMock();
  const db = loadMockDB();
  return db.MEMBER.map((m) => {
    const mLoans = db.LOAN.filter((l) => Number(l.Member_ID) === Number(m.Member_ID));
    const totalFine = mLoans.reduce((s, l) => {
      const f = db.FINE.find((x) => Number(x.Loan_ID) === Number(l.Loan_ID));
      return s + (f ? Number(f.Fine_Amount || 0) : 0);
    }, 0);
    return {
      Member_ID: m.Member_ID,
      Member_Name: `${m.First_Name} ${m.Last_Name}`,
      Email: m.Email,
      Membership_Status: m.Membership_Status,
      Total_Books_Borrowed: mLoans.length,
      Total_Fine_Amount: Number(totalFine.toFixed(2))
    };
  });
}

async function getHighFinesReport() {
  if (!API_CONFIG.useMockData) {
    return apiRequest('/reports/high-fines', { method: 'GET' });
  }
  await waitMock();
  const db = loadMockDB();
  const avg =
    db.FINE.length > 0
      ? db.FINE.reduce((s, f) => s + Number(f.Fine_Amount || 0), 0) / db.FINE.length
      : 0;
  const ids = new Set(
    db.FINE.filter((f) => Number(f.Fine_Amount || 0) > avg)
      .map((f) => {
        const ln = db.LOAN.find((l) => Number(l.Loan_ID) === Number(f.Loan_ID));
        return ln ? Number(ln.Member_ID) : null;
      })
      .filter(Boolean)
  );
  return db.MEMBER.filter((m) => ids.has(Number(m.Member_ID))).map((m) => {
    const mLoans = db.LOAN.filter((l) => Number(l.Member_ID) === Number(m.Member_ID));
    const totalFine = mLoans.reduce((s, l) => {
      const f = db.FINE.find((x) => Number(x.Loan_ID) === Number(l.Loan_ID));
      return s + (f ? Number(f.Fine_Amount || 0) : 0);
    }, 0);
    return {
      Member_ID: m.Member_ID,
      Member_Name: `${m.First_Name} ${m.Last_Name}`,
      Email: m.Email,
      Phone: m.Phone,
      Member_Total_Fine: Number(totalFine.toFixed(2))
    };
  });
}

/* ==========================================================================
   Export Namespace on window.api
   ========================================================================== */

window.api = {
  config: API_CONFIG,
  getTodayISO,
  getSession,
  login,
  logout,
  switchDemoRole,
  resetMockDatabase,
  getDashboardSummary,
  getBooks,
  createBook,
  updateBook,
  deleteBook,
  getBookCopies,
  createBookCopy,
  updateBookCopy,
  updateBookCopyStatus,
  deleteBookCopy,
  getLoans,
  createLoan,
  updateLoan,
  markLoanReturned,
  deleteLoan,
  getFines,
  createFine,
  updateFine,
  markFinePaid,
  deleteFine,
  getMembers,
  createMember,
  updateMember,
  deleteMember,
  getAuthors,
  createAuthor,
  updateAuthor,
  deleteAuthor,
  getPublishers,
  createPublisher,
  updatePublisher,
  deletePublisher,
  getCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  getEmployees,
  createEmployee,
  updateEmployee,
  deleteEmployee,
  getCirculationReport,
  getMemberSummaryReport,
  getHighFinesReport
};
