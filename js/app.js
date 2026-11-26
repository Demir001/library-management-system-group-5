/**
 * Atheneum — University Library & Archival Management System
 *
 * Distinct Role-Based Experiences & Authentication Portals:
 *   1. Member Reader Portal:
 *      - Dedicated Member Sign-In experience
 *      - Top-navigation editorial reader layout, curated book collection grid + table toggle,
 *        bibliographic shelf-copy inspector drawer, and personal "My Loans & Fines" ledger.
 *      - Strictly zero Create, Update, or Delete controls rendered in the DOM.
 *   2. Staff & Admin Console:
 *      - Dedicated Staff & Librarian Sign-In experience
 *      - Deep forest operational sidebar, KPI analytics & category breakdown, and full CRUD
 *        across all 10 PostgreSQL entities via `window.api`.
 */

(function initApp() {
  const state = {
    authPortal: 'member', // 'member' | 'admin' on the Login screen
    session: null,
    activeView: 'dashboard',
    taxonomySubtab: 'authors', // 'authors' | 'publishers' | 'categories'
    reportSubtab: 'circulation', // 'circulation' | 'member-summary' | 'high-fines'
    memberCatalogLayout: 'grid', // 'grid' | 'table'
    mobileSidebarOpen: false,

    // Cached relational datasets from centralized api.js
    dashboard: null,
    books: [],
    copies: [],
    loans: [],
    fines: [],
    members: [],
    authors: [],
    publishers: [],
    categories: [],
    employees: [],
    reports: {
      circulation: [],
      memberSummary: [],
      highFines: []
    },

    // Live filter state
    filters: {
      search: '',
      secondary: 'all',
      tertiary: 'all'
    },

    confirmAction: null
  };

  /* ==========================================================================
     Formatting & Visual Helpers
     ========================================================================== */

  function esc(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatCurrency(amount) {
    return `₺${Number(amount || 0).toFixed(2)}`;
  }

  function isAdmin() {
    return Boolean(state.session && state.session.user && state.session.user.role === 'admin');
  }

  function getInitials(name) {
    const parts = String(name || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (parts.length === 0) return 'AT';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }

  function getBookMonogram(title) {
    const words = String(title || '')
      .replace(/[^a-zA-Z0-9\s]/g, '')
      .trim()
      .split(/\s+/)
      .filter((w) => !['the', 'a', 'an', 'of', 'in', 'to', 'and'].includes(w.toLowerCase()));
    if (words.length === 0) return 'BK';
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }

  function getSpineToneClass(categoryId) {
    const idx = ((Number(categoryId) || 1) - 1) % 6 + 1;
    return `spine-tone-${idx}`;
  }

  function getSpineHex(categoryId) {
    const tones = ['#1E3A2F', '#334155', '#57534E', '#3F3F46', '#1E293B', '#44403C'];
    return tones[((Number(categoryId) || 1) - 1) % tones.length];
  }

  function formatDisplayDate() {
    return new Date().toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
  }

  function addDaysISO(baseIso, days) {
    const d = baseIso ? new Date(`${baseIso}T00:00:00`) : new Date();
    d.setDate(d.getDate() + days);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  function renderStatusPill(statusText) {
    const normalized = String(statusText || '').trim();
    let variant = 'status-slate';

    if (['Available', 'Paid', 'Active'].includes(normalized)) {
      variant = 'status-emerald';
    } else if (['Borrowed', 'Loaned', 'Pending', 'Maintenance', 'Suspended'].includes(normalized)) {
      variant = 'status-amber';
    } else if (['Overdue', 'Unpaid', 'Lost', 'Expired'].includes(normalized)) {
      variant = 'status-crimson';
    } else if (['Returned', 'No Fine'].includes(normalized)) {
      variant = 'status-slate';
    }

    return `<span class="status-pill ${variant}"><span class="status-dot"></span>${esc(normalized)}</span>`;
  }

  /* ==========================================================================
     Toast Notifications (Bottom-Right, Crisp Border & SVG Icon)
     ========================================================================== */

  function showToast(type, title, description = '') {
    const root = document.getElementById('toast-root');
    if (!root) return;

    const iconName =
      type === 'error' ? 'alertCircle' : type === 'info' ? 'info' : 'checkCircle';

    const el = document.createElement('div');
    el.className = `toast-item ${type}`;
    el.innerHTML = `
      <span class="toast-icon">${icon(iconName, 18)}</span>
      <div class="toast-content">
        <p class="toast-title">${esc(title)}</p>
        ${description ? `<p class="toast-desc">${esc(description)}</p>` : ''}
      </div>
      <button type="button" class="toast-close" aria-label="Dismiss notification">
        ${icon('close', 14)}
      </button>
    `;

    el.querySelector('.toast-close').addEventListener('click', () => el.remove());
    root.appendChild(el);

    setTimeout(() => {
      if (el.parentNode) {
        el.style.opacity = '0';
        el.style.transition = 'opacity 0.18s ease';
        setTimeout(() => el.remove(), 180);
      }
    }, 3800);
  }

  /* ==========================================================================
     Delete Confirmation Modal (Admin Only)
     ========================================================================== */

  function openDeleteConfirm({ entityLabel, recordTag, message, onConfirm }) {
    if (!isAdmin()) return;
    const modalRoot = document.getElementById('confirm-modal-root');
    state.confirmAction = onConfirm;

    modalRoot.className = 'confirm-modal-wrap';
    modalRoot.innerHTML = `
      <div class="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="confirm-modal-title">
        <div class="confirm-modal-body">
          <div class="confirm-icon-circle">
            ${icon('alertTriangle', 19)}
          </div>
          <div>
            <h3 id="confirm-modal-title" class="confirm-title">Delete ${esc(entityLabel)}</h3>
            <p class="confirm-message">${esc(message)}</p>
            ${recordTag ? `<span class="confirm-record-tag">${esc(recordTag)}</span>` : ''}
          </div>
        </div>
        <div class="confirm-modal-footer">
          <button type="button" class="btn btn-secondary" id="confirm-cancel-btn">Cancel</button>
          <button type="button" class="btn btn-danger" id="confirm-delete-btn">
            ${icon('trash', 14)}
            <span>Delete Permanently</span>
          </button>
        </div>
      </div>
    `;

    document.getElementById('confirm-cancel-btn').addEventListener('click', closeDeleteConfirm);
    modalRoot.addEventListener('click', (e) => {
      if (e.target === modalRoot) closeDeleteConfirm();
    });

    document.getElementById('confirm-delete-btn').addEventListener('click', async () => {
      const btn = document.getElementById('confirm-delete-btn');
      btn.disabled = true;
      try {
        if (typeof state.confirmAction === 'function') {
          await state.confirmAction();
        }
        closeDeleteConfirm();
      } catch (err) {
        btn.disabled = false;
        showToast('error', 'Action Restricted', err.message);
      }
    });
  }

  function closeDeleteConfirm() {
    const modalRoot = document.getElementById('confirm-modal-root');
    modalRoot.className = 'hidden';
    modalRoot.innerHTML = '';
    state.confirmAction = null;
  }

  /* ==========================================================================
     Slide-Over Drawer System
     - Form Mode (Admin CRUD)
     - Read-Only Inspector Mode (Member Book Holdings Sheet)
     ========================================================================== */

  function openFormDrawer({ title, subtitle, bodyHtml, submitLabel = 'Save Changes', onMount, onSubmit }) {
    if (!isAdmin()) return;

    const scrim = document.getElementById('drawer-scrim');
    const drawer = document.getElementById('crud-drawer');

    drawer.innerHTML = `
      <div class="drawer-header">
        <div>
          <h2 class="drawer-title">${esc(title)}</h2>
          <p class="drawer-subtitle">${esc(subtitle)}</p>
        </div>
        <button type="button" class="btn-icon" id="drawer-close-btn" aria-label="Close panel">
          ${icon('close', 16)}
        </button>
      </div>
      <form id="drawer-form" class="drawer-body">
        ${bodyHtml}
      </form>
      <div class="drawer-footer">
        <button type="button" class="btn btn-secondary" id="drawer-cancel-btn">Cancel</button>
        <button type="submit" form="drawer-form" class="btn btn-primary" id="drawer-submit-btn">
          ${icon('check', 15)}
          <span>${esc(submitLabel)}</span>
        </button>
      </div>
    `;

    scrim.classList.add('open');
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    document.body.classList.add('has-open-drawer');

    document.getElementById('drawer-close-btn').addEventListener('click', closeDrawer);
    document.getElementById('drawer-cancel-btn').addEventListener('click', closeDrawer);
    scrim.onclick = closeDrawer;

    const formEl = document.getElementById('drawer-form');
    if (typeof onMount === 'function') {
      onMount(formEl);
    }

    formEl.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submitBtn = document.getElementById('drawer-submit-btn');
      submitBtn.disabled = true;
      try {
        await onSubmit(new FormData(formEl), formEl);
        closeDrawer();
      } catch (err) {
        submitBtn.disabled = false;
        showToast('error', 'Unable to Save', err.message);
      }
    });
  }

  function openReadOnlyBookSheet(book) {
    const scrim = document.getElementById('drawer-scrim');
    const drawer = document.getElementById('crud-drawer');
    const bookCopies = state.copies.filter((c) => Number(c.Book_ID) === Number(book.Book_ID));

    drawer.innerHTML = `
      <div class="drawer-header">
        <div>
          <h2 class="drawer-title">${esc(book.Title)}</h2>
          <p class="drawer-subtitle">${esc(book.Authors)}</p>
        </div>
        <button type="button" class="btn-icon" id="drawer-close-btn" aria-label="Close details">
          ${icon('close', 16)}
        </button>
      </div>
      <div class="drawer-body">
        <div class="detail-meta-grid">
          <div class="detail-meta-item">
            <span class="detail-meta-label">Catalog Number</span>
            <span class="detail-meta-val mono">#${book.Book_ID}</span>
          </div>
          <div class="detail-meta-item">
            <span class="detail-meta-label">ISBN-13</span>
            <span class="detail-meta-val mono">${esc(book.ISBN)}</span>
          </div>
          <div class="detail-meta-item">
            <span class="detail-meta-label">Publication Year</span>
            <span class="detail-meta-val mono">${esc(book.Publication_Year)}</span>
          </div>
          <div class="detail-meta-item">
            <span class="detail-meta-label">Publisher</span>
            <span class="detail-meta-val">${esc(book.Publisher_Name)}</span>
          </div>
          <div class="detail-meta-item" style="grid-column: 1 / -1;">
            <span class="detail-meta-label">Subject Classification</span>
            <span class="detail-meta-val">${esc(book.Category_Name)}</span>
          </div>
        </div>

        <h3 style="font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-secondary); margin: 0 0 12px 0;">
          Physical Shelf Copies (${bookCopies.length})
        </h3>

        ${
          bookCopies.length === 0
            ? `<p style="color: var(--text-secondary); font-size: 13px;">No physical copies are currently registered for this volume.</p>`
            : `
          <div class="holdings-list">
            ${bookCopies
              .map(
                (cp) => `
              <div class="holding-row">
                <div>
                  <span class="code-chip">${esc(cp.Barcode)}</span>
                  <span class="cell-sub mono" style="margin-top: 4px;">Copy #${cp.Copy_ID}</span>
                </div>
                ${renderStatusPill(cp.Copy_Status)}
              </div>
            `
              )
              .join('')}
          </div>
        `
        }
      </div>
      <div class="drawer-footer">
        <button type="button" class="btn btn-secondary" id="drawer-done-btn">Close</button>
      </div>
    `;

    scrim.classList.add('open');
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    document.body.classList.add('has-open-drawer');

    document.getElementById('drawer-close-btn').addEventListener('click', closeDrawer);
    document.getElementById('drawer-done-btn').addEventListener('click', closeDrawer);
    scrim.onclick = closeDrawer;
  }

  function closeDrawer() {
    const scrim = document.getElementById('drawer-scrim');
    const drawer = document.getElementById('crud-drawer');
    scrim.classList.remove('open');
    drawer.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('has-open-drawer');
  }

  /* ==========================================================================
     1. Dual Authentication View (Distinct Member Portal vs. Staff Console)
     ========================================================================== */

  function renderAuthView() {
    const authRoot = document.getElementById('auth-root');
    const appRoot = document.getElementById('app-root');
    appRoot.classList.add('hidden');
    appRoot.innerHTML = '';
    authRoot.classList.remove('hidden');

    const isStaffMode = state.authPortal === 'admin';

    authRoot.innerHTML = `
      <div class="auth-screen">
        <div class="auth-box">
          <div class="auth-brand-header">
            <span class="auth-brand-icon">${icon('library', 19)}</span>
            <span class="auth-brand-title">Library Management System</span>
          </div>

          <div class="portal-tabs" role="tablist" aria-label="Select Sign-In Role">
            <button
              type="button"
              role="tab"
              aria-selected="${!isStaffMode}"
              class="portal-tab-btn ${!isStaffMode ? 'active' : ''}"
              data-portal-select="member"
            >
              ${icon('myAccount', 15)}
              <span>Member</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected="${isStaffMode}"
              class="portal-tab-btn ${isStaffMode ? 'active' : ''}"
              data-portal-select="admin"
            >
              ${icon('shield', 15)}
              <span>Staff &amp; Admin</span>
            </button>
          </div>

          <div class="auth-surface-card">
            <h1 class="auth-form-title">${isStaffMode ? 'Staff Sign-In' : 'Member Sign-In'}</h1>
            <p class="auth-form-desc">
              ${
                isStaffMode
                  ? 'Sign in with your staff email and password.'
                  : 'Sign in with your member email and password.'
              }
            </p>

            <div id="auth-error-box" class="auth-error-banner hidden"></div>

            <form id="login-form" novalidate>
              <div class="form-group">
                <label class="form-label" for="login-username">
                  <span>${isStaffMode ? 'Email' : 'Email or Member ID'}</span>
                </label>
                <input
                  id="login-username"
                  name="username"
                  type="text"
                  class="form-input"
                  placeholder="${isStaffMode ? 'bora.kilic@ankarakutuphane.gov.tr' : 'altay.alan@ankara.edu.tr'}"
                  autocomplete="username"
                  required
                />
              </div>

              <div class="form-group">
                <label class="form-label" for="login-password">
                  <span>Password</span>
                </label>
                <div class="password-input-wrap">
                  <input
                    id="login-password"
                    name="password"
                    type="password"
                    class="form-input"
                    placeholder="Enter your password"
                    autocomplete="current-password"
                    required
                  />
                  <button
                    type="button"
                    id="toggle-password-btn"
                    class="password-toggle-btn"
                    aria-label="Toggle password visibility"
                  >
                    ${icon('eye', 16)}
                  </button>
                </div>
              </div>

              <button type="submit" class="btn btn-primary btn-full" id="login-submit-btn" style="margin-top: 6px;">
                <span>${isStaffMode ? 'Sign In as Staff' : 'Sign In'}</span>
                ${icon('arrowRight', 15)}
              </button>
            </form>
          </div>
        </div>
      </div>
    `;

    // Portal Tab Switching (Member vs Staff/Admin)
    authRoot.querySelectorAll('[data-portal-select]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextPortal = btn.getAttribute('data-portal-select');
        if (nextPortal === state.authPortal) return;
        state.authPortal = nextPortal;
        renderAuthView();
      });
    });

    // Show / Hide Password
    const pwInput = document.getElementById('login-password');
    const pwToggle = document.getElementById('toggle-password-btn');
    pwToggle.addEventListener('click', () => {
      const isHidden = pwInput.type === 'password';
      pwInput.type = isHidden ? 'text' : 'password';
      pwToggle.innerHTML = icon(isHidden ? 'eyeOff' : 'eye', 16);
    });

    // Form Submission (`POST /api/login`)
    document.getElementById('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('auth-error-box');
      errBox.classList.add('hidden');

      const username = document.getElementById('login-username').value.trim();
      const password = document.getElementById('login-password').value;

      const submitBtn = document.getElementById('login-submit-btn');
      submitBtn.disabled = true;

      try {
        const session = await api.login({
          username,
          password,
          portal: state.authPortal
        });
        state.activeView = session.user.role === 'admin' ? 'dashboard' : 'books';
        await enterAuthenticatedWorkspace(session);
        showToast('success', `Welcome, ${session.user.displayName}`, session.user.subtitle);
      } catch (err) {
        submitBtn.disabled = false;
        errBox.innerHTML = `${icon('alertCircle', 15)}<span>${esc(err.message)}</span>`;
        errBox.classList.remove('hidden');
      }
    });
  }

  /* ==========================================================================
     Data Fetching & Role Workspace Routing
     ========================================================================== */

  async function refreshAllData() {
    if (isAdmin()) {
      const [
        dashboard,
        books,
        copies,
        loans,
        fines,
        members,
        authors,
        publishers,
        categories,
        employees,
        repCirculation,
        repMemberSummary,
        repHighFines
      ] = await Promise.all([
        api.getDashboardSummary(),
        api.getBooks(),
        api.getBookCopies(),
        api.getLoans(),
        api.getFines(),
        api.getMembers(),
        api.getAuthors(),
        api.getPublishers(),
        api.getCategories(),
        api.getEmployees(),
        api.getCirculationReport(),
        api.getMemberSummaryReport(),
        api.getHighFinesReport()
      ]);

      state.dashboard = dashboard;
      state.books = books;
      state.copies = copies;
      state.loans = loans;
      state.fines = fines;
      state.members = members;
      state.authors = authors;
      state.publishers = publishers;
      state.categories = categories;
      state.employees = employees;
      state.reports = {
        circulation: repCirculation,
        memberSummary: repMemberSummary,
        highFines: repHighFines
      };
    } else {
      const memberId = state.session.user.memberId;
      const [books, copies, loans, fines, authors, publishers, categories] = await Promise.all([
        api.getBooks(),
        api.getBookCopies(),
        api.getLoans({ memberId }),
        api.getFines({ memberId }),
        api.getAuthors(),
        api.getPublishers(),
        api.getCategories()
      ]);

      state.dashboard = null;
      state.books = books;
      state.copies = copies;
      state.loans = loans;
      state.fines = fines;
      state.authors = authors;
      state.publishers = publishers;
      state.categories = categories;
      state.members = [];
      state.employees = [];
    }
  }

  async function enterAuthenticatedWorkspace(session) {
    state.session = session;
    state.filters = { search: '', secondary: 'all', tertiary: 'all' };

    if (isAdmin()) {
      if (state.activeView === 'my-account') {
        state.activeView = 'dashboard';
      }
    } else {
      const allowedMemberViews = ['books', 'copies', 'taxonomy', 'my-account'];
      if (!allowedMemberViews.includes(state.activeView)) {
        state.activeView = 'books';
      }
    }

    await refreshAllData();
    renderAppShell();
  }

  async function reloadAndRefreshView() {
    await refreshAllData();
    renderAppShell();
  }

  /* ==========================================================================
     2. Distinct Application Shells:
        - Admin Staff Console (Deep Forest Command Sidebar)
        - Member Reader Portal (Editorial White Top Masthead)
     ========================================================================== */

  function getAdminNavGroups() {
    return [
      {
        group: 'Overview',
        items: [
          { id: 'dashboard', label: 'Dashboard', icon: 'dashboard', count: null },
          { id: 'reports', label: 'Reports & Analytics', icon: 'list', count: 3 }
        ]
      },
      {
        group: 'Collection & Holdings',
        items: [
          { id: 'books', label: 'Books & Catalog', icon: 'book', count: state.books.length },
          { id: 'copies', label: 'Physical Copies', icon: 'barcode', count: state.copies.length },
          {
            id: 'taxonomy',
            label: 'Authors & Imprints',
            icon: 'taxonomy',
            count: state.authors.length + state.publishers.length + state.categories.length
          }
        ]
      },
      {
        group: 'Circulation & Billing',
        items: [
          {
            id: 'loans',
            label: 'Loans & Circulation',
            icon: 'circulation',
            count: state.loans.filter((l) => !l.Return_Date).length
          },
          {
            id: 'fines',
            label: 'Fines & Billing',
            icon: 'fines',
            count: state.fines.filter((f) => f.Payment_Status === 'Unpaid').length
          }
        ]
      },
      {
        group: 'Directory & Staff',
        items: [
          { id: 'members', label: 'Members', icon: 'members', count: state.members.length },
          { id: 'employees', label: 'Employees', icon: 'employees', count: state.employees.length }
        ]
      }
    ];
  }

  function renderAppShell() {
    const authRoot = document.getElementById('auth-root');
    const appRoot = document.getElementById('app-root');
    authRoot.classList.add('hidden');
    authRoot.innerHTML = '';
    appRoot.classList.remove('hidden');

    if (isAdmin()) {
      renderAdminShell(appRoot);
    } else {
      renderMemberShell(appRoot);
    }
  }

  function renderAdminShell(appRoot) {
    const user = state.session.user;
    const groups = getAdminNavGroups();
    let currentLabel = 'Dashboard';
    groups.forEach((g) =>
      g.items.forEach((it) => {
        if (it.id === state.activeView) currentLabel = it.label;
      })
    );

    appRoot.innerHTML = `
      <div class="admin-shell">
        <aside class="admin-sidebar ${state.mobileSidebarOpen ? 'mobile-open' : ''}" id="admin-sidebar">
          <div class="admin-sidebar-header">
            <div class="admin-brand">
              <span class="admin-brand-mark">${icon('library', 17)}</span>
              <div>
                <span class="admin-brand-name">Library System</span>
                <span class="admin-brand-sub">Admin Console</span>
              </div>
            </div>
          </div>

          <nav class="admin-sidebar-nav" aria-label="Staff Navigation">
            ${groups
              .map(
                (g) => `
              <div class="admin-nav-group">
                <div class="admin-nav-label">${esc(g.group)}</div>
                ${g.items
                  .map(
                    (item) => `
                  <button
                    type="button"
                    class="admin-nav-btn ${item.id === state.activeView ? 'active' : ''}"
                    data-nav-view="${item.id}"
                  >
                    <span class="admin-nav-left">
                      ${icon(item.icon, 16)}
                      <span>${esc(item.label)}</span>
                    </span>
                    ${
                      item.count !== null
                        ? `<span class="admin-nav-badge">${item.count}</span>`
                        : ''
                    }
                  </button>
                `
                  )
                  .join('')}
              </div>
            `
              )
              .join('')}
          </nav>

          <div class="admin-sidebar-footer">
            <div class="admin-profile-row">
              <span class="avatar-monogram dark-surface">${esc(getInitials(user.displayName))}</span>
              <div class="admin-profile-meta">
                <div class="admin-profile-name">${esc(user.displayName)}</div>
                <div class="admin-profile-role">${esc(user.subtitle)}</div>
              </div>
              <button type="button" class="admin-logout-btn" id="logout-btn" title="Sign out of Staff Console">
                ${icon('logout', 15)}
              </button>
            </div>
          </div>
        </aside>

        <div class="admin-main">
          <header class="admin-topbar">
            <div class="topbar-left">
              <button type="button" class="mobile-menu-btn" id="mobile-menu-toggle" aria-label="Toggle menu">
                ${icon('menu', 18)}
              </button>
              <div class="breadcrumb">
                <span class="breadcrumb-root">Administration</span>
                <span class="breadcrumb-sep">/</span>
                <span class="breadcrumb-current">${esc(currentLabel)}</span>
              </div>
            </div>

            <div class="topbar-right">
              <span class="topbar-date">
                ${icon('calendar', 13)}
                <span>${esc(formatDisplayDate())}</span>
              </span>
            </div>
          </header>

          <main class="workspace-content" id="view-outlet"></main>
        </div>
      </div>
    `;

    appRoot.querySelectorAll('[data-nav-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextView = btn.getAttribute('data-nav-view');
        if (nextView === state.activeView) return;
        state.activeView = nextView;
        state.mobileSidebarOpen = false;
        state.filters = { search: '', secondary: 'all', tertiary: 'all' };
        renderAppShell();
      });
    });

    document.getElementById('mobile-menu-toggle').addEventListener('click', () => {
      state.mobileSidebarOpen = !state.mobileSidebarOpen;
      document
        .getElementById('admin-sidebar')
        .classList.toggle('mobile-open', state.mobileSidebarOpen);
    });

    document.getElementById('logout-btn').addEventListener('click', handleLogout);

    renderActiveView();
  }

  function renderMemberShell(appRoot) {
    const user = state.session.user;
    const activeLoansCount = state.loans.filter((l) => !l.Return_Date).length;

    const navItems = [
      { id: 'books', label: 'Catalog', icon: 'book', pill: null },
      {
        id: 'copies',
        label: 'Shelf Availability',
        icon: 'barcode',
        pill: state.copies.filter((c) => c.Copy_Status === 'Available').length
      },
      { id: 'taxonomy', label: 'Authors & Imprints', icon: 'taxonomy', pill: null },
      { id: 'my-account', label: 'My Loans & Fines', icon: 'myAccount', pill: activeLoansCount }
    ];

    appRoot.innerHTML = `
      <div class="member-shell">
        <header class="member-header">
          <div class="member-header-inner">
            <div class="member-brand">
              <span class="member-brand-crest">${icon('library', 17)}</span>
              <div>
                <span class="member-brand-title">Library System</span>
                <span class="member-brand-sub">Member Portal</span>
              </div>
            </div>

            <nav class="member-nav" aria-label="Reader Navigation">
              ${navItems
                .map(
                  (item) => `
                <button
                  type="button"
                  class="member-nav-link ${item.id === state.activeView ? 'active' : ''}"
                  data-nav-view="${item.id}"
                >
                  ${icon(item.icon, 15)}
                  <span>${esc(item.label)}</span>
                  ${
                    item.pill !== null
                      ? `<span class="member-nav-pill">${item.pill}</span>`
                      : ''
                  }
                </button>
              `
                )
                .join('')}
            </nav>

            <div class="member-user-area">
              <div class="member-user-chip">
                <span class="avatar-monogram sm">${esc(getInitials(user.displayName))}</span>
                <div class="member-user-text">
                  <span class="member-user-name">${esc(user.displayName)}</span>
                  <span class="member-user-card">Member #${esc(user.memberId)}</span>
                </div>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" id="logout-btn">
                ${icon('logout', 14)}
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </header>

        <main class="member-main" id="view-outlet"></main>
      </div>
    `;

    appRoot.querySelectorAll('[data-nav-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextView = btn.getAttribute('data-nav-view');
        if (nextView === state.activeView) return;
        state.activeView = nextView;
        state.filters = { search: '', secondary: 'all', tertiary: 'all' };
        renderAppShell();
      });
    });

    document.getElementById('logout-btn').addEventListener('click', handleLogout);

    renderActiveView();
  }

  async function handleLogout() {
    const prevRole = isAdmin() ? 'admin' : 'member';
    await api.logout();
    state.session = null;
    state.authPortal = prevRole;
    renderAuthView();
    showToast('info', 'Signed Out', 'Your session has been closed.');
  }

  /* ==========================================================================
     Active View Dispatcher
     ========================================================================== */

  function renderActiveView() {
    const outlet = document.getElementById('view-outlet');
    if (!outlet) return;

    switch (state.activeView) {
      case 'dashboard':
        if (isAdmin()) renderDashboardView(outlet);
        break;
      case 'reports':
        if (isAdmin()) renderReportsView(outlet);
        break;
      case 'books':
        renderBooksView(outlet);
        break;
      case 'copies':
        renderCopiesView(outlet);
        break;
      case 'loans':
        if (isAdmin()) renderLoansView(outlet);
        break;
      case 'fines':
        if (isAdmin()) renderFinesView(outlet);
        break;
      case 'members':
        if (isAdmin()) renderMembersView(outlet);
        break;
      case 'taxonomy':
        renderTaxonomyView(outlet);
        break;
      case 'employees':
        if (isAdmin()) renderEmployeesView(outlet);
        break;
      case 'my-account':
        renderMemberPersonalView(outlet);
        break;
      default:
        renderBooksView(outlet);
    }
  }

  /* ==========================================================================
     VIEW 1: Admin Dashboard Overview
     ========================================================================== */

  function renderDashboardView(outlet) {
    const { kpis, recentLoans, categoryBreakdown = [] } = state.dashboard;
    const availPct = kpis.totalCopies
      ? Math.round((kpis.availableCopies / kpis.totalCopies) * 100)
      : 0;
    const maxCatBooks = Math.max(1, ...categoryBreakdown.map((c) => c.Book_Count));

    outlet.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Library Operations Overview</h1>
          <p class="page-description">Collection inventory, active circulation ledger, and unsettled patron balances.</p>
        </div>
        <div class="page-header-actions">
          <button type="button" class="btn btn-secondary" id="dash-add-book-btn">
            ${icon('plus', 15)}
            <span>New Volume</span>
          </button>
          <button type="button" class="btn btn-primary" id="dash-issue-loan-btn">
            ${icon('circulation', 15)}
            <span>Issue Loan</span>
          </button>
        </div>
      </div>

      <section class="kpi-grid" aria-label="Operational Summary">
        <div class="kpi-card">
          <div class="kpi-card-top">
            <span class="kpi-label">Total Books</span>
            <span class="kpi-icon-box">${icon('book', 15)}</span>
          </div>
          <div class="kpi-value">${kpis.totalBooks}</div>
          <div class="kpi-meta">
            <span class="mono">${kpis.totalCopies}</span>
            <span>barcoded copies in holdings</span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-card-top">
            <span class="kpi-label">Available Copies</span>
            <span class="kpi-icon-box">${icon('barcode', 15)}</span>
          </div>
          <div class="kpi-value">${kpis.availableCopies}</div>
          <div class="kpi-progress-track">
            <div class="kpi-progress-fill" style="width: ${availPct}%;"></div>
          </div>
          <div class="kpi-meta">
            <span class="mono">${availPct}%</span>
            <span>currently on shelf</span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-card-top">
            <span class="kpi-label">Active Loans</span>
            <span class="kpi-icon-box">${icon('circulation', 15)}</span>
          </div>
          <div class="kpi-value">${kpis.activeLoans}</div>
          <div class="kpi-meta">
            ${
              kpis.overdueLoans > 0
                ? `${renderStatusPill('Overdue')} <span class="mono">${kpis.overdueLoans} past due</span>`
                : '<span>All active loans on schedule</span>'
            }
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-card-top">
            <span class="kpi-label">Unpaid Fines</span>
            <span class="kpi-icon-box">${icon('fines', 15)}</span>
          </div>
          <div class="kpi-value">${formatCurrency(kpis.unpaidFinesTotal)}</div>
          <div class="kpi-meta">
            <span class="mono">${kpis.unpaidFinesCount}</span>
            <span>open unpaid balances</span>
          </div>
        </div>
      </section>

      <div class="dashboard-split">
        <section class="surface-card">
          <div class="card-section-header">
            <div>
              <h2 class="card-section-title">Recent Circulation Activity</h2>
              <span class="card-section-sub">Latest checkouts, due dates, and returns</span>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="dash-view-all-loans">
              <span>All Loans</span>
              ${icon('chevronRight', 14)}
            </button>
          </div>

          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Loan</th>
                  <th>Patron</th>
                  <th>Volume &amp; Copy</th>
                  <th>Due Date</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                ${recentLoans
                  .map(
                    (loan) => `
                  <tr>
                    <td><span class="id-tag">#${loan.Loan_ID}</span></td>
                    <td>
                      <div class="entity-cell">
                        <span class="avatar-monogram sm">${esc(getInitials(loan.Member_Name))}</span>
                        <div>
                          <span class="cell-primary">${esc(loan.Member_Name)}</span>
                          <span class="cell-sub mono">Card #${loan.Member_ID}</span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span class="cell-primary">${esc(loan.Book_Title)}</span>
                      <span class="cell-sub mono">${esc(loan.Barcode)}</span>
                    </td>
                    <td class="mono">${esc(loan.Due_Date)}</td>
                    <td>${renderStatusPill(loan.Loan_Status)}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </section>

        <section class="surface-card">
          <div class="card-section-header">
            <div>
              <h2 class="card-section-title">Holdings by Subject</h2>
              <span class="card-section-sub">Catalog distribution across categories</span>
            </div>
          </div>
          <div class="category-bars-list">
            ${categoryBreakdown
              .map((cat) => {
                const widthPct =
                  cat.Book_Count === 0
                    ? 0
                    : Math.max(8, Math.round((cat.Book_Count / maxCatBooks) * 100));
                return `
                  <div class="cat-bar-item">
                    <div class="cat-bar-top">
                      <span class="cat-bar-name">${esc(cat.Category_Name)}</span>
                      <span class="cat-bar-count">${cat.Book_Count} ${cat.Book_Count === 1 ? 'title' : 'titles'}</span>
                    </div>
                    <div class="cat-bar-track">
                      <div class="cat-bar-fill" style="width: ${widthPct}%;"></div>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>
      </div>
    `;

    document.getElementById('dash-add-book-btn').addEventListener('click', () => openBookDrawer(null));
    document.getElementById('dash-issue-loan-btn').addEventListener('click', () => openLoanDrawer(null));
    document.getElementById('dash-view-all-loans').addEventListener('click', () => {
      state.activeView = 'loans';
      state.filters = { search: '', secondary: 'all', tertiary: 'all' };
      renderAppShell();
    });
  }

  /* ==========================================================================
     VIEW 2: Books & Catalog
     - Member Role: Editorial Hero + Grid/Table Switcher + Shelf Copy Sheet
     - Admin Role: Full CRUD Catalog Table + Multi-Author Slide-over Drawer
     ========================================================================== */

  function renderBooksView(outlet) {
    const admin = isAdmin();

    const headerHtml = admin
      ? `
        <div class="page-header">
          <div>
            <h1 class="page-title">Books &amp; Catalog</h1>
            <p class="page-description">Manage bibliographic records, publisher imprints, categories, and author attributions.</p>
          </div>
          <div class="page-header-actions">
            <button type="button" class="btn btn-primary" id="btn-add-book">
              ${icon('plus', 15)}
              <span>Add New Book</span>
            </button>
          </div>
        </div>
      `
      : `
        <section class="member-hero-banner">
          <div>
            <div class="member-hero-kicker">University Collection</div>
            <h1 class="member-hero-title">Archival &amp; General Catalog</h1>
            <p class="member-hero-sub">
              Browse scholarly volumes across all reading wings and inspect live physical copy availability on the shelves.
            </p>
          </div>
          <div class="view-mode-toggle" role="group" aria-label="Catalog display style">
            <button
              type="button"
              class="view-mode-btn ${state.memberCatalogLayout === 'grid' ? 'active' : ''}"
              data-layout-mode="grid"
            >
              ${icon('grid', 13)}
              <span>Cards</span>
            </button>
            <button
              type="button"
              class="view-mode-btn ${state.memberCatalogLayout === 'table' ? 'active' : ''}"
              data-layout-mode="table"
            >
              ${icon('list', 13)}
              <span>Index Table</span>
            </button>
          </div>
        </section>
      `;

    outlet.innerHTML = `
      ${headerHtml}

      <section class="surface-card">
        <div class="filter-toolbar">
          <div class="filter-controls">
            <div class="search-field">
              ${icon('search', 15)}
              <input
                type="search"
                id="books-search-input"
                class="search-input"
                placeholder="Search by title, author, or ISBN..."
                value="${esc(state.filters.search)}"
              />
            </div>

            <select id="books-category-filter" class="filter-select" aria-label="Filter by category">
              <option value="all">All Subjects</option>
              ${state.categories
                .map(
                  (c) => `
                <option value="${c.Category_ID}" ${
                    String(state.filters.secondary) === String(c.Category_ID) ? 'selected' : ''
                  }>
                  ${esc(c.Category_Name)}
                </option>
              `
                )
                .join('')}
            </select>

            <select id="books-publisher-filter" class="filter-select" aria-label="Filter by publisher">
              <option value="all">All Publishers</option>
              ${state.publishers
                .map(
                  (p) => `
                <option value="${p.Publisher_ID}" ${
                    String(state.filters.tertiary) === String(p.Publisher_ID) ? 'selected' : ''
                  }>
                  ${esc(p.Publisher_Name)}
                </option>
              `
                )
                .join('')}
            </select>
          </div>
          <div class="filter-meta" id="books-count-meta"></div>
        </div>

        <div id="books-results-container"></div>
      </section>
    `;

    if (admin) {
      document.getElementById('btn-add-book').addEventListener('click', () => openBookDrawer(null));
    } else {
      outlet.querySelectorAll('[data-layout-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.memberCatalogLayout = btn.getAttribute('data-layout-mode');
          renderBooksView(outlet);
        });
      });
    }

    document.getElementById('books-search-input').addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      updateBooksResults();
    });

    document.getElementById('books-category-filter').addEventListener('change', (e) => {
      state.filters.secondary = e.target.value;
      updateBooksResults();
    });

    document.getElementById('books-publisher-filter').addEventListener('change', (e) => {
      state.filters.tertiary = e.target.value;
      updateBooksResults();
    });

    updateBooksResults();
  }

  function updateBooksResults() {
    const container = document.getElementById('books-results-container');
    const meta = document.getElementById('books-count-meta');
    if (!container) return;

    const admin = isAdmin();
    const q = state.filters.search.trim().toLowerCase();
    const catFilter = state.filters.secondary;
    const pubFilter = state.filters.tertiary;

    const filtered = state.books.filter((b) => {
      const matchesQ =
        !q ||
        b.Title.toLowerCase().includes(q) ||
        b.ISBN.toLowerCase().includes(q) ||
        b.Authors.toLowerCase().includes(q) ||
        String(b.Book_ID).includes(q);
      const matchesCat = catFilter === 'all' || String(b.Category_ID) === String(catFilter);
      const matchesPub = pubFilter === 'all' || String(b.Publisher_ID) === String(pubFilter);
      return matchesQ && matchesCat && matchesPub;
    });

    meta.textContent = `${filtered.length} of ${state.books.length} volumes`;

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">${icon('book', 18)}</div>
          <p class="empty-state-title">No volumes match your search</p>
          <p class="empty-state-desc">Try adjusting the title keyword, subject, or publisher filter.</p>
        </div>
      `;
      return;
    }

    // Editorial Book Grid for Member Portal (when 'grid' selected)
    if (!admin && state.memberCatalogLayout === 'grid') {
      container.innerHTML = `
        <div class="catalog-book-grid">
          ${filtered
            .map((book) => {
              const isAvail = book.Available_Copies > 0;
              return `
                <article class="book-editorial-card">
                  <div>
                    <div class="book-spine-header">
                      <div class="book-monogram-plate ${getSpineToneClass(book.Category_ID)}">
                        ${esc(getBookMonogram(book.Title))}
                      </div>
                      ${renderStatusPill(isAvail ? 'Available' : 'Borrowed')}
                    </div>

                    <div class="book-card-category">${esc(book.Category_Name)} · <span class="mono">${esc(book.Publication_Year)}</span></div>
                    <h3 class="book-card-title">${esc(book.Title)}</h3>
                    <p class="book-card-authors">${esc(book.Authors)}</p>
                  </div>

                  <div>
                    <div class="book-card-specs">
                      <span>${esc(book.Publisher_Name)}</span>
                      <span class="mono">${esc(book.ISBN)}</span>
                    </div>
                    <div class="book-card-footer">
                      <span class="mono" style="font-size: 12px; color: var(--text-secondary);">
                        ${book.Available_Copies} of ${book.Total_Copies} on shelf
                      </span>
                      <button
                        type="button"
                        class="btn btn-secondary btn-sm"
                        data-inspect-book="${book.Book_ID}"
                      >
                        <span>View Copies</span>
                        ${icon('chevronRight', 13)}
                      </button>
                    </div>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      `;

      container.querySelectorAll('[data-inspect-book]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.getAttribute('data-inspect-book'));
          const rec = state.books.find((b) => Number(b.Book_ID) === id);
          if (rec) openReadOnlyBookSheet(rec);
        });
      });
      return;
    }

    // Structured Data Table View (Default for Admin, Optional Toggle for Member)
    container.innerHTML = `
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Title</th>
              <th>ISBN</th>
              <th>Year</th>
              <th>Category</th>
              <th>Publisher</th>
              <th>Authors</th>
              ${admin ? '<th class="actions-col">Actions</th>' : '<th>Holdings</th>'}
            </tr>
          </thead>
          <tbody>
            ${filtered
              .map((book) => {
                const availSub = `${book.Available_Copies}/${book.Total_Copies} copies available`;
                return `
                  <tr>
                    <td><span class="id-tag">#${book.Book_ID}</span></td>
                    <td>
                      <div class="entity-cell">
                        <span class="book-mini-spine" style="background-color: ${getSpineHex(book.Category_ID)};"></span>
                        <div>
                          <span class="cell-primary">${esc(book.Title)}</span>
                          <span class="cell-sub mono">${esc(availSub)}</span>
                        </div>
                      </div>
                    </td>
                    <td class="mono">${esc(book.ISBN)}</td>
                    <td class="mono">${esc(book.Publication_Year)}</td>
                    <td>${esc(book.Category_Name)}</td>
                    <td>${esc(book.Publisher_Name)}</td>
                    <td>${esc(book.Authors)}</td>
                    ${
                      admin
                        ? `
                      <td class="actions-col">
                        <div class="row-actions">
                          <button type="button" class="btn-icon" data-edit-book="${book.Book_ID}" title="Edit Book">
                            ${icon('edit', 14)}
                          </button>
                          <button type="button" class="btn-icon danger" data-delete-book="${book.Book_ID}" title="Delete Book">
                            ${icon('trash', 14)}
                          </button>
                        </div>
                      </td>
                    `
                        : `
                      <td>
                        <button type="button" class="btn btn-secondary btn-sm" data-inspect-book="${book.Book_ID}">
                          <span>Copies</span>
                        </button>
                      </td>
                    `
                    }
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;

    if (admin) {
      container.querySelectorAll('[data-edit-book]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.getAttribute('data-edit-book'));
          const rec = state.books.find((b) => Number(b.Book_ID) === id);
          if (rec) openBookDrawer(rec);
        });
      });

      container.querySelectorAll('[data-delete-book]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.getAttribute('data-delete-book'));
          const rec = state.books.find((b) => Number(b.Book_ID) === id);
          if (!rec) return;
          openDeleteConfirm({
            entityLabel: 'Book',
            recordTag: `#${rec.Book_ID} · ${rec.ISBN}`,
            message: `Remove "${rec.Title}" and its author links from the catalog?`,
            onConfirm: async () => {
              await api.deleteBook(rec.Book_ID);
              await reloadAndRefreshView();
              showToast('success', 'Book Removed', `"${rec.Title}" has been deleted.`);
            }
          });
        });
      });
    } else {
      container.querySelectorAll('[data-inspect-book]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.getAttribute('data-inspect-book'));
          const rec = state.books.find((b) => Number(b.Book_ID) === id);
          if (rec) openReadOnlyBookSheet(rec);
        });
      });
    }
  }

  function openBookDrawer(bookRecord = null) {
    const isEdit = Boolean(bookRecord);
    const selectedAuthorIds = new Set(
      isEdit && Array.isArray(bookRecord.Author_IDs) ? bookRecord.Author_IDs.map(Number) : []
    );

    const bodyHtml = `
      <div class="form-group">
        <label class="form-label" for="f-book-title">
          <span>Book Title</span>
          <span class="form-label-hint">Max 50 chars</span>
        </label>
        <input
          id="f-book-title"
          name="Title"
          type="text"
          maxlength="50"
          class="form-input"
          placeholder="e.g. Saatleri Ayarlama Enstitüsü"
          value="${isEdit ? esc(bookRecord.Title) : ''}"
          required
        />
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label" for="f-book-isbn"><span>ISBN</span></label>
          <input
            id="f-book-isbn"
            name="ISBN"
            type="text"
            maxlength="100"
            class="form-input mono"
            placeholder="978-9759955762"
            value="${isEdit ? esc(bookRecord.ISBN) : ''}"
            required
          />
        </div>

        <div class="form-group">
          <label class="form-label" for="f-book-year"><span>Publication Year</span></label>
          <input
            id="f-book-year"
            name="Publication_Year"
            type="number"
            min="1450"
            max="2100"
            class="form-input mono"
            value="${isEdit ? esc(bookRecord.Publication_Year) : new Date().getFullYear()}"
            required
          />
        </div>
      </div>

      <div class="form-group">
        <label class="form-label" for="f-book-category"><span>Subject Category</span></label>
        <select id="f-book-category" name="Category_ID" class="form-select" required>
          <option value="" disabled ${!isEdit ? 'selected' : ''}>Select a category...</option>
          ${state.categories
            .map(
              (c) => `
            <option value="${c.Category_ID}" ${
                isEdit && Number(bookRecord.Category_ID) === Number(c.Category_ID) ? 'selected' : ''
              }>
              ${esc(c.Category_Name)}
            </option>
          `
            )
            .join('')}
        </select>
      </div>

      <div class="form-group">
        <label class="form-label" for="f-book-publisher"><span>Publisher</span></label>
        <select id="f-book-publisher" name="Publisher_ID" class="form-select" required>
          <option value="" disabled ${!isEdit ? 'selected' : ''}>Select a publisher...</option>
          ${state.publishers
            .map(
              (p) => `
            <option value="${p.Publisher_ID}" ${
                isEdit && Number(bookRecord.Publisher_ID) === Number(p.Publisher_ID)
                  ? 'selected'
                  : ''
              }>
              ${esc(p.Publisher_Name)}
            </option>
          `
            )
            .join('')}
        </select>
      </div>

      <div class="form-group">
        <label class="form-label">
          <span>Authors</span>
          <span class="form-label-hint mono" id="author-selected-counter">${selectedAuthorIds.size} selected</span>
        </label>
        <div class="author-multiselect">
          <div class="author-multiselect-search">
            <input
              type="search"
              id="author-picker-filter"
              class="form-input"
              style="height: 33px; font-size: 12.5px;"
              placeholder="Search authors..."
            />
          </div>
          <div class="author-multiselect-list" id="author-picker-list"></div>
        </div>
      </div>
    `;

    openFormDrawer({
      title: isEdit ? 'Edit Catalog Volume' : 'Add New Catalog Volume',
      subtitle: isEdit ? `Catalog ID #${bookRecord.Book_ID}` : 'Create bibliographic entry and assign authors',
      submitLabel: isEdit ? 'Save Volume' : 'Add to Catalog',
      bodyHtml,
      onMount: (formEl) => {
        const listEl = formEl.querySelector('#author-picker-list');
        const searchEl = formEl.querySelector('#author-picker-filter');
        const counterEl = formEl.querySelector('#author-selected-counter');

        function renderChecklist(filterText = '') {
          const fq = filterText.trim().toLowerCase();
          const matching = state.authors.filter(
            (a) =>
              !fq ||
              `${a.First_Name} ${a.Last_Name}`.toLowerCase().includes(fq) ||
              String(a.Nationality || '').toLowerCase().includes(fq)
          );

          listEl.innerHTML = matching
            .map((a) => {
              const checked = selectedAuthorIds.has(Number(a.Author_ID));
              return `
                <label class="author-check-item ${checked ? 'selected' : ''}">
                  <span class="author-check-left">
                    <input type="checkbox" value="${a.Author_ID}" ${checked ? 'checked' : ''} />
                    <span>${esc(a.First_Name)} ${esc(a.Last_Name)}</span>
                  </span>
                  <span class="author-check-meta">${esc(a.Nationality || '')}</span>
                </label>
              `;
            })
            .join('');

          listEl.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
            cb.addEventListener('change', () => {
              const aid = Number(cb.value);
              if (cb.checked) selectedAuthorIds.add(aid);
              else selectedAuthorIds.delete(aid);
              cb.closest('.author-check-item').classList.toggle('selected', cb.checked);
              counterEl.textContent = `${selectedAuthorIds.size} selected`;
            });
          });
        }

        renderChecklist();
        searchEl.addEventListener('input', (e) => renderChecklist(e.target.value));
      },
      onSubmit: async (fd) => {
        if (selectedAuthorIds.size === 0) {
          throw new Error('Please select at least one author.');
        }

        const payload = {
          Title: fd.get('Title'),
          ISBN: fd.get('ISBN'),
          Publication_Year: Number(fd.get('Publication_Year')),
          Category_ID: Number(fd.get('Category_ID')),
          Publisher_ID: Number(fd.get('Publisher_ID')),
          Author_IDs: Array.from(selectedAuthorIds)
        };

        if (isEdit) {
          await api.updateBook(bookRecord.Book_ID, payload);
          await reloadAndRefreshView();
          showToast('success', 'Volume Updated', `"${payload.Title}" has been updated.`);
        } else {
          const created = await api.createBook(payload);
          await reloadAndRefreshView();
          showToast('success', 'Volume Added', `"${created.Title}" added as #${created.Book_ID}.`);
        }
      }
    });
  }

  /* ==========================================================================
     VIEW 3: Physical Copies (BOOK_COPY)
     ========================================================================== */

  function renderCopiesView(outlet) {
    const admin = isAdmin();

    outlet.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">${admin ? 'Physical Copies' : 'Shelf Availability'}</h1>
          <p class="page-description">
            Barcoded shelf items and real-time availability statuses across library stacks.
          </p>
        </div>
        ${
          admin
            ? `
          <div class="page-header-actions">
            <button type="button" class="btn btn-primary" id="btn-add-copy">
              ${icon('plus', 15)}
              <span>Register Copy</span>
            </button>
          </div>
        `
            : ''
        }
      </div>

      <section class="surface-card">
        <div class="filter-toolbar">
          <div class="filter-controls">
            <div class="search-field">
              ${icon('search', 15)}
              <input
                type="search"
                id="copies-search-input"
                class="search-input mono"
                placeholder="Search barcode (ANK-BTK-101) or book title..."
                value="${esc(state.filters.search)}"
              />
            </div>

            <select id="copies-status-filter" class="filter-select" aria-label="Filter by shelf status">
              <option value="all">All Shelf Statuses</option>
              ${['Available', 'Borrowed', 'Maintenance', 'Lost']
                .map(
                  (st) => `
                <option value="${st}" ${state.filters.secondary === st ? 'selected' : ''}>${st}</option>
              `
                )
                .join('')}
            </select>
          </div>
          <div class="filter-meta" id="copies-count-meta"></div>
        </div>

        <div class="table-scroll" id="copies-table-container"></div>
      </section>
    `;

    if (admin) {
      document.getElementById('btn-add-copy').addEventListener('click', () => openCopyDrawer(null));
    }

    document.getElementById('copies-search-input').addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      updateCopiesTable();
    });

    document.getElementById('copies-status-filter').addEventListener('change', (e) => {
      state.filters.secondary = e.target.value;
      updateCopiesTable();
    });

    updateCopiesTable();
  }

  function updateCopiesTable() {
    const container = document.getElementById('copies-table-container');
    const meta = document.getElementById('copies-count-meta');
    if (!container) return;

    const admin = isAdmin();
    const q = state.filters.search.trim().toLowerCase();
    const statusFilter = state.filters.secondary;

    const filtered = state.copies.filter((c) => {
      const matchesQ =
        !q ||
        c.Barcode.toLowerCase().includes(q) ||
        c.Book_Title.toLowerCase().includes(q) ||
        String(c.Copy_ID).includes(q);
      const matchesStatus = statusFilter === 'all' || c.Copy_Status === statusFilter;
      return matchesQ && matchesStatus;
    });

    meta.textContent = `${filtered.length} of ${state.copies.length} copies`;

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">${icon('barcode', 18)}</div>
          <p class="empty-state-title">No matching shelf copies</p>
          <p class="empty-state-desc">Clear the barcode filter to view all registered copies.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>Copy ID</th>
            <th>Barcode</th>
            <th>Book Title</th>
            <th>Shelf Status</th>
            ${admin ? '<th>Quick Status</th><th class="actions-col">Actions</th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${filtered
            .map(
              (copy) => `
            <tr>
              <td><span class="id-tag">#${copy.Copy_ID}</span></td>
              <td><span class="code-chip">${esc(copy.Barcode)}</span></td>
              <td>
                <span class="cell-primary">${esc(copy.Book_Title)}</span>
                <span class="cell-sub mono">Book #${copy.Book_ID}${copy.ISBN ? ` · ${esc(copy.ISBN)}` : ''}</span>
              </td>
              <td>${renderStatusPill(copy.Copy_Status)}</td>
              ${
                admin
                  ? `
                <td>
                  <select
                    class="inline-status-select"
                    data-quick-copy-status="${copy.Copy_ID}"
                    aria-label="Update status for ${esc(copy.Barcode)}"
                  >
                    ${['Available', 'Borrowed', 'Maintenance', 'Lost']
                      .map(
                        (st) => `
                      <option value="${st}" ${copy.Copy_Status === st ? 'selected' : ''}>${st}</option>
                    `
                      )
                      .join('')}
                  </select>
                </td>
                <td class="actions-col">
                  <div class="row-actions">
                    <button type="button" class="btn-icon" data-edit-copy="${copy.Copy_ID}" title="Edit Copy">
                      ${icon('edit', 14)}
                    </button>
                    <button type="button" class="btn-icon danger" data-delete-copy="${copy.Copy_ID}" title="Delete Copy">
                      ${icon('trash', 14)}
                    </button>
                  </div>
                </td>
              `
                  : ''
              }
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    `;

    if (admin) {
      container.querySelectorAll('[data-quick-copy-status]').forEach((sel) => {
        sel.addEventListener('change', async () => {
          const copyId = Number(sel.getAttribute('data-quick-copy-status'));
          const nextStatus = sel.value;
          try {
            const updated = await api.updateBookCopyStatus(copyId, nextStatus);
            await reloadAndRefreshView();
            showToast('success', 'Shelf Status Updated', `${updated.Barcode} marked as ${nextStatus}.`);
          } catch (err) {
            showToast('error', 'Update Failed', err.message);
            await reloadAndRefreshView();
          }
        });
      });

      container.querySelectorAll('[data-edit-copy]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.getAttribute('data-edit-copy'));
          const rec = state.copies.find((c) => Number(c.Copy_ID) === id);
          if (rec) openCopyDrawer(rec);
        });
      });

      container.querySelectorAll('[data-delete-copy]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.getAttribute('data-delete-copy'));
          const rec = state.copies.find((c) => Number(c.Copy_ID) === id);
          if (!rec) return;
          openDeleteConfirm({
            entityLabel: 'Physical Copy',
            recordTag: `Copy #${rec.Copy_ID} · ${rec.Barcode}`,
            message: `Remove physical copy "${rec.Barcode}" (${rec.Book_Title}) from holdings?`,
            onConfirm: async () => {
              await api.deleteBookCopy(rec.Copy_ID);
              await reloadAndRefreshView();
              showToast('success', 'Copy Removed', `Deleted barcode ${rec.Barcode}.`);
            }
          });
        });
      });
    }
  }

  function openCopyDrawer(copyRecord = null) {
    const isEdit = Boolean(copyRecord);
    const maxCopyNum = state.copies.reduce((m, c) => {
      const numMatch = String(c.Barcode || '').match(/(\d+)$/);
      return numMatch ? Math.max(m, Number(numMatch[1])) : m;
    }, 100);
    const suggestedBarcode = `ANK-BTK-${maxCopyNum + 1}`;

    openFormDrawer({
      title: isEdit ? 'Edit Physical Copy' : 'Register Physical Copy',
      subtitle: isEdit ? `Copy #${copyRecord.Copy_ID}` : 'Assign institutional barcode to a catalog title',
      submitLabel: isEdit ? 'Save Copy' : 'Register Copy',
      bodyHtml: `
        <div class="form-group">
          <label class="form-label" for="f-copy-barcode"><span>Shelf Barcode</span></label>
          <input
            id="f-copy-barcode"
            name="Barcode"
            type="text"
            maxlength="100"
            class="form-input mono"
            value="${isEdit ? esc(copyRecord.Barcode) : suggestedBarcode}"
            required
          />
        </div>

        <div class="form-group">
          <label class="form-label" for="f-copy-book"><span>Catalog Volume</span></label>
          <select id="f-copy-book" name="Book_ID" class="form-select" required>
            ${state.books
              .map(
                (b) => `
              <option value="${b.Book_ID}" ${
                  isEdit && Number(copyRecord.Book_ID) === Number(b.Book_ID) ? 'selected' : ''
                }>
                #${b.Book_ID} — ${esc(b.Title)}
              </option>
            `
              )
              .join('')}
          </select>
        </div>

        <div class="form-group">
          <label class="form-label" for="f-copy-status"><span>Initial Status</span></label>
          <select id="f-copy-status" name="Copy_Status" class="form-select" required>
            ${['Available', 'Borrowed', 'Maintenance', 'Lost']
              .map(
                (st) => `
              <option value="${st}" ${(isEdit ? copyRecord.Copy_Status : 'Available') === st ? 'selected' : ''}>${st}</option>
            `
              )
              .join('')}
          </select>
        </div>
      `,
      onSubmit: async (fd) => {
        const payload = {
          Barcode: fd.get('Barcode'),
          Book_ID: Number(fd.get('Book_ID')),
          Copy_Status: fd.get('Copy_Status')
        };
        if (isEdit) {
          await api.updateBookCopy(copyRecord.Copy_ID, payload);
          await reloadAndRefreshView();
          showToast('success', 'Copy Updated', `Saved changes to ${payload.Barcode}.`);
        } else {
          const created = await api.createBookCopy(payload);
          await reloadAndRefreshView();
          showToast('success', 'Copy Registered', `Barcode ${created.Barcode} added to holdings.`);
        }
      }
    });
  }

  /* ==========================================================================
     VIEW 4: Loans & Circulation (LOAN — Admin)
     ========================================================================== */

  function renderLoansView(outlet) {
    outlet.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Loans &amp; Circulation</h1>
          <p class="page-description">Issue volumes to patrons, monitor due dates, and record book returns.</p>
        </div>
        <div class="page-header-actions">
          <button type="button" class="btn btn-primary" id="btn-issue-loan">
            ${icon('plus', 15)}
            <span>Issue New Loan</span>
          </button>
        </div>
      </div>

      <section class="surface-card">
        <div class="filter-toolbar">
          <div class="filter-controls">
            <div class="search-field">
              ${icon('search', 15)}
              <input
                type="search"
                id="loans-search-input"
                class="search-input"
                placeholder="Search patron, barcode, title, or loan ID..."
                value="${esc(state.filters.search)}"
              />
            </div>

            <select id="loans-status-filter" class="filter-select" aria-label="Filter loan status">
              <option value="all">All Loans</option>
              <option value="active" ${state.filters.secondary === 'active' ? 'selected' : ''}>Active (Checked Out)</option>
              <option value="Overdue" ${state.filters.secondary === 'Overdue' ? 'selected' : ''}>Overdue</option>
              <option value="Returned" ${state.filters.secondary === 'Returned' ? 'selected' : ''}>Returned</option>
            </select>
          </div>
          <div class="filter-meta" id="loans-count-meta"></div>
        </div>

        <div class="table-scroll" id="loans-table-container"></div>
      </section>
    `;

    document.getElementById('btn-issue-loan').addEventListener('click', () => openLoanDrawer(null));
    document.getElementById('loans-search-input').addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      updateLoansTable();
    });
    document.getElementById('loans-status-filter').addEventListener('change', (e) => {
      state.filters.secondary = e.target.value;
      updateLoansTable();
    });

    updateLoansTable();
  }

  function updateLoansTable() {
    const container = document.getElementById('loans-table-container');
    const meta = document.getElementById('loans-count-meta');
    if (!container) return;

    const q = state.filters.search.trim().toLowerCase();
    const stFilter = state.filters.secondary;

    const filtered = state.loans.filter((l) => {
      const matchesQ =
        !q ||
        l.Member_Name.toLowerCase().includes(q) ||
        l.Barcode.toLowerCase().includes(q) ||
        l.Book_Title.toLowerCase().includes(q) ||
        l.Employee_Name.toLowerCase().includes(q) ||
        String(l.Loan_ID).includes(q);
      const matchesStatus =
        stFilter === 'all' ||
        (stFilter === 'active' && !l.Return_Date) ||
        l.Loan_Status === stFilter;
      return matchesQ && matchesStatus;
    });

    meta.textContent = `${filtered.length} of ${state.loans.length} loans`;

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">${icon('circulation', 18)}</div>
          <p class="empty-state-title">No circulation loans found</p>
          <p class="empty-state-desc">No records match the current filter criteria.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>Loan ID</th>
            <th>Member</th>
            <th>Copy &amp; Volume</th>
            <th>Issued By</th>
            <th>Borrowed</th>
            <th>Due Date</th>
            <th>Returned</th>
            <th class="actions-col">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${filtered
            .map(
              (loan) => `
            <tr>
              <td><span class="id-tag">#${loan.Loan_ID}</span></td>
              <td>
                <div class="entity-cell">
                  <span class="avatar-monogram sm">${esc(getInitials(loan.Member_Name))}</span>
                  <div>
                    <span class="cell-primary">${esc(loan.Member_Name)}</span>
                    <span class="cell-sub mono">Card #${loan.Member_ID}</span>
                  </div>
                </div>
              </td>
              <td>
                <span class="cell-primary">${esc(loan.Book_Title)}</span>
                <span class="cell-sub mono">${esc(loan.Barcode)} · Copy #${loan.Copy_ID}</span>
              </td>
              <td>
                <span>${esc(loan.Employee_Name)}</span>
                <span class="cell-sub mono">Staff #${loan.Employee_ID}</span>
              </td>
              <td class="mono">${esc(loan.Borrow_Date)}</td>
              <td class="mono">${esc(loan.Due_Date)}</td>
              <td>
                ${
                  loan.Return_Date
                    ? `<span class="mono">${esc(loan.Return_Date)}</span>`
                    : renderStatusPill(loan.Loan_Status)
                }
              </td>
              <td class="actions-col">
                <div class="row-actions">
                  ${
                    !loan.Return_Date
                      ? `
                    <button type="button" class="btn btn-secondary btn-sm" data-return-loan="${loan.Loan_ID}">
                      ${icon('returnBook', 13)}
                      <span>Mark Returned</span>
                    </button>
                  `
                      : ''
                  }
                  <button type="button" class="btn-icon" data-edit-loan="${loan.Loan_ID}" title="Edit Loan">
                    ${icon('edit', 14)}
                  </button>
                  <button type="button" class="btn-icon danger" data-delete-loan="${loan.Loan_ID}" title="Delete Loan">
                    ${icon('trash', 14)}
                  </button>
                </div>
              </td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    `;

    container.querySelectorAll('[data-return-loan]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const loanId = Number(btn.getAttribute('data-return-loan'));
        btn.disabled = true;
        try {
          const updated = await api.markLoanReturned(loanId);
          await reloadAndRefreshView();
          showToast(
            'success',
            'Volume Returned',
            `Loan #${loanId} closed; ${updated.Barcode} returned to shelf.`
          );
        } catch (err) {
          btn.disabled = false;
          showToast('error', 'Return Failed', err.message);
        }
      });
    });

    container.querySelectorAll('[data-edit-loan]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-edit-loan'));
        const rec = state.loans.find((l) => Number(l.Loan_ID) === id);
        if (rec) openLoanDrawer(rec);
      });
    });

    container.querySelectorAll('[data-delete-loan]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-delete-loan'));
        const rec = state.loans.find((l) => Number(l.Loan_ID) === id);
        if (!rec) return;
        openDeleteConfirm({
          entityLabel: 'Loan Record',
          recordTag: `Loan #${rec.Loan_ID} · ${rec.Barcode}`,
          message: `Delete circulation Loan #${rec.Loan_ID} for ${rec.Member_Name}?`,
          onConfirm: async () => {
            await api.deleteLoan(rec.Loan_ID);
            await reloadAndRefreshView();
            showToast('success', 'Loan Deleted', `Removed Loan #${rec.Loan_ID}.`);
          }
        });
      });
    });
  }

  function openLoanDrawer(loanRecord = null) {
    const isEdit = Boolean(loanRecord);
    const today = api.getTodayISO();
    const defaultDue = addDaysISO(today, 14);
    const defaultEmpId =
      state.session.user.employeeId ||
      (state.employees[0] && state.employees[0].Employee_ID) ||
      1;

    const selectableCopies = state.copies.filter(
      (c) =>
        c.Copy_Status === 'Available' ||
        (isEdit && Number(c.Copy_ID) === Number(loanRecord.Copy_ID))
    );

    openFormDrawer({
      title: isEdit ? 'Edit Circulation Loan' : 'Issue New Loan',
      subtitle: isEdit ? `Loan #${loanRecord.Loan_ID}` : 'Check out an available shelf copy to a registered member',
      submitLabel: isEdit ? 'Save Loan' : 'Issue Loan',
      bodyHtml: `
        <div class="form-group">
          <label class="form-label" for="f-loan-member"><span>Library Member</span></label>
          <select id="f-loan-member" name="Member_ID" class="form-select" required>
            <option value="" disabled ${!isEdit ? 'selected' : ''}>Select member...</option>
            ${state.members
              .map(
                (m) => `
              <option value="${m.Member_ID}" ${
                  isEdit && Number(loanRecord.Member_ID) === Number(m.Member_ID) ? 'selected' : ''
                }>
                ${esc(m.First_Name)} ${esc(m.Last_Name)} (Card #${m.Member_ID} · ${esc(m.Membership_Status)})
              </option>
            `
              )
              .join('')}
          </select>
        </div>

        <div class="form-group">
          <label class="form-label" for="f-loan-copy"><span>Physical Copy</span></label>
          <select id="f-loan-copy" name="Copy_ID" class="form-select" required>
            ${
              selectableCopies.length === 0
                ? '<option value="" disabled selected>No available copies on shelf</option>'
                : selectableCopies
                    .map(
                      (c) => `
                  <option value="${c.Copy_ID}" ${
                        isEdit && Number(loanRecord.Copy_ID) === Number(c.Copy_ID) ? 'selected' : ''
                      }>
                    ${esc(c.Barcode)} — ${esc(c.Book_Title)}
                  </option>
                `
                    )
                    .join('')
            }
          </select>
        </div>

        <div class="form-group">
          <label class="form-label" for="f-loan-emp"><span>Issuing Staff Member</span></label>
          <select id="f-loan-emp" name="Employee_ID" class="form-select" required>
            ${state.employees
              .map(
                (e) => `
              <option value="${e.Employee_ID}" ${
                  Number(isEdit ? loanRecord.Employee_ID : defaultEmpId) === Number(e.Employee_ID)
                    ? 'selected'
                    : ''
                }>
                ${esc(e.First_Name)} ${esc(e.Last_Name)} (${esc(e.Position)})
              </option>
            `
              )
              .join('')}
          </select>
        </div>

        <div class="form-row-2">
          <div class="form-group">
            <label class="form-label" for="f-loan-borrow"><span>Borrow Date</span></label>
            <input
              id="f-loan-borrow"
              name="Borrow_Date"
              type="date"
              class="form-input mono"
              value="${isEdit ? esc(loanRecord.Borrow_Date) : today}"
              required
            />
          </div>

          <div class="form-group">
            <label class="form-label" for="f-loan-due"><span>Due Date</span></label>
            <input
              id="f-loan-due"
              name="Due_Date"
              type="date"
              class="form-input mono"
              value="${isEdit ? esc(loanRecord.Due_Date) : defaultDue}"
              required
            />
          </div>
        </div>

        ${
          isEdit
            ? `
          <div class="form-group">
            <label class="form-label" for="f-loan-return">
              <span>Return Date</span>
              <span class="form-label-hint">Leave blank if still active</span>
            </label>
            <input
              id="f-loan-return"
              name="Return_Date"
              type="date"
              class="form-input mono"
              value="${loanRecord.Return_Date ? esc(loanRecord.Return_Date) : ''}"
            />
          </div>
        `
            : ''
        }
      `,
      onSubmit: async (fd) => {
        const payload = {
          Member_ID: Number(fd.get('Member_ID')),
          Copy_ID: Number(fd.get('Copy_ID')),
          Employee_ID: Number(fd.get('Employee_ID')),
          Borrow_Date: fd.get('Borrow_Date'),
          Due_Date: fd.get('Due_Date'),
          Return_Date: isEdit ? fd.get('Return_Date') || null : null
        };

        if (isEdit) {
          await api.updateLoan(loanRecord.Loan_ID, payload);
          await reloadAndRefreshView();
          showToast('success', 'Loan Updated', `Saved changes to Loan #${loanRecord.Loan_ID}.`);
        } else {
          const created = await api.createLoan(payload);
          await reloadAndRefreshView();
          showToast(
            'success',
            'Loan Issued',
            `Checked out ${created.Barcode} to ${created.Member_Name}.`
          );
        }
      }
    });
  }

  /* ==========================================================================
     VIEW 5: Fines & Billing (FINE — Admin)
     ========================================================================== */

  function renderFinesView(outlet) {
    outlet.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Fines &amp; Settlements</h1>
          <p class="page-description">Overdue fee assessments, patron balances, and payment settlements.</p>
        </div>
        <div class="page-header-actions">
          <button type="button" class="btn btn-primary" id="btn-record-fine">
            ${icon('plus', 15)}
            <span>Record Fine</span>
          </button>
        </div>
      </div>

      <section class="surface-card">
        <div class="filter-toolbar">
          <div class="filter-controls">
            <div class="search-field">
              ${icon('search', 15)}
              <input
                type="search"
                id="fines-search-input"
                class="search-input"
                placeholder="Search member, loan ID, or book title..."
                value="${esc(state.filters.search)}"
              />
            </div>

            <select id="fines-status-filter" class="filter-select" aria-label="Filter payment status">
              <option value="all">All Payment Statuses</option>
              <option value="Unpaid" ${state.filters.secondary === 'Unpaid' ? 'selected' : ''}>Unpaid</option>
              <option value="Paid" ${state.filters.secondary === 'Paid' ? 'selected' : ''}>Paid</option>
              <option value="No Fine" ${state.filters.secondary === 'No Fine' ? 'selected' : ''}>No Fine</option>
            </select>
          </div>
          <div class="filter-meta" id="fines-count-meta"></div>
        </div>

        <div class="table-scroll" id="fines-table-container"></div>
      </section>
    `;

    document.getElementById('btn-record-fine').addEventListener('click', () => openFineDrawer(null));
    document.getElementById('fines-search-input').addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      updateFinesTable();
    });
    document.getElementById('fines-status-filter').addEventListener('change', (e) => {
      state.filters.secondary = e.target.value;
      updateFinesTable();
    });

    updateFinesTable();
  }

  function updateFinesTable() {
    const container = document.getElementById('fines-table-container');
    const meta = document.getElementById('fines-count-meta');
    if (!container) return;

    const q = state.filters.search.trim().toLowerCase();
    const stFilter = state.filters.secondary;

    const filtered = state.fines.filter((f) => {
      const matchesQ =
        !q ||
        f.Member_Name.toLowerCase().includes(q) ||
        f.Book_Title.toLowerCase().includes(q) ||
        String(f.Fine_ID).includes(q) ||
        String(f.Loan_ID).includes(q);
      const matchesSt = stFilter === 'all' || f.Payment_Status === stFilter;
      return matchesQ && matchesSt;
    });

    meta.textContent = `${filtered.length} of ${state.fines.length} records`;

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">${icon('fines', 18)}</div>
          <p class="empty-state-title">No fine records match</p>
          <p class="empty-state-desc">Adjust your search or status filter.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>Fine ID</th>
            <th>Loan Reference</th>
            <th>Member</th>
            <th>Amount</th>
            <th>Status</th>
            <th>Payment Date</th>
            <th class="actions-col">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${filtered
            .map(
              (fine) => `
            <tr>
              <td><span class="id-tag">#${fine.Fine_ID}</span></td>
              <td>
                <span class="code-chip">Loan #${fine.Loan_ID}</span>
                <span class="cell-sub">${esc(fine.Book_Title)}</span>
              </td>
              <td>
                <div class="entity-cell">
                  <span class="avatar-monogram sm">${esc(getInitials(fine.Member_Name))}</span>
                  <div>
                    <span class="cell-primary">${esc(fine.Member_Name)}</span>
                    ${fine.Member_ID ? `<span class="cell-sub mono">Card #${fine.Member_ID}</span>` : ''}
                  </div>
                </div>
              </td>
              <td class="mono" style="font-weight: 600;">${formatCurrency(fine.Fine_Amount)}</td>
              <td>${renderStatusPill(fine.Payment_Status)}</td>
              <td class="mono">${fine.Payment_Date ? esc(fine.Payment_Date) : '—'}</td>
              <td class="actions-col">
                <div class="row-actions">
                  ${
                    fine.Payment_Status === 'Unpaid'
                      ? `
                    <button type="button" class="btn btn-secondary btn-sm" data-pay-fine="${fine.Fine_ID}">
                      ${icon('check', 13)}
                      <span>Mark as Paid</span>
                    </button>
                  `
                      : ''
                  }
                  <button type="button" class="btn-icon" data-edit-fine="${fine.Fine_ID}" title="Edit Fine">
                    ${icon('edit', 14)}
                  </button>
                  <button type="button" class="btn-icon danger" data-delete-fine="${fine.Fine_ID}" title="Delete Fine">
                    ${icon('trash', 14)}
                  </button>
                </div>
              </td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    `;

    container.querySelectorAll('[data-pay-fine]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const fineId = Number(btn.getAttribute('data-pay-fine'));
        btn.disabled = true;
        try {
          const updated = await api.markFinePaid(fineId);
          await reloadAndRefreshView();
          showToast(
            'success',
            'Fine Settled',
            `Recorded ${formatCurrency(updated.Fine_Amount)} payment for ${updated.Member_Name}.`
          );
        } catch (err) {
          btn.disabled = false;
          showToast('error', 'Settlement Failed', err.message);
        }
      });
    });

    container.querySelectorAll('[data-edit-fine]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-edit-fine'));
        const rec = state.fines.find((f) => Number(f.Fine_ID) === id);
        if (rec) openFineDrawer(rec);
      });
    });

    container.querySelectorAll('[data-delete-fine]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-delete-fine'));
        const rec = state.fines.find((f) => Number(f.Fine_ID) === id);
        if (!rec) return;
        openDeleteConfirm({
          entityLabel: 'Fine Record',
          recordTag: `Fine #${rec.Fine_ID} · ${formatCurrency(rec.Fine_Amount)}`,
          message: `Delete Fine #${rec.Fine_ID} for ${rec.Member_Name}?`,
          onConfirm: async () => {
            await api.deleteFine(rec.Fine_ID);
            await reloadAndRefreshView();
            showToast('success', 'Fine Deleted', `Removed Fine #${rec.Fine_ID}.`);
          }
        });
      });
    });
  }

  function openFineDrawer(fineRecord = null) {
    const isEdit = Boolean(fineRecord);
    const today = api.getTodayISO();
    const existingFineLoanIds = new Set(
      state.fines
        .filter((f) => !isEdit || Number(f.Fine_ID) !== Number(fineRecord.Fine_ID))
        .map((f) => Number(f.Loan_ID))
    );
    const availableLoans = state.loans.filter((l) => !existingFineLoanIds.has(Number(l.Loan_ID)));

    openFormDrawer({
      title: isEdit ? 'Edit Fine Assessment' : 'Record New Fine',
      subtitle: isEdit ? `Fine #${fineRecord.Fine_ID}` : 'Assess an overdue or replacement fee on a circulation loan',
      submitLabel: isEdit ? 'Save Fine' : 'Record Fine',
      bodyHtml: `
        <div class="form-group">
          <label class="form-label" for="f-fine-loan"><span>Associated Loan</span></label>
          <select id="f-fine-loan" name="Loan_ID" class="form-select" required>
            ${
              availableLoans.length === 0
                ? '<option value="" disabled selected>All loans already have a fine record</option>'
                : `<option value="" disabled ${!isEdit ? 'selected' : ''}>Select loan...</option>` +
                  availableLoans
                    .map(
                      (l) => `
                    <option value="${l.Loan_ID}" ${
                        isEdit && Number(fineRecord.Loan_ID) === Number(l.Loan_ID) ? 'selected' : ''
                      }>
                      Loan #${l.Loan_ID} — ${esc(l.Member_Name)} (${esc(l.Book_Title)})
                    </option>
                  `
                    )
                    .join('')
            }
          </select>
        </div>

        <div class="form-row-2">
          <div class="form-group">
            <label class="form-label" for="f-fine-amount"><span>Amount (TL)</span></label>
            <input
              id="f-fine-amount"
              name="Fine_Amount"
              type="number"
              step="0.01"
              min="0"
              class="form-input mono"
              value="${isEdit ? Number(fineRecord.Fine_Amount).toFixed(2) : '25.00'}"
              required
            />
          </div>

          <div class="form-group">
            <label class="form-label" for="f-fine-status"><span>Payment Status</span></label>
            <select id="f-fine-status" name="Payment_Status" class="form-select" required>
              <option value="Unpaid" ${(isEdit ? fineRecord.Payment_Status : 'Unpaid') === 'Unpaid' ? 'selected' : ''}>Unpaid</option>
              <option value="Paid" ${(isEdit ? fineRecord.Payment_Status : 'Unpaid') === 'Paid' ? 'selected' : ''}>Paid</option>
              <option value="No Fine" ${(isEdit ? fineRecord.Payment_Status : 'Unpaid') === 'No Fine' ? 'selected' : ''}>No Fine</option>
            </select>
          </div>
        </div>

        <div class="form-group" id="fine-payment-date-group">
          <label class="form-label" for="f-fine-paydate"><span>Payment Date</span></label>
          <input
            id="f-fine-paydate"
            name="Payment_Date"
            type="date"
            class="form-input mono"
            value="${isEdit && fineRecord.Payment_Date ? esc(fineRecord.Payment_Date) : today}"
          />
        </div>
      `,
      onMount: (formEl) => {
        const statusSel = formEl.querySelector('#f-fine-status');
        const dateGroup = formEl.querySelector('#fine-payment-date-group');
        const sync = () => {
          dateGroup.style.display = statusSel.value === 'Paid' ? 'block' : 'none';
        };
        sync();
        statusSel.addEventListener('change', sync);
      },
      onSubmit: async (fd) => {
        const status = fd.get('Payment_Status');
        const payload = {
          Loan_ID: Number(fd.get('Loan_ID')),
          Fine_Amount: parseFloat(fd.get('Fine_Amount')),
          Payment_Status: status,
          Payment_Date: status === 'Paid' ? fd.get('Payment_Date') || today : null
        };

        if (isEdit) {
          await api.updateFine(fineRecord.Fine_ID, payload);
          await reloadAndRefreshView();
          showToast('success', 'Fine Updated', `Updated Fine #${fineRecord.Fine_ID}.`);
        } else {
          const created = await api.createFine(payload);
          await reloadAndRefreshView();
          showToast(
            'success',
            'Fine Recorded',
            `Assessed ${formatCurrency(created.Fine_Amount)} (#${created.Fine_ID}).`
          );
        }
      }
    });
  }

  /* ==========================================================================
     VIEW 6: Members Directory (MEMBER — Admin)
     ========================================================================== */

  function renderMembersView(outlet) {
    outlet.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Library Members</h1>
          <p class="page-description">Patron registry, contact records, and institutional card standing.</p>
        </div>
        <div class="page-header-actions">
          <button type="button" class="btn btn-primary" id="btn-add-member">
            ${icon('plus', 15)}
            <span>Register Member</span>
          </button>
        </div>
      </div>

      <section class="surface-card">
        <div class="filter-toolbar">
          <div class="filter-controls">
            <div class="search-field">
              ${icon('search', 15)}
              <input
                type="search"
                id="members-search-input"
                class="search-input"
                placeholder="Search name, email, phone, or card ID..."
                value="${esc(state.filters.search)}"
              />
            </div>

            <select id="members-status-filter" class="filter-select" aria-label="Filter membership standing">
              <option value="all">All Standings</option>
              ${['Active', 'Suspended', 'Expired']
                .map(
                  (st) => `
                <option value="${st}" ${state.filters.secondary === st ? 'selected' : ''}>${st}</option>
              `
                )
                .join('')}
            </select>
          </div>
          <div class="filter-meta" id="members-count-meta"></div>
        </div>

        <div class="table-scroll" id="members-table-container"></div>
      </section>
    `;

    document.getElementById('btn-add-member').addEventListener('click', () => openMemberDrawer(null));
    document.getElementById('members-search-input').addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      updateMembersTable();
    });
    document.getElementById('members-status-filter').addEventListener('change', (e) => {
      state.filters.secondary = e.target.value;
      updateMembersTable();
    });

    updateMembersTable();
  }

  function updateMembersTable() {
    const container = document.getElementById('members-table-container');
    const meta = document.getElementById('members-count-meta');
    if (!container) return;

    const q = state.filters.search.trim().toLowerCase();
    const stFilter = state.filters.secondary;

    const filtered = state.members.filter((m) => {
      const matchesQ =
        !q ||
        `${m.First_Name} ${m.Last_Name}`.toLowerCase().includes(q) ||
        m.Email.toLowerCase().includes(q) ||
        m.Phone.toLowerCase().includes(q) ||
        String(m.Member_ID).includes(q);
      const matchesSt = stFilter === 'all' || m.Membership_Status === stFilter;
      return matchesQ && matchesSt;
    });

    meta.textContent = `${filtered.length} of ${state.members.length} members`;

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">${icon('members', 18)}</div>
          <p class="empty-state-title">No member records match</p>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>Member ID</th>
            <th>Patron Name</th>
            <th>Email</th>
            <th>Phone</th>
            <th>Registered</th>
            <th>Standing</th>
            <th class="actions-col">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${filtered
            .map(
              (m) => `
            <tr>
              <td><span class="id-tag">#${m.Member_ID}</span></td>
              <td>
                <div class="entity-cell">
                  <span class="avatar-monogram sm">${esc(getInitials(`${m.First_Name} ${m.Last_Name}`))}</span>
                  <span class="cell-primary">${esc(m.First_Name)} ${esc(m.Last_Name)}</span>
                </div>
              </td>
              <td>${esc(m.Email)}</td>
              <td class="mono">${esc(m.Phone)}</td>
              <td class="mono">${esc(m.Registration_Date)}</td>
              <td>${renderStatusPill(m.Membership_Status)}</td>
              <td class="actions-col">
                <div class="row-actions">
                  <button type="button" class="btn-icon" data-edit-member="${m.Member_ID}" title="Edit Member">
                    ${icon('edit', 14)}
                  </button>
                  <button type="button" class="btn-icon danger" data-delete-member="${m.Member_ID}" title="Delete Member">
                    ${icon('trash', 14)}
                  </button>
                </div>
              </td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    `;

    container.querySelectorAll('[data-edit-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-edit-member'));
        const rec = state.members.find((m) => Number(m.Member_ID) === id);
        if (rec) openMemberDrawer(rec);
      });
    });

    container.querySelectorAll('[data-delete-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-delete-member'));
        const rec = state.members.find((m) => Number(m.Member_ID) === id);
        if (!rec) return;
        openDeleteConfirm({
          entityLabel: 'Member',
          recordTag: `Card #${rec.Member_ID} · ${rec.Email}`,
          message: `Remove patron "${rec.First_Name} ${rec.Last_Name}" from the member directory?`,
          onConfirm: async () => {
            await api.deleteMember(rec.Member_ID);
            await reloadAndRefreshView();
            showToast('success', 'Member Removed', `Deleted ${rec.First_Name} ${rec.Last_Name}.`);
          }
        });
      });
    });
  }

  function openMemberDrawer(memberRecord = null) {
    const isEdit = Boolean(memberRecord);
    const today = api.getTodayISO();

    openFormDrawer({
      title: isEdit ? 'Edit Member Profile' : 'Register New Member',
      subtitle: isEdit ? `Card #${memberRecord.Member_ID}` : 'Issue library membership credentials',
      submitLabel: isEdit ? 'Save Member' : 'Register Member',
      bodyHtml: `
        <div class="form-row-2">
          <div class="form-group">
            <label class="form-label" for="f-mem-first"><span>First Name</span></label>
            <input id="f-mem-first" name="First_Name" type="text" class="form-input" value="${isEdit ? esc(memberRecord.First_Name) : ''}" required />
          </div>
          <div class="form-group">
            <label class="form-label" for="f-mem-last"><span>Last Name</span></label>
            <input id="f-mem-last" name="Last_Name" type="text" class="form-input" value="${isEdit ? esc(memberRecord.Last_Name) : ''}" required />
          </div>
        </div>

        <div class="form-group">
          <label class="form-label" for="f-mem-email"><span>Email Address</span></label>
          <input id="f-mem-email" name="Email" type="email" class="form-input" placeholder="patron@university.edu" value="${isEdit ? esc(memberRecord.Email) : ''}" required />
        </div>

        <div class="form-group">
          <label class="form-label" for="f-mem-phone"><span>Phone Number</span></label>
          <input id="f-mem-phone" name="Phone" type="text" maxlength="20" class="form-input mono" placeholder="05321110606" value="${isEdit ? esc(memberRecord.Phone) : ''}" required />
        </div>

        <div class="form-group">
          <label class="form-label" for="f-mem-password">
            <span>${isEdit ? 'New Password' : 'Account Password'}</span>
            ${isEdit ? '<span class="form-label-hint">Leave blank to keep current</span>' : ''}
          </label>
          <input
            id="f-mem-password"
            name="Password"
            type="password"
            class="form-input"
            placeholder="${isEdit ? 'Unchanged unless entered' : 'Minimum 4 characters'}"
            ${isEdit ? '' : 'required'}
          />
        </div>

        <div class="form-row-2">
          <div class="form-group">
            <label class="form-label" for="f-mem-reg"><span>Registration Date</span></label>
            <input id="f-mem-reg" name="Registration_Date" type="date" class="form-input mono" value="${isEdit ? esc(memberRecord.Registration_Date) : today}" required />
          </div>
          <div class="form-group">
            <label class="form-label" for="f-mem-status"><span>Standing</span></label>
            <select id="f-mem-status" name="Membership_Status" class="form-select" required>
              ${['Active', 'Suspended', 'Expired']
                .map(
                  (st) => `
                <option value="${st}" ${(isEdit ? memberRecord.Membership_Status : 'Active') === st ? 'selected' : ''}>${st}</option>
              `
                )
                .join('')}
            </select>
          </div>
        </div>
      `,
      onSubmit: async (fd) => {
        const payload = {
          First_Name: fd.get('First_Name'),
          Last_Name: fd.get('Last_Name'),
          Email: fd.get('Email'),
          Phone: fd.get('Phone'),
          Registration_Date: fd.get('Registration_Date'),
          Membership_Status: fd.get('Membership_Status'),
          ...(fd.get('Password') ? { Password: fd.get('Password') } : {})
        };

        if (isEdit) {
          await api.updateMember(memberRecord.Member_ID, payload);
          await reloadAndRefreshView();
          showToast('success', 'Member Updated', `Saved ${payload.First_Name} ${payload.Last_Name}.`);
        } else {
          const created = await api.createMember(payload);
          await reloadAndRefreshView();
          showToast(
            'success',
            'Member Registered',
            `Issued Card #${created.Member_ID} to ${created.First_Name} ${created.Last_Name}.`
          );
        }
      }
    });
  }

  /* ==========================================================================
     VIEW 7: Authors, Publishers & Categories (AUTHOR, PUBLISHER, CATEGORY)
     ========================================================================== */

  function renderTaxonomyView(outlet) {
    const admin = isAdmin();
    const tab = state.taxonomySubtab;

    const addLabel =
      tab === 'authors'
        ? 'Add Author'
        : tab === 'publishers'
        ? 'Add Publisher'
        : 'Add Category';

    outlet.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Authors, Publishers &amp; Subjects</h1>
          <p class="page-description">Bibliographic authority records, academic presses, and subject classifications.</p>
        </div>
        ${
          admin
            ? `
          <div class="page-header-actions">
            <button type="button" class="btn btn-primary" id="btn-add-taxonomy">
              ${icon('plus', 15)}
              <span>${esc(addLabel)}</span>
            </button>
          </div>
        `
            : ''
        }
      </div>

      <div class="subtabs-bar" role="tablist">
        <button type="button" class="subtab-btn ${tab === 'authors' ? 'active' : ''}" data-tax-tab="authors">
          <span>Authors</span>
          <span class="subtab-count">${state.authors.length}</span>
        </button>
        <button type="button" class="subtab-btn ${tab === 'publishers' ? 'active' : ''}" data-tax-tab="publishers">
          <span>Publishers</span>
          <span class="subtab-count">${state.publishers.length}</span>
        </button>
        <button type="button" class="subtab-btn ${tab === 'categories' ? 'active' : ''}" data-tax-tab="categories">
          <span>Categories</span>
          <span class="subtab-count">${state.categories.length}</span>
        </button>
      </div>

      <section class="surface-card">
        <div class="filter-toolbar">
          <div class="filter-controls">
            <div class="search-field">
              ${icon('search', 15)}
              <input
                type="search"
                id="taxonomy-search-input"
                class="search-input"
                placeholder="Search ${esc(tab)}..."
                value="${esc(state.filters.search)}"
              />
            </div>
          </div>
          <div class="filter-meta" id="taxonomy-count-meta"></div>
        </div>

        <div class="table-scroll" id="taxonomy-table-container"></div>
      </section>
    `;

    outlet.querySelectorAll('[data-tax-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.getAttribute('data-tax-tab');
        if (nextTab === state.taxonomySubtab) return;
        state.taxonomySubtab = nextTab;
        state.filters.search = '';
        renderTaxonomyView(outlet);
      });
    });

    if (admin) {
      document.getElementById('btn-add-taxonomy').addEventListener('click', () => {
        if (state.taxonomySubtab === 'authors') openAuthorDrawer(null);
        else if (state.taxonomySubtab === 'publishers') openPublisherDrawer(null);
        else openCategoryDrawer(null);
      });
    }

    document.getElementById('taxonomy-search-input').addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      updateTaxonomyTable();
    });

    updateTaxonomyTable();
  }

  function updateTaxonomyTable() {
    const container = document.getElementById('taxonomy-table-container');
    const meta = document.getElementById('taxonomy-count-meta');
    if (!container) return;

    const admin = isAdmin();
    const q = state.filters.search.trim().toLowerCase();
    const tab = state.taxonomySubtab;

    if (tab === 'authors') {
      const filtered = state.authors.filter(
        (a) =>
          !q ||
          `${a.First_Name} ${a.Last_Name}`.toLowerCase().includes(q) ||
          String(a.Nationality || '').toLowerCase().includes(q) ||
          String(a.Birth_Year || '').includes(q)
      );
      meta.textContent = `${filtered.length} of ${state.authors.length} authors`;

      container.innerHTML = filtered.length
        ? `
          <table class="data-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Author Name</th>
                <th>Nationality</th>
                <th>Birth Year</th>
                <th>Works in Catalog</th>
                ${admin ? '<th class="actions-col">Actions</th>' : ''}
              </tr>
            </thead>
            <tbody>
              ${filtered
                .map(
                  (a) => `
                <tr>
                  <td><span class="id-tag">#${a.Author_ID}</span></td>
                  <td>
                    <div class="entity-cell">
                      <span class="avatar-monogram sm">${esc(getInitials(`${a.First_Name} ${a.Last_Name}`))}</span>
                      <span class="cell-primary">${esc(a.First_Name)} ${esc(a.Last_Name)}</span>
                    </div>
                  </td>
                  <td>${esc(a.Nationality || '—')}</td>
                  <td class="mono">${a.Birth_Year ? esc(a.Birth_Year) : '—'}</td>
                  <td class="mono">${a.Book_Count || 0}</td>
                  ${
                    admin
                      ? `
                    <td class="actions-col">
                      <div class="row-actions">
                        <button type="button" class="btn-icon" data-edit-author="${a.Author_ID}" title="Edit Author">${icon('edit', 14)}</button>
                        <button type="button" class="btn-icon danger" data-delete-author="${a.Author_ID}" title="Delete Author">${icon('trash', 14)}</button>
                      </div>
                    </td>
                  `
                      : ''
                  }
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        `
        : `<div class="empty-state"><p class="empty-state-title">No matching authors</p></div>`;

      if (admin) {
        container.querySelectorAll('[data-edit-author]').forEach((b) =>
          b.addEventListener('click', () => {
            const rec = state.authors.find(
              (x) => Number(x.Author_ID) === Number(b.getAttribute('data-edit-author'))
            );
            if (rec) openAuthorDrawer(rec);
          })
        );
        container.querySelectorAll('[data-delete-author]').forEach((b) =>
          b.addEventListener('click', () => {
            const rec = state.authors.find(
              (x) => Number(x.Author_ID) === Number(b.getAttribute('data-delete-author'))
            );
            if (!rec) return;
            openDeleteConfirm({
              entityLabel: 'Author',
              recordTag: `#${rec.Author_ID} · ${rec.First_Name} ${rec.Last_Name}`,
              message: `Remove "${rec.First_Name} ${rec.Last_Name}" from the author directory?`,
              onConfirm: async () => {
                await api.deleteAuthor(rec.Author_ID);
                await reloadAndRefreshView();
                showToast('success', 'Author Removed', `Deleted ${rec.First_Name} ${rec.Last_Name}.`);
              }
            });
          })
        );
      }
    } else if (tab === 'publishers') {
      const filtered = state.publishers.filter(
        (p) =>
          !q ||
          p.Publisher_Name.toLowerCase().includes(q) ||
          String(p.Address || '').toLowerCase().includes(q) ||
          String(p.Contact_Email || '').toLowerCase().includes(q)
      );
      meta.textContent = `${filtered.length} of ${state.publishers.length} publishers`;

      container.innerHTML = filtered.length
        ? `
          <table class="data-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Publisher</th>
                <th>Address</th>
                <th>Contact Email</th>
                ${admin ? '<th class="actions-col">Actions</th>' : ''}
              </tr>
            </thead>
            <tbody>
              ${filtered
                .map(
                  (p) => `
                <tr>
                  <td><span class="id-tag">#${p.Publisher_ID}</span></td>
                  <td class="cell-primary">${esc(p.Publisher_Name)}</td>
                  <td>${esc(p.Address || '—')}</td>
                  <td class="mono">${esc(p.Contact_Email || '—')}</td>
                  ${
                    admin
                      ? `
                    <td class="actions-col">
                      <div class="row-actions">
                        <button type="button" class="btn-icon" data-edit-pub="${p.Publisher_ID}" title="Edit Publisher">${icon('edit', 14)}</button>
                        <button type="button" class="btn-icon danger" data-delete-pub="${p.Publisher_ID}" title="Delete Publisher">${icon('trash', 14)}</button>
                      </div>
                    </td>
                  `
                      : ''
                  }
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        `
        : `<div class="empty-state"><p class="empty-state-title">No matching publishers</p></div>`;

      if (admin) {
        container.querySelectorAll('[data-edit-pub]').forEach((b) =>
          b.addEventListener('click', () => {
            const rec = state.publishers.find(
              (x) => Number(x.Publisher_ID) === Number(b.getAttribute('data-edit-pub'))
            );
            if (rec) openPublisherDrawer(rec);
          })
        );
        container.querySelectorAll('[data-delete-pub]').forEach((b) =>
          b.addEventListener('click', () => {
            const rec = state.publishers.find(
              (x) => Number(x.Publisher_ID) === Number(b.getAttribute('data-delete-pub'))
            );
            if (!rec) return;
            openDeleteConfirm({
              entityLabel: 'Publisher',
              recordTag: `#${rec.Publisher_ID} · ${rec.Publisher_Name}`,
              message: `Delete publisher "${rec.Publisher_Name}"?`,
              onConfirm: async () => {
                await api.deletePublisher(rec.Publisher_ID);
                await reloadAndRefreshView();
                showToast('success', 'Publisher Deleted', `Removed ${rec.Publisher_Name}.`);
              }
            });
          })
        );
      }
    } else {
      const filtered = state.categories.filter(
        (c) =>
          !q ||
          c.Category_Name.toLowerCase().includes(q) ||
          String(c.Description || '').toLowerCase().includes(q)
      );
      meta.textContent = `${filtered.length} of ${state.categories.length} categories`;

      container.innerHTML = filtered.length
        ? `
          <table class="data-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Category</th>
                <th>Scope &amp; Description</th>
                ${admin ? '<th class="actions-col">Actions</th>' : ''}
              </tr>
            </thead>
            <tbody>
              ${filtered
                .map(
                  (c) => `
                <tr>
                  <td><span class="id-tag">#${c.Category_ID}</span></td>
                  <td class="cell-primary">${esc(c.Category_Name)}</td>
                  <td>${esc(c.Description || '—')}</td>
                  ${
                    admin
                      ? `
                    <td class="actions-col">
                      <div class="row-actions">
                        <button type="button" class="btn-icon" data-edit-cat="${c.Category_ID}" title="Edit Category">${icon('edit', 14)}</button>
                        <button type="button" class="btn-icon danger" data-delete-cat="${c.Category_ID}" title="Delete Category">${icon('trash', 14)}</button>
                      </div>
                    </td>
                  `
                      : ''
                  }
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        `
        : `<div class="empty-state"><p class="empty-state-title">No matching categories</p></div>`;

      if (admin) {
        container.querySelectorAll('[data-edit-cat]').forEach((b) =>
          b.addEventListener('click', () => {
            const rec = state.categories.find(
              (x) => Number(x.Category_ID) === Number(b.getAttribute('data-edit-cat'))
            );
            if (rec) openCategoryDrawer(rec);
          })
        );
        container.querySelectorAll('[data-delete-cat]').forEach((b) =>
          b.addEventListener('click', () => {
            const rec = state.categories.find(
              (x) => Number(x.Category_ID) === Number(b.getAttribute('data-delete-cat'))
            );
            if (!rec) return;
            openDeleteConfirm({
              entityLabel: 'Category',
              recordTag: `#${rec.Category_ID} · ${rec.Category_Name}`,
              message: `Delete subject category "${rec.Category_Name}"?`,
              onConfirm: async () => {
                await api.deleteCategory(rec.Category_ID);
                await reloadAndRefreshView();
                showToast('success', 'Category Deleted', `Removed ${rec.Category_Name}.`);
              }
            });
          })
        );
      }
    }
  }

  function openAuthorDrawer(rec = null) {
    const isEdit = Boolean(rec);
    openFormDrawer({
      title: isEdit ? 'Edit Author' : 'Add Author',
      subtitle: isEdit ? `Author #${rec.Author_ID}` : 'Register bibliographic authority entry',
      submitLabel: isEdit ? 'Save Author' : 'Add Author',
      bodyHtml: `
        <div class="form-row-2">
          <div class="form-group">
            <label class="form-label" for="f-auth-first"><span>First Name</span></label>
            <input id="f-auth-first" name="First_Name" type="text" class="form-input" value="${isEdit ? esc(rec.First_Name) : ''}" required />
          </div>
          <div class="form-group">
            <label class="form-label" for="f-auth-last"><span>Last Name</span></label>
            <input id="f-auth-last" name="Last_Name" type="text" class="form-input" value="${isEdit ? esc(rec.Last_Name) : ''}" required />
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-group">
            <label class="form-label" for="f-auth-nat"><span>Nationality</span></label>
            <input id="f-auth-nat" name="Nationality" type="text" class="form-input" placeholder="e.g. Swiss" value="${isEdit ? esc(rec.Nationality || '') : ''}" required />
          </div>
          <div class="form-group">
            <label class="form-label" for="f-auth-birth"><span>Birth Year</span></label>
            <input id="f-auth-birth" name="Birth_Year" type="number" min="1000" max="2025" class="form-input mono" value="${isEdit && rec.Birth_Year ? esc(rec.Birth_Year) : ''}" required />
          </div>
        </div>
      `,
      onSubmit: async (fd) => {
        const payload = {
          First_Name: fd.get('First_Name'),
          Last_Name: fd.get('Last_Name'),
          Nationality: fd.get('Nationality'),
          Birth_Year: Number(fd.get('Birth_Year'))
        };
        if (isEdit) {
          await api.updateAuthor(rec.Author_ID, payload);
          await reloadAndRefreshView();
          showToast('success', 'Author Updated', `Saved ${payload.First_Name} ${payload.Last_Name}.`);
        } else {
          const created = await api.createAuthor(payload);
          await reloadAndRefreshView();
          showToast('success', 'Author Added', `Added ${created.First_Name} ${created.Last_Name}.`);
        }
      }
    });
  }

  function openPublisherDrawer(rec = null) {
    const isEdit = Boolean(rec);
    openFormDrawer({
      title: isEdit ? 'Edit Publisher' : 'Add Publisher',
      subtitle: isEdit ? `Publisher #${rec.Publisher_ID}` : 'Register academic or trade press',
      submitLabel: isEdit ? 'Save Publisher' : 'Add Publisher',
      bodyHtml: `
        <div class="form-group">
          <label class="form-label" for="f-pub-name"><span>Publisher Name</span></label>
          <input id="f-pub-name" name="Publisher_Name" type="text" class="form-input" value="${isEdit ? esc(rec.Publisher_Name) : ''}" required />
        </div>
        <div class="form-group">
          <label class="form-label" for="f-pub-addr"><span>Headquarters Address</span></label>
          <input id="f-pub-addr" name="Address" type="text" class="form-input" value="${isEdit ? esc(rec.Address || '') : ''}" required />
        </div>
        <div class="form-group">
          <label class="form-label" for="f-pub-email"><span>Contact Email</span></label>
          <input id="f-pub-email" name="Contact_Email" type="email" class="form-input mono" value="${isEdit ? esc(rec.Contact_Email || '') : ''}" required />
        </div>
      `,
      onSubmit: async (fd) => {
        const payload = {
          Publisher_Name: fd.get('Publisher_Name'),
          Address: fd.get('Address'),
          Contact_Email: fd.get('Contact_Email')
        };
        if (isEdit) {
          await api.updatePublisher(rec.Publisher_ID, payload);
          await reloadAndRefreshView();
          showToast('success', 'Publisher Updated', `Updated ${payload.Publisher_Name}.`);
        } else {
          const created = await api.createPublisher(payload);
          await reloadAndRefreshView();
          showToast('success', 'Publisher Added', `Added ${created.Publisher_Name}.`);
        }
      }
    });
  }

  function openCategoryDrawer(rec = null) {
    const isEdit = Boolean(rec);
    openFormDrawer({
      title: isEdit ? 'Edit Subject Category' : 'Add Subject Category',
      subtitle: isEdit ? `Category #${rec.Category_ID}` : 'Define collection classification scope',
      submitLabel: isEdit ? 'Save Category' : 'Add Category',
      bodyHtml: `
        <div class="form-group">
          <label class="form-label" for="f-cat-name"><span>Category Name</span></label>
          <input id="f-cat-name" name="Category_Name" type="text" class="form-input" value="${isEdit ? esc(rec.Category_Name) : ''}" required />
        </div>
        <div class="form-group">
          <label class="form-label" for="f-cat-desc"><span>Description</span></label>
          <textarea id="f-cat-desc" name="Description" class="form-textarea" required>${isEdit ? esc(rec.Description || '') : ''}</textarea>
        </div>
      `,
      onSubmit: async (fd) => {
        const payload = {
          Category_Name: fd.get('Category_Name'),
          Description: fd.get('Description')
        };
        if (isEdit) {
          await api.updateCategory(rec.Category_ID, payload);
          await reloadAndRefreshView();
          showToast('success', 'Category Updated', `Saved ${payload.Category_Name}.`);
        } else {
          const created = await api.createCategory(payload);
          await reloadAndRefreshView();
          showToast('success', 'Category Added', `Added ${created.Category_Name}.`);
        }
      }
    });
  }

  /* ==========================================================================
     VIEW 8: Employees Directory (EMPLOYEE — Admin Only)
     ========================================================================== */

  function renderEmployeesView(outlet) {
    outlet.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Staff &amp; Librarians</h1>
          <p class="page-description">Institutional employees authorized to issue loans and manage collections.</p>
        </div>
        <div class="page-header-actions">
          <button type="button" class="btn btn-primary" id="btn-add-employee">
            ${icon('plus', 15)}
            <span>Add Staff Member</span>
          </button>
        </div>
      </div>

      <section class="surface-card">
        <div class="filter-toolbar">
          <div class="filter-controls">
            <div class="search-field">
              ${icon('search', 15)}
              <input
                type="search"
                id="emp-search-input"
                class="search-input"
                placeholder="Search name, position, or email..."
                value="${esc(state.filters.search)}"
              />
            </div>
          </div>
          <div class="filter-meta" id="emp-count-meta"></div>
        </div>

        <div class="table-scroll" id="emp-table-container"></div>
      </section>
    `;

    document.getElementById('btn-add-employee').addEventListener('click', () => openEmployeeDrawer(null));
    document.getElementById('emp-search-input').addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      updateEmployeesTable();
    });

    updateEmployeesTable();
  }

  function updateEmployeesTable() {
    const container = document.getElementById('emp-table-container');
    const meta = document.getElementById('emp-count-meta');
    if (!container) return;

    const q = state.filters.search.trim().toLowerCase();
    const filtered = state.employees.filter(
      (e) =>
        !q ||
        `${e.First_Name} ${e.Last_Name}`.toLowerCase().includes(q) ||
        e.Position.toLowerCase().includes(q) ||
        e.Email.toLowerCase().includes(q) ||
        String(e.Employee_ID).includes(q)
    );

    meta.textContent = `${filtered.length} of ${state.employees.length} staff`;

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">${icon('employees', 18)}</div>
          <p class="empty-state-title">No staff records match</p>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>Staff ID</th>
            <th>Staff Name</th>
            <th>Position</th>
            <th>Hire Date</th>
            <th>Work Email</th>
            <th class="actions-col">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${filtered
            .map(
              (emp) => `
            <tr>
              <td><span class="id-tag">#${emp.Employee_ID}</span></td>
              <td>
                <div class="entity-cell">
                  <span class="avatar-monogram sm">${esc(getInitials(`${emp.First_Name} ${emp.Last_Name}`))}</span>
                  <span class="cell-primary">${esc(emp.First_Name)} ${esc(emp.Last_Name)}</span>
                </div>
              </td>
              <td>${esc(emp.Position)}</td>
              <td class="mono">${esc(emp.Hire_Date)}</td>
              <td class="mono">${esc(emp.Email)}</td>
              <td class="actions-col">
                <div class="row-actions">
                  <button type="button" class="btn-icon" data-edit-emp="${emp.Employee_ID}" title="Edit Staff">
                    ${icon('edit', 14)}
                  </button>
                  <button type="button" class="btn-icon danger" data-delete-emp="${emp.Employee_ID}" title="Delete Staff">
                    ${icon('trash', 14)}
                  </button>
                </div>
              </td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    `;

    container.querySelectorAll('[data-edit-emp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-edit-emp'));
        const rec = state.employees.find((e) => Number(e.Employee_ID) === id);
        if (rec) openEmployeeDrawer(rec);
      });
    });

    container.querySelectorAll('[data-delete-emp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-delete-emp'));
        const rec = state.employees.find((e) => Number(e.Employee_ID) === id);
        if (!rec) return;
        openDeleteConfirm({
          entityLabel: 'Staff Member',
          recordTag: `Staff #${rec.Employee_ID} · ${rec.Email}`,
          message: `Remove "${rec.First_Name} ${rec.Last_Name}" from the staff directory?`,
          onConfirm: async () => {
            await api.deleteEmployee(rec.Employee_ID);
            await reloadAndRefreshView();
            showToast('success', 'Staff Removed', `Removed ${rec.First_Name} ${rec.Last_Name}.`);
          }
        });
      });
    });
  }

  function openEmployeeDrawer(empRecord = null) {
    const isEdit = Boolean(empRecord);
    const today = api.getTodayISO();

    openFormDrawer({
      title: isEdit ? 'Edit Staff Member' : 'Add Staff Member',
      subtitle: isEdit ? `Staff #${empRecord.Employee_ID}` : 'Add librarian or archival staff account',
      submitLabel: isEdit ? 'Save Staff' : 'Add Staff',
      bodyHtml: `
        <div class="form-row-2">
          <div class="form-group">
            <label class="form-label" for="f-emp-first"><span>First Name</span></label>
            <input id="f-emp-first" name="First_Name" type="text" class="form-input" value="${isEdit ? esc(empRecord.First_Name) : ''}" required />
          </div>
          <div class="form-group">
            <label class="form-label" for="f-emp-last"><span>Last Name</span></label>
            <input id="f-emp-last" name="Last_Name" type="text" class="form-input" value="${isEdit ? esc(empRecord.First_Name ? empRecord.Last_Name : '') : ''}" required />
          </div>
        </div>

        <div class="form-group">
          <label class="form-label" for="f-emp-pos"><span>Position Title</span></label>
          <input id="f-emp-pos" name="Position" type="text" class="form-input" placeholder="e.g. Reference Librarian" value="${isEdit ? esc(empRecord.Position) : ''}" required />
        </div>

        <div class="form-group">
          <label class="form-label" for="f-emp-hire"><span>Hire Date</span></label>
          <input id="f-emp-hire" name="Hire_Date" type="date" class="form-input mono" value="${isEdit ? esc(empRecord.Hire_Date) : today}" required />
        </div>

        <div class="form-group">
          <label class="form-label" for="f-emp-email"><span>Institutional Email</span></label>
          <input id="f-emp-email" name="Email" type="email" maxlength="100" class="form-input mono" placeholder="name@ankarakutuphane.gov.tr" value="${isEdit ? esc(empRecord.Email) : ''}" required />
        </div>

        <div class="form-group">
          <label class="form-label" for="f-emp-password">
            <span>${isEdit ? 'New Password' : 'Staff Password'}</span>
            ${isEdit ? '<span class="form-label-hint">Leave blank to keep current</span>' : ''}
          </label>
          <input
            id="f-emp-password"
            name="Password"
            type="password"
            class="form-input"
            placeholder="${isEdit ? 'Unchanged unless entered' : 'Minimum 4 characters'}"
            ${isEdit ? '' : 'required'}
          />
        </div>
      `,
      onSubmit: async (fd) => {
        const payload = {
          First_Name: fd.get('First_Name'),
          Last_Name: fd.get('Last_Name'),
          Position: fd.get('Position'),
          Hire_Date: fd.get('Hire_Date'),
          Email: fd.get('Email'),
          ...(fd.get('Password') ? { Password: fd.get('Password') } : {})
        };

        if (isEdit) {
          await api.updateEmployee(empRecord.Employee_ID, payload);
          await reloadAndRefreshView();
          showToast('success', 'Staff Updated', `Saved ${payload.First_Name} ${payload.Last_Name}.`);
        } else {
          const created = await api.createEmployee(payload);
          await reloadAndRefreshView();
          showToast('success', 'Staff Added', `Added ${created.First_Name} ${created.Last_Name}.`);
        }
      }
    });
  }

  /* ==========================================================================
     VIEW 9: Analytical SQL Reports (Admin Only — 3 Complex Queries)
     ========================================================================== */

  function renderReportsView(outlet) {
    const tab = state.reportSubtab;

    outlet.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Reports &amp; Analytics</h1>
          <p class="page-description">
            Live relational reports powered by multi-table joins, group aggregations, and nested subqueries.
          </p>
        </div>
      </div>

      <div class="subtabs-bar" role="tablist">
        <button type="button" class="subtab-btn ${tab === 'circulation' ? 'active' : ''}" data-rep-tab="circulation">
          <span>Full Circulation Join</span>
          <span class="subtab-count">${state.reports.circulation.length}</span>
        </button>
        <button type="button" class="subtab-btn ${tab === 'member-summary' ? 'active' : ''}" data-rep-tab="member-summary">
          <span>Member Borrowing &amp; Fines</span>
          <span class="subtab-count">${state.reports.memberSummary.length}</span>
        </button>
        <button type="button" class="subtab-btn ${tab === 'high-fines' ? 'active' : ''}" data-rep-tab="high-fines">
          <span>Above-Average Fines</span>
          <span class="subtab-count">${state.reports.highFines.length}</span>
        </button>
      </div>

      <section class="surface-card">
        <div class="filter-toolbar">
          <div class="filter-controls">
            <div class="search-field">
              ${icon('search', 15)}
              <input
                type="search"
                id="reports-search-input"
                class="search-input"
                placeholder="Filter report rows..."
                value="${esc(state.filters.search)}"
              />
            </div>
          </div>
          <div class="filter-meta" id="reports-count-meta"></div>
        </div>

        <div class="table-scroll" id="reports-table-container"></div>
      </section>
    `;

    outlet.querySelectorAll('[data-rep-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.getAttribute('data-rep-tab');
        if (nextTab === state.reportSubtab) return;
        state.reportSubtab = nextTab;
        state.filters.search = '';
        renderReportsView(outlet);
      });
    });

    document.getElementById('reports-search-input').addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      updateReportsTable();
    });

    updateReportsTable();
  }

  function updateReportsTable() {
    const container = document.getElementById('reports-table-container');
    const meta = document.getElementById('reports-count-meta');
    if (!container) return;

    const q = state.filters.search.trim().toLowerCase();
    const tab = state.reportSubtab;

    if (tab === 'circulation') {
      const rows = state.reports.circulation.filter(
        (r) =>
          !q ||
          r.Member_Name.toLowerCase().includes(q) ||
          r.Book_Title.toLowerCase().includes(q) ||
          r.Author_Name.toLowerCase().includes(q) ||
          r.Publisher_Name.toLowerCase().includes(q) ||
          r.Processed_By.toLowerCase().includes(q) ||
          String(r.Loan_ID).includes(q)
      );
      meta.textContent = `${rows.length} of ${state.reports.circulation.length} rows`;

      container.innerHTML = rows.length
        ? `
          <table class="data-table">
            <thead>
              <tr>
                <th>Loan ID</th>
                <th>Member</th>
                <th>Book Title</th>
                <th>Author</th>
                <th>Publisher</th>
                <th>Processed By</th>
                <th>Borrow Date</th>
                <th>Due Date</th>
                <th>Return Status</th>
              </tr>
            </thead>
            <tbody>
              ${rows
                .map(
                  (r) => `
                <tr>
                  <td><span class="id-tag">#${r.Loan_ID}</span></td>
                  <td class="cell-primary">${esc(r.Member_Name)}</td>
                  <td class="cell-primary">${esc(r.Book_Title)}</td>
                  <td>${esc(r.Author_Name)}</td>
                  <td>
                    <span>${esc(r.Publisher_Name)}</span>
                    <span class="cell-sub">${esc(r.Publisher_Location)}</span>
                  </td>
                  <td>${esc(r.Processed_By)}</td>
                  <td class="mono">${esc(r.Borrow_Date)}</td>
                  <td class="mono">${esc(r.Due_Date)}</td>
                  <td>
                    ${
                      r.Return_Status === 'Not Returned Yet'
                        ? renderStatusPill('Borrowed')
                        : `<span class="mono">${esc(r.Return_Status)}</span>`
                    }
                  </td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        `
        : `<div class="empty-state"><p class="empty-state-title">No matching circulation rows</p></div>`;
    } else if (tab === 'member-summary') {
      const rows = state.reports.memberSummary.filter(
        (r) =>
          !q ||
          r.Member_Name.toLowerCase().includes(q) ||
          String(r.Email || '').toLowerCase().includes(q) ||
          String(r.Membership_Status || '').toLowerCase().includes(q)
      );
      meta.textContent = `${rows.length} of ${state.reports.memberSummary.length} members`;

      container.innerHTML = rows.length
        ? `
          <table class="data-table">
            <thead>
              <tr>
                <th>Member ID</th>
                <th>Member Name</th>
                <th>Email</th>
                <th>Status</th>
                <th>Total Books Borrowed</th>
                <th>Total Fine Amount</th>
              </tr>
            </thead>
            <tbody>
              ${rows
                .map(
                  (r) => `
                <tr>
                  <td><span class="id-tag">#${r.Member_ID}</span></td>
                  <td class="cell-primary">${esc(r.Member_Name)}</td>
                  <td class="mono">${esc(r.Email)}</td>
                  <td>${renderStatusPill(r.Membership_Status)}</td>
                  <td class="mono" style="font-weight: 600;">${r.Total_Books_Borrowed}</td>
                  <td class="mono" style="font-weight: 600;">${formatCurrency(r.Total_Fine_Amount)}</td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        `
        : `<div class="empty-state"><p class="empty-state-title">No matching member summaries</p></div>`;
    } else {
      const rows = state.reports.highFines.filter(
        (r) =>
          !q ||
          r.Member_Name.toLowerCase().includes(q) ||
          String(r.Email || '').toLowerCase().includes(q) ||
          String(r.Phone || '').includes(q)
      );
      meta.textContent = `${rows.length} of ${state.reports.highFines.length} members above average`;

      container.innerHTML = rows.length
        ? `
          <table class="data-table">
            <thead>
              <tr>
                <th>Member ID</th>
                <th>Member Name</th>
                <th>Email</th>
                <th>Phone</th>
                <th>Member Total Fine</th>
              </tr>
            </thead>
            <tbody>
              ${rows
                .map(
                  (r) => `
                <tr>
                  <td><span class="id-tag">#${r.Member_ID}</span></td>
                  <td class="cell-primary">${esc(r.Member_Name)}</td>
                  <td class="mono">${esc(r.Email)}</td>
                  <td class="mono">${esc(r.Phone)}</td>
                  <td class="mono" style="font-weight: 600; color: var(--crimson-text);">${formatCurrency(r.Member_Total_Fine)}</td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        `
        : `<div class="empty-state"><p class="empty-state-title">No members exceed the average fine</p></div>`;
    }
  }

  /* ==========================================================================
     MEMBER PERSONAL VIEW: My Loans & Fines (Read-Only, Scoped to Member_ID)
     ========================================================================== */

  function renderMemberPersonalView(outlet) {
    const user = state.session.user;
    const activeLoans = state.loans.filter((l) => !l.Return_Date);
    const overdueLoans = activeLoans.filter((l) => l.Loan_Status === 'Overdue');
    const pastLoans = state.loans.filter((l) => Boolean(l.Return_Date));
    const unpaidFines = state.fines.filter((f) => f.Payment_Status === 'Unpaid');
    const unpaidSum = unpaidFines.reduce((s, f) => s + Number(f.Fine_Amount || 0), 0);

    outlet.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">My Loans &amp; Fines</h1>
          <p class="page-description">
            Active borrowed volumes, return history, and account fee statements for ${esc(user.displayName)} (Card #${esc(user.memberId)}).
          </p>
        </div>
      </div>

      <section class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-card-top">
            <span class="kpi-label">Active Loans</span>
            <span class="kpi-icon-box">${icon('circulation', 15)}</span>
          </div>
          <div class="kpi-value">${activeLoans.length}</div>
          <div class="kpi-meta">Volumes checked out to your card</div>
        </div>

        <div class="kpi-card">
          <div class="kpi-card-top">
            <span class="kpi-label">Overdue Volumes</span>
            <span class="kpi-icon-box">${icon('alertTriangle', 15)}</span>
          </div>
          <div class="kpi-value">${overdueLoans.length}</div>
          <div class="kpi-meta">
            ${overdueLoans.length > 0 ? renderStatusPill('Overdue') : renderStatusPill('Active')}
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-card-top">
            <span class="kpi-label">Past Returns</span>
            <span class="kpi-icon-box">${icon('book', 15)}</span>
          </div>
          <div class="kpi-value">${pastLoans.length}</div>
          <div class="kpi-meta">Completed reading room loans</div>
        </div>

        <div class="kpi-card">
          <div class="kpi-card-top">
            <span class="kpi-label">Unpaid Balance</span>
            <span class="kpi-icon-box">${icon('fines', 15)}</span>
          </div>
          <div class="kpi-value">${formatCurrency(unpaidSum)}</div>
          <div class="kpi-meta">${unpaidFines.length} open statement item(s)</div>
        </div>
      </section>

      <section class="surface-card">
        <div class="card-section-header">
          <div>
            <h2 class="card-section-title">Borrowed Volumes &amp; History</h2>
            <span class="card-section-sub">Current due dates and completed returns</span>
          </div>
        </div>
        <div class="table-scroll">
          ${
            state.loans.length === 0
              ? `<div class="empty-state"><p class="empty-state-title">No loans on your library card</p></div>`
              : `
            <table class="data-table">
              <thead>
                <tr>
                  <th>Loan ID</th>
                  <th>Volume &amp; Copy Barcode</th>
                  <th>Borrowed</th>
                  <th>Due Date</th>
                  <th>Returned</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                ${state.loans
                  .map(
                    (loan) => `
                  <tr>
                    <td><span class="id-tag">#${loan.Loan_ID}</span></td>
                    <td>
                      <span class="cell-primary">${esc(loan.Book_Title)}</span>
                      <span class="cell-sub mono">${esc(loan.Barcode)}</span>
                    </td>
                    <td class="mono">${esc(loan.Borrow_Date)}</td>
                    <td class="mono">${esc(loan.Due_Date)}</td>
                    <td class="mono">${loan.Return_Date ? esc(loan.Return_Date) : '—'}</td>
                    <td>${renderStatusPill(loan.Loan_Status)}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          `
          }
        </div>
      </section>

      <section class="surface-card">
        <div class="card-section-header">
          <div>
            <h2 class="card-section-title">Fines &amp; Payment History</h2>
            <span class="card-section-sub">Unpaid balances may be settled at the Main Circulation Desk</span>
          </div>
        </div>
        <div class="table-scroll">
          ${
            state.fines.length === 0
              ? `<div class="empty-state"><p class="empty-state-title">No fines recorded on your account</p></div>`
              : `
            <table class="data-table">
              <thead>
                <tr>
                  <th>Fine ID</th>
                  <th>Associated Loan</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Payment Date</th>
                </tr>
              </thead>
              <tbody>
                ${state.fines
                  .map(
                    (fine) => `
                  <tr>
                    <td><span class="id-tag">#${fine.Fine_ID}</span></td>
                    <td>
                      <span class="code-chip">Loan #${fine.Loan_ID}</span>
                      <span class="cell-sub">${esc(fine.Book_Title)}</span>
                    </td>
                    <td class="mono" style="font-weight: 600;">${formatCurrency(fine.Fine_Amount)}</td>
                    <td>${renderStatusPill(fine.Payment_Status)}</td>
                    <td class="mono">${fine.Payment_Date ? esc(fine.Payment_Date) : '—'}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          `
          }
        </div>
      </section>
    `;
  }

  /* ==========================================================================
     Bootstrap
     ========================================================================== */

  document.addEventListener('DOMContentLoaded', async () => {
    const existingSession = api.getSession();
    if (existingSession && existingSession.user) {
      try {
        await enterAuthenticatedWorkspace(existingSession);
        return;
      } catch (_) {
        await api.logout();
      }
    }
    renderAuthView();
  });
})();
