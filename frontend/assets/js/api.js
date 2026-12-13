/**
 * Shared frontend Supabase helper, UI utilities, navigation renderer, and auth guard.
 */
import { supabase } from './supabase-client.js';
import placeholderImg from '../images/placeholder.svg';

export { supabase };

export const APP_BASE = (() => {
  const path = window.location.pathname;
  const idx = path.indexOf('/frontend/');
  if (idx !== -1) return path.slice(0, idx);
  const adminIdx = path.indexOf('/admin/');
  if (adminIdx !== -1) return path.slice(0, adminIdx);
  return '';
})();

export const PLACEHOLDER_IMG = placeholderImg;

const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
export const MAX_PRODUCT_IMAGE_BYTES = 100 * 1024;
const ALLOWED_MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const COLLEGE_ID_MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
};

/**
 * Validates a product image file against the 100 KB limit and allowed image formats.
 * Returns an error message string if invalid, or null if valid.
 */
export function validateProductImageFile(file) {
  if (!file) return 'No file selected.';
  if (!ALLOWED_MIME_TO_EXT[file.type]) {
    return 'Only JPG, JPEG, PNG, and WEBP images are allowed.';
  }
  if (file.size > MAX_PRODUCT_IMAGE_BYTES) {
    return 'Image size must not exceed 100 KB. Please select a smaller image.';
  }
  return null;
}

/**
 * Validates a College ID file against the 2 MB (2,097,152 bytes) limit and JPG/JPEG/PNG/PDF formats.
 * Returns an error message string if invalid, or null if valid.
 */
export function validateCollegeIdFile(file) {
  if (!file) return 'No file selected.';
  if (!COLLEGE_ID_MIME_TO_EXT[file.type]) {
    return 'Only JPG, JPEG, PNG, and PDF files are allowed.';
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return 'File size must not exceed 2 MB.';
  }
  return null;
}

/**
 * Resolves a Supabase Storage path (e.g. "item-images/uid/file.jpg"), full URL,
 * or falls back to placeholder.
 */
export function assetUrl(relPath) {
  if (!relPath) return PLACEHOLDER_IMG;
  if (
    relPath.startsWith('http://') ||
    relPath.startsWith('https://') ||
    relPath.startsWith('data:') ||
    relPath.startsWith('blob:')
  ) {
    return relPath;
  }

  const clean = relPath.replace(/^\/+/, '');
  const slashIdx = clean.indexOf('/');
  if (slashIdx > 0) {
    const bucket = clean.slice(0, slashIdx);
    const objectPath = clean.slice(slashIdx + 1);
    if (bucket === 'item-images' || bucket === 'request-images') {
      const { data } = supabase.storage.from(bucket).getPublicUrl(objectPath);
      return data?.publicUrl || PLACEHOLDER_IMG;
    }
  }

  return PLACEHOLDER_IMG;
}

/**
 * Generates a short-lived signed URL for private storage buckets (id-cards, condition-photos).
 */
export async function getSignedStorageUrl(storedPath, expiresIn = 180) {
  if (!storedPath) return null;
  if (storedPath.startsWith('http://') || storedPath.startsWith('https://')) {
    return storedPath;
  }
  const clean = storedPath.replace(/^\/+/, '');
  const slashIdx = clean.indexOf('/');
  if (slashIdx <= 0) return null;

  const bucket = clean.slice(0, slashIdx);
  const objectPath = clean.slice(slashIdx + 1);
  const { data, error } = await supabase.storage
    .from(bucket)
    .createSignedUrl(objectPath, expiresIn);
  if (error) {
    throw new Error(error.message || 'Could not load private file.');
  }
  return data?.signedUrl || null;
}

/**
 * Validates and uploads an image file to a Supabase Storage bucket.
 * Returns "<bucket>/<objectPath>".
 */
export async function uploadImageToBucket(bucket, folder, file) {
  if (!file) {
    throw new Error('No file selected.');
  }
  if (bucket === 'item-images') {
    if (file.size > MAX_PRODUCT_IMAGE_BYTES) {
      throw new Error('Image size must not exceed 100 KB. Please select a smaller image.');
    }
  } else if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('File size must not exceed 2 MB.');
  }
  const ext = bucket === 'id-cards'
    ? (COLLEGE_ID_MIME_TO_EXT[file.type] || ALLOWED_MIME_TO_EXT[file.type])
    : ALLOWED_MIME_TO_EXT[file.type];
  if (!ext) {
    throw new Error(
      bucket === 'id-cards'
        ? 'Only JPG, JPEG, PNG, and PDF files are allowed.'
        : 'Only JPG, JPEG, PNG, and WEBP images are allowed.'
    );
  }

  const uniqueName = `${crypto.randomUUID()}.${ext}`;
  const objectPath = `${folder}/${uniqueName}`;

  const { error } = await supabase.storage.from(bucket).upload(objectPath, file, {
    contentType: file.type,
    upsert: false,
  });

  if (error) {
    throw new Error(error.message || 'Image upload failed.');
  }

  return `${bucket}/${objectPath}`;
}

/**
 * Escapes HTML entities to prevent XSS when building templates.
 */
export function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}

/**
 * Formats currency in INR.
 */
export function formatCurrency(amount) {
  const num = Number(amount || 0);
  return `₹${num.toFixed(2).replace(/\.00$/, '')}`;
}

/**
 * Formats ISO/Postgres datetime into a readable campus string.
 */
export function formatDateTime(dtStr) {
  if (!dtStr) return '—';
  const normalized = typeof dtStr === 'string' && dtStr.includes(' ') && !dtStr.includes('T')
    ? dtStr.replace(' ', 'T')
    : dtStr;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return dtStr;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Returns the badge CSS class for a given status string.
 */
export function statusBadgeClass(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'available') {
    return 'badge-available';
  }
  if (s === 'unavailable') {
    return 'badge-unavailable';
  }
  if (['verified', 'confirmed', 'completed', 'fulfilled', 'paid', 'successful', 'refund completed', 'approved', 'resolved'].includes(s)) {
    return 'badge-success';
  }
  if (s === 'rented') {
    return 'badge-orange';
  }
  if (['pending', 'pending booking', 'payment initiated', 'verification pending', 'refund pending', 'refund initiated', 'refund verification pending', 'offers received', 'extension requested', 'requested', 'paused', 'partially refunded'].includes(s)) {
    return 'badge-warning';
  }
  if (['open', 'active', 'refunded', 'return requested'].includes(s)) {
    return 'badge-info';
  }
  if (['rejected', 'reupload_required', 'cancelled', 'expired', 'removed', 'failed', 'closed', 'refund disputed'].includes(s)) {
    return 'badge-error';
  }
  return 'badge-neutral';
}

export function formatAvailabilityLabel(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'available') return 'AVAILABLE';
  if (s === 'unavailable') return 'UNAVAILABLE';
  return status || 'AVAILABLE';
}

/**
 * Shows a toast notification at the top right of the screen.
 */
export function showToast(message, type = 'success') {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3500);
}

/**
 * Sets a submit button into loading state with a spinner and restores it on finish.
 */
export function setButtonLoading(btn, isLoading, loadingText = 'Please wait...') {
  if (!btn) return;
  if (isLoading) {
    btn.dataset.origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="btn-spinner"></span><span>${escapeHtml(loadingText)}</span>`;
  } else {
    btn.disabled = false;
    if (btn.dataset.origHtml) {
      btn.innerHTML = btn.dataset.origHtml;
    }
  }
}

/**
 * Clears and displays inline field errors.
 */
export function showFieldErrors(formEl, errors = {}) {
  formEl.querySelectorAll('.field-error').forEach((el) => { el.textContent = ''; });
  formEl.querySelectorAll('.is-error').forEach((el) => { el.classList.remove('is-error'); });

  Object.entries(errors).forEach(([field, msg]) => {
    const input = formEl.querySelector(`[name="${field}"]`);
    const errBox = formEl.querySelector(`[data-error-for="${field}"]`);
    if (input) input.classList.add('is-error');
    if (errBox) errBox.textContent = msg;
  });
}

/**
 * Fetches the authenticated session and user profile from Supabase.
 * Enforces block status and optional admin role check.
 */
export async function getSessionProfile({
  redirectTo = `${APP_BASE}/frontend/pages/login.html`,
  requireAdmin = false,
} = {}) {
  const { data: { session }, error: sessErr } = await supabase.auth.getSession();
  if (sessErr || !session) {
    window.location.href = redirectTo;
    return null;
  }

  const { data, error } = await supabase.rpc('get_my_session_data');
  if (error || !data || !data.user) {
    await supabase.auth.signOut();
    window.location.href = redirectTo;
    return null;
  }

  if (data.user.is_blocked) {
    await supabase.auth.signOut();
    showToast('Your account has been blocked by the administrator.', 'error');
    window.location.href = redirectTo;
    return null;
  }

  if (requireAdmin && data.user.role !== 'admin') {
    window.location.href = `${APP_BASE}/frontend/pages/dashboard.html`;
    return null;
  }

  return data;
}

/**
 * Refreshes the unread notifications badge in the student header.
 */
export async function refreshNotifBadge(userId) {
  const badge = document.getElementById('header-notif-badge');
  if (!badge || !userId) return;
  const { count } = await supabase
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('is_read', false);

  const unread = count || 0;
  if (unread > 0) {
    badge.textContent = unread > 99 ? '99+' : String(unread);
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

/**
 * Renders the shared student navbar (desktop topbar + mobile bottom nav) and verification banner.
 */
export async function initStudentShell(activeKey, { requireAuth = true } = {}) {
  const headerMount = document.getElementById('app-header');
  const bottomNavMount = document.getElementById('app-bottom-nav');

  const navItems = [
    { key: 'dashboard', label: 'Home', href: 'dashboard.html' },
    { key: 'explore', label: 'Explore Items', href: 'explore.html' },
    { key: 'categories', label: 'Categories', href: 'categories.html' },
    { key: 'required', label: 'Required Items', href: 'required-items.html' },
    { key: 'bookings', label: 'My Bookings', href: 'my-bookings.html' },
    { key: 'messages', label: 'Messages', href: 'messages.html' },
  ];

  const renderNavLink = (item) => `
    <a href="${item.href}" class="nav-link ${item.key === activeKey ? 'active' : ''}">
      <span>${item.label}</span>
    </a>
  `;

  if (headerMount) {
    headerMount.className = 'site-header';
    headerMount.innerHTML = `
      <div class="header-inner">
        <a href="dashboard.html" class="brand-logo">
          <span><span class="brand-campus">Campus</span><span class="brand-share">Share</span></span>
        </a>
        <nav class="desktop-nav" aria-label="Main navigation">
          ${navItems.map(renderNavLink).join('')}
        </nav>
        <div class="header-actions">
          <div id="nav-search-wrap" class="nav-search-wrap">
            <button type="button" id="nav-search-btn" class="icon-btn" aria-haspopup="dialog" aria-expanded="false" aria-controls="nav-search-popover" aria-label="Search items" title="Search items">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <circle cx="11" cy="11" r="8"/>
                <line x1="21" y1="21" x2="16.65" y2="16.65"/>
              </svg>
            </button>
            <div id="nav-search-popover" class="nav-search-popover hidden" role="search" aria-label="Search items">
              <form id="nav-search-form" class="nav-search-form">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <circle cx="11" cy="11" r="8"/>
                  <line x1="21" y1="21" x2="16.65" y2="16.65"/>
                </svg>
                <input type="search" id="nav-search-input" placeholder="Search Arduino, calculators, books and tools..." autocomplete="off" aria-label="Search items">
                <button type="button" id="nav-search-close" class="nav-search-close" aria-label="Close search">&times;</button>
              </form>
              <div id="nav-search-results" class="nav-search-results hidden"></div>
            </div>
          </div>
          <a href="notifications.html" class="icon-btn ${activeKey === 'notifications' ? 'active' : ''}" aria-label="Notifications" title="Notifications">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
              <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
            </svg>
            <span id="header-notif-badge" class="notif-count-badge hidden">0</span>
          </a>
          <div class="profile-menu">
            <button type="button" id="profile-menu-btn" class="avatar-btn ${activeKey === 'profile' ? 'active' : ''}" aria-haspopup="menu" aria-expanded="false" aria-label="Account menu" title="Account">
              <span id="nav-avatar-initials" class="avatar-initials" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="12" cy="8" r="4"/>
                  <path d="M4 20c0-4 3.6-6 8-6s8 2 8 6"/>
                </svg>
              </span>
            </button>
            <div id="profile-dropdown" class="profile-dropdown hidden" role="menu" aria-labelledby="profile-menu-btn">
              <a href="profile.html" class="dropdown-item ${activeKey === 'profile' ? 'active' : ''}" role="menuitem">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.6-6 8-6s8 2 8 6"/></svg>
                <span>My Profile</span>
              </a>
              <a href="my-listings.html" class="dropdown-item" role="menuitem">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>
                <span>My Listings</span>
              </a>
              <a href="list-item.html" class="dropdown-item ${activeKey === 'list-item' ? 'active' : ''}" role="menuitem">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>
                <span>List Your Item</span>
              </a>
              <a href="my-bookings.html" class="dropdown-item" role="menuitem">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                <span>My Bookings</span>
              </a>
              <a href="profile.html#edit-profile-form" class="dropdown-item" role="menuitem">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>
                <span>Account Settings</span>
              </a>
              ${renderThemeToggleButton('dropdown-item dropdown-theme-btn')}
              <div class="dropdown-divider" role="separator"></div>
              <button type="button" id="logout-btn" class="dropdown-item dropdown-item-danger" role="menuitem">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
                <span>Logout</span>
              </button>
            </div>
          </div>
          <button type="button" id="mobile-menu-btn" class="icon-btn mobile-only" aria-expanded="false" aria-controls="mobile-nav-drawer" aria-label="Toggle navigation menu">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <line x1="3" y1="6" x2="21" y2="6"/>
              <line x1="3" y1="12" x2="21" y2="12"/>
              <line x1="3" y1="18" x2="21" y2="18"/>
            </svg>
          </button>
        </div>
      </div>
      <div id="mobile-nav-drawer" class="mobile-nav-drawer hidden" aria-label="Mobile navigation menu">
        <nav class="mobile-drawer-links">
          ${navItems.map(renderNavLink).join('')}
          <div class="dropdown-divider"></div>
          <a href="list-item.html" class="nav-link ${activeKey === 'list-item' ? 'active' : ''}">List Your Item</a>
        </nav>
      </div>
    `;
  }

  if (bottomNavMount) {
    bottomNavMount.className = 'mobile-bottom-nav';
    bottomNavMount.innerHTML = `
      <a href="dashboard.html" class="bottom-nav-item ${activeKey === 'dashboard' ? 'active' : ''}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
        <span>Home</span>
      </a>
      <a href="explore.html" class="bottom-nav-item ${activeKey === 'explore' ? 'active' : ''}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <span>Explore</span>
      </a>
      <a href="required-items.html" class="bottom-nav-item ${activeKey === 'required' ? 'active' : ''}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
        <span>Required</span>
      </a>
      <a href="my-bookings.html" class="bottom-nav-item ${activeKey === 'bookings' ? 'active' : ''}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/></svg>
        <span>Bookings</span>
      </a>
      <a href="profile.html" class="bottom-nav-item ${activeKey === 'profile' ? 'active' : ''}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
        <span>Profile</span>
      </a>
    `;
  }

  const handleLogout = async () => {
    try {
      await supabase.auth.signOut();
      window.location.href = 'login.html';
    } catch (e) {
      showToast(e.message, 'error');
    }
  };

  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) logoutBtn.addEventListener('click', handleLogout);

  // Interactive navbar search (expands inside navbar)
  const searchWrap = document.getElementById('nav-search-wrap');
  const searchBtn = document.getElementById('nav-search-btn');
  const searchPopover = document.getElementById('nav-search-popover');
  const searchForm = document.getElementById('nav-search-form');
  const searchInput = document.getElementById('nav-search-input');
  const searchClose = document.getElementById('nav-search-close');
  const searchResults = document.getElementById('nav-search-results');

  const closeSearchPopover = () => {
    if (!searchPopover || !searchBtn) return;
    if (searchWrap) searchWrap.classList.remove('is-open');
    searchPopover.classList.add('hidden');
    searchBtn.setAttribute('aria-expanded', 'false');
  };

  if (searchBtn && searchPopover && searchInput && searchForm && searchResults) {
    let searchTimer = null;
    searchBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = searchPopover.classList.contains('hidden');
      if (searchWrap) searchWrap.classList.toggle('is-open', willOpen);
      searchPopover.classList.toggle('hidden', !willOpen);
      searchBtn.setAttribute('aria-expanded', String(willOpen));
      if (willOpen) {
        setTimeout(() => searchInput.focus(), 20);
      }
    });

    if (searchClose) {
      searchClose.addEventListener('click', () => {
        closeSearchPopover();
        searchBtn.focus();
      });
    }

    searchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = searchInput.value.trim();
      window.location.href = q ? `explore.html?q=${encodeURIComponent(q)}` : 'explore.html';
    });

    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      const q = searchInput.value.trim();
      if (q.length < 2) {
        searchResults.innerHTML = '';
        searchResults.classList.add('hidden');
        return;
      }
      searchTimer = setTimeout(async () => {
        try {
          const safeQ = q.replace(/[,%()]/g, ' ').trim();
          if (!safeQ) return;
          searchResults.classList.remove('hidden');
          if (!searchResults.innerHTML.trim()) {
            searchResults.innerHTML = '<div class="nav-search-empty">Searching...</div>';
          }
          const { data, error } = await supabase
            .from('items')
            .select('id, name, status, price_per_day, categories(name), users!items_owner_id_fkey(is_blocked, verification_status)')
            .in('status', ['Available', 'Unavailable', 'Rented'])
            .or(`name.ilike.%${safeQ}%,description.ilike.%${safeQ}%`)
            .limit(6);
          if (error) throw error;
          const valid = (data || []).filter(
            (r) => r.users && !r.users.is_blocked && r.users.verification_status === 'Verified'
          );
          searchResults.classList.remove('hidden');
          if (valid.length === 0) {
            searchResults.innerHTML = '<div class="nav-search-empty">No matching items found.</div>';
            return;
          }
          searchResults.innerHTML = valid.map((item) => `
            <a href="item-details.html?id=${encodeURIComponent(item.id)}" class="nav-search-item">
              <div>
                <div class="nav-search-title">${escapeHtml(item.name)}</div>
                <div class="text-small text-muted">${escapeHtml(item.categories?.name || 'Item')}</div>
              </div>
              <span class="text-price">${formatCurrency(item.price_per_day)}/d</span>
            </a>
          `).join('') + `<a href="explore.html?q=${encodeURIComponent(q)}" class="nav-search-all">View all results for "${escapeHtml(q)}" →</a>`;
        } catch {
          searchResults.classList.add('hidden');
        }
      }, 220);
    });
  }

  // Profile dropdown toggle & keyboard accessibility
  const profileMenuBtn = document.getElementById('profile-menu-btn');
  const profileDropdown = document.getElementById('profile-dropdown');
  if (profileMenuBtn && profileDropdown) {
    const closeProfileMenu = () => {
      profileDropdown.classList.add('hidden');
      profileMenuBtn.setAttribute('aria-expanded', 'false');
    };
    profileMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeSearchPopover();
      const willOpen = profileDropdown.classList.contains('hidden');
      profileDropdown.classList.toggle('hidden', !willOpen);
      profileMenuBtn.setAttribute('aria-expanded', String(willOpen));
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.profile-menu')) closeProfileMenu();
      if (!e.target.closest('.nav-search-wrap')) closeSearchPopover();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!profileDropdown.classList.contains('hidden')) {
          closeProfileMenu();
          profileMenuBtn.focus();
        }
        if (searchPopover && !searchPopover.classList.contains('hidden')) {
          closeSearchPopover();
          searchBtn.focus();
        }
      }
    });
  }

  // Mobile hamburger drawer
  const mobileMenuBtn = document.getElementById('mobile-menu-btn');
  const mobileDrawer = document.getElementById('mobile-nav-drawer');
  if (mobileMenuBtn && mobileDrawer) {
    const closeMobileDrawer = () => {
      mobileDrawer.classList.add('hidden');
      mobileMenuBtn.setAttribute('aria-expanded', 'false');
    };
    mobileMenuBtn.addEventListener('click', () => {
      const willOpen = mobileDrawer.classList.contains('hidden');
      mobileDrawer.classList.toggle('hidden', !willOpen);
      mobileMenuBtn.setAttribute('aria-expanded', String(willOpen));
    });
    mobileDrawer.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', closeMobileDrawer);
    });
  }

  if (headerMount) {
    window.addEventListener('scroll', () => {
      headerMount.classList.toggle('is-scrolled', window.scrollY > 8);
    }, { passive: true });
  }

  if (!requireAuth) {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return null;
  }

  const sessionData = await getSessionProfile({
    redirectTo: requireAuth ? `${APP_BASE}/frontend/pages/login.html` : null,
  });
  if (!sessionData) return null;

  const user = sessionData.user;
  const initialsEl = document.getElementById('nav-avatar-initials');
  if (initialsEl && user.full_name) {
    const parts = String(user.full_name).trim().split(/\s+/);
    const initials = parts.length >= 2
      ? `${parts[0][0]}${parts[parts.length - 1][0]}`
      : parts[0].slice(0, 2);
    initialsEl.textContent = initials.toUpperCase();
  }

  const unread = sessionData.unread_notifications || 0;
  const badge = document.getElementById('header-notif-badge');
  if (badge && unread > 0) {
    badge.textContent = unread > 99 ? '99+' : String(unread);
    badge.classList.remove('hidden');
  }

  // Subscribe to realtime notifications for live badge & toast alerts
  supabase
    .channel(`notif-badge-${user.id}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'notifications',
        filter: `user_id=eq.${user.id}`,
      },
      (payload) => {
        refreshNotifBadge(user.id);
        if (payload.eventType === 'INSERT' && payload.new?.title) {
          showToast(payload.new.title, 'success');
        }
      }
    )
    .subscribe();

  // Re-sync badge from Supabase when returning via browser back/forward cache
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) refreshNotifBadge(user.id);
  });

  const bannerMount = document.getElementById('verification-banner');
  if (bannerMount && user.role === 'student' && user.verification_status !== 'Verified') {
    if (user.verification_status === 'Pending') {
      bannerMount.innerHTML = `
        <div class="alert alert-warning">
          <div><strong>Account Pending Verification:</strong> Your college ID is under admin review. You can browse items, but listing, booking, and responding to requests unlock once verified.</div>
        </div>
      `;
    } else if (user.verification_status === 'Rejected') {
      bannerMount.innerHTML = `
        <div class="alert alert-error">
          <div><strong>Verification Rejected:</strong> ${escapeHtml(user.admin_notes || 'Please contact campus admin or re-register with a valid college ID.')}</div>
        </div>
      `;
    }
  }

  return user;
}

/**
 * Opens a clean modal preview for any image URL.
 */
export function openImagePreviewModal(src, title = 'Image Preview') {
  const existing = document.getElementById('global-img-preview-modal');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'global-img-preview-modal';
  modal.className = 'modal-backdrop';
  modal.innerHTML = `
    <div class="modal-card" style="max-width:640px;">
      <div class="flex-between mb-3">
        <h3 style="margin:0;">${escapeHtml(title)}</h3>
        <button type="button" id="close-global-img-preview" class="btn btn-secondary btn-sm">Close</button>
      </div>
      <div style="text-align:center;">
        <img src="${escapeHtml(src)}" alt="${escapeHtml(title)}" onerror="this.src='${PLACEHOLDER_IMG}'" style="max-width:100%;max-height:70vh;width:auto;height:auto;border-radius:12px;object-fit:contain;border:1px solid var(--border);">
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const close = () => modal.remove();
  modal.querySelector('#close-global-img-preview').addEventListener('click', close);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });
}

document.addEventListener('click', (e) => {
  const trigger = e.target.closest('.req-card-media-btn');
  if (!trigger) return;
  e.preventDefault();
  e.stopPropagation();
  const src = trigger.dataset.src || PLACEHOLDER_IMG;
  const title = trigger.dataset.title || 'Request Image';
  openImagePreviewModal(src, title);
});

/**
 * Renders a consistent, clickable 4:3 request card image (with placeholder fallback).
 */
export function renderRequestCardMedia(req) {
  const imgSrc = assetUrl(req.reference_photo);
  const title = req.item_name || 'Required Item';
  return `
    <button type="button" class="item-card-media req-card-media-btn" data-src="${escapeHtml(imgSrc)}" data-title="${escapeHtml(title)}" style="width:100%;padding:0;border:none;border-radius:12px;cursor:pointer;display:block;text-align:left;" title="Click to preview image">
      <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(title)}" loading="lazy" onerror="this.src='${PLACEHOLDER_IMG}'">
      <span class="badge ${statusBadgeClass(req.status)} item-card-badge">${escapeHtml(req.status)}</span>
    </button>
  `;
}

/**
 * Renders a reusable item product card HTML string.
 */
export function renderItemCard(item, { showAvailabilityBadge = true } = {}) {
  const img = assetUrl(item.primary_image);
  const rating = Number(item.rating_avg || 0) > 0 ? Number(item.rating_avg).toFixed(1) : 'New';
  const isUnavailable = ['Unavailable', 'Rented'].includes(item.status);
  const badgeStatus = isUnavailable ? 'Unavailable' : 'Available';
  const badgeClass = statusBadgeClass(badgeStatus);
  const badgeLabel = formatAvailabilityLabel(badgeStatus);
  return `
    <a href="item-details.html?id=${encodeURIComponent(item.id)}" class="item-card" data-item-id="${escapeHtml(item.id)}">
      <div class="item-card-media">
        <img src="${escapeHtml(img)}" alt="${escapeHtml(item.name)}" loading="lazy" onerror="this.src='${PLACEHOLDER_IMG}'">
        ${showAvailabilityBadge ? `<span class="badge ${badgeClass} item-card-badge">${escapeHtml(badgeLabel)}</span>` : ''}
      </div>
      <div class="item-card-body">
        <div class="item-card-title">${escapeHtml(item.name)}</div>
        <div class="item-card-meta">${escapeHtml(item.category_name || 'Item')} · ★ ${rating}</div>
        <div class="item-card-price">${formatCurrency(item.price_per_day)} / day</div>
        <div class="item-card-deposit">Deposit ${formatCurrency(item.deposit_amount)}</div>
        ${showAvailabilityBadge && isUnavailable ? '<div class="text-small" style="color:var(--error);font-weight:500;">Currently unavailable</div>' : ''}
      </div>
    </a>
  `;
}

/**
 * Renders skeleton placeholder cards while loading.
 */
export function renderSkeletonGrid(count = 4) {
  return Array.from({ length: count }).map(() => `
    <div class="card">
      <div class="skeleton" style="height:140px;margin-bottom:12px;"></div>
      <div class="skeleton" style="height:18px;width:80%;margin-bottom:8px;"></div>
      <div class="skeleton" style="height:14px;width:55%;"></div>
    </div>
  `).join('');
}

// Expose globals for inline attributes if needed
window.PLACEHOLDER_IMG = PLACEHOLDER_IMG;
window.assetUrl = assetUrl;

const THEME_STORAGE_KEY = 'campusshare_theme';

/**
 * Returns the active theme ('light' or 'dark') from localStorage.
 */
export function getTheme() {
  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  return saved === 'light' ? 'light' : 'dark';
}

/**
 * Applies the selected theme to the document root and updates toggle buttons.
 */
export function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  document.documentElement.style.colorScheme = next;
  localStorage.setItem(THEME_STORAGE_KEY, next);
  document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
    btn.innerHTML = themeToggleInnerHtml(next);
    btn.setAttribute('aria-label', next === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
    btn.setAttribute('title', next === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
  });
}

function themeToggleInnerHtml(theme) {
  if (theme === 'dark') {
    return `
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <circle cx="12" cy="12" r="5"/>
        <line x1="12" y1="1" x2="12" y2="3"/>
        <line x1="12" y1="21" x2="12" y2="23"/>
        <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/>
        <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>
        <line x1="1" y1="12" x2="3" y2="12"/>
        <line x1="21" y1="12" x2="23" y2="12"/>
        <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/>
        <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
      </svg>
      <span>Light</span>
    `;
  }
  return `
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
    </svg>
    <span>Dark</span>
  `;
}

/**
 * Returns HTML for a theme toggle button.
 */
export function renderThemeToggleButton(extraClass = '') {
  const theme = getTheme();
  const label = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  return `<button type="button" data-theme-toggle class="theme-toggle-btn ${extraClass}" aria-label="${label}" title="${label}">${themeToggleInnerHtml(theme)}</button>`;
}

/**
 * Toggles between light and dark theme.
 */
export function toggleTheme() {
  applyTheme(getTheme() === 'dark' ? 'light' : 'dark');
}

// Apply saved theme immediately on module load
applyTheme(getTheme());

// Event delegation for any [data-theme-toggle] button (header, sidebar, or standalone auth pages)
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-theme-toggle]')) {
    toggleTheme();
  }
});

// Auto-mount a floating toggle on standalone pages (login, register, admin login) without a shell header/sidebar
document.addEventListener('DOMContentLoaded', () => {
  const hasShell = document.getElementById('app-header') || document.getElementById('admin-sidebar');
  if (!hasShell && !document.querySelector('[data-theme-toggle]')) {
    document.body.insertAdjacentHTML('beforeend', renderThemeToggleButton('theme-float-btn'));
  }
});
