# CMPE 341 — Library Management System (Atheneum)

A full-stack Library Management System built with **PostgreSQL 17**, **Node.js / Express (`pg` + `bcryptjs`)**, and a clean **HTML5 / CSS3 / Vanilla JavaScript** web interface, containerized for single-command reproduction with Docker Compose.

---

## 1. Running the Project with Docker (Single Command)

After cloning the repository, start the PostgreSQL 17 database (auto-initialized with `database.sql` schema and sample data), pgAdmin 4, and the Web Application with a single command:

```bash
docker compose up --build
```
*(Or simply `docker compose up` on subsequent runs.)*

### Application & Database Addresses
- **Web Application URL:** [http://localhost:8410](http://localhost:8410)
- **pgAdmin 4 Interface:** [http://localhost:5050](http://localhost:5050) (`admin@admin.com` / `admin123`)
- **PostgreSQL 17 Host Port:** `localhost:5433` (`DB: library`, `User: admin`, `Password: admin123`)

---

## 2. Test Credentials by Role

All passwords are stored as salted **Bcrypt (`$2b$10$...`)** hashes inside the `hashed_password` (`VARCHAR(255) NOT NULL`) column on both `public.employee` and `public.member`.

### Role 1: Admin / Librarian (`Staff & Admin` Tab — `public.employee`)
Full **Insert, Update, and Delete (CRUD)** permissions across Books, Physical Copies, Loans, Fines, Members, Authors, Publishers, Categories, and Employees.

| Field | Value |
| :--- | :--- |
| **Username / Email** | `bora.kilic@ankarakutuphane.gov.tr` |
| **Password** | `admin123` |

*(Additional staff test accounts: `zeynep.arslan@ankarakutuphane.gov.tr` / `admin123`, `mert.yildirim@ankarakutuphane.gov.tr` / `admin123`)*

### Role 2: Standard User / Library Member (`Member Sign-In` Tab — `public.member`)
Read-only access to the Catalog, Physical Shelf Availability, and Authors/Publishers/Categories, plus a personal **My Loans & Fines** view scoped strictly to the logged-in member. All Create, Update, and Delete controls are restricted in both the UI DOM and REST API middleware.

| Field | Value |
| :--- | :--- |
| **Username / Email** | `altay.alan@ankara.edu.tr` |
| **Password** | `member123` |

*(Additional member test accounts: `demir.ozdemir@ankara.edu.tr` / `member123`, `ceren.ceylan@ankara.edu.tr` / `member123`, `senanur.ustundag@ankara.edu.tr` / `member123`)*

---

## 3. Running Locally Without Docker (Optional)

```bash
npm install
npm start
```
Then open [http://localhost:8410](http://localhost:8410).

---

## 4. Physical Database Design Notes (`hashed_password`)

- **Tables Modified:** `public.employee` and `public.member` in `database.sql`.
- **Column Definition:** `hashed_password character varying(255) NOT NULL`.
- **Hashing & Storage Rationale:** Passwords are hashed using **Bcrypt** with cost factor `10` ($2^{10}$ key-stretching rounds) and a unique 128-bit cryptographic salt per user (`60`-character modular crypt output `$2b$10$...`). `VARCHAR(255)` stores the exact byte length (`61` bytes on PostgreSQL heap pages with 1-byte short `varlena` header, zero blank-padding overhead) while accommodating future hash algorithm upgrades.
- **Indexing:** Authentication lookups leverage existing B-tree unique indexes `employee_email_key` (`UNIQUE (email)`) and `member_email_key` (`UNIQUE (email)`), providing $O(\log N)$ index scans without sequential table scans.
