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
const ALLOWED_MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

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
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('Image size must be 2 MB or less.');
  }
  const ext = ALLOWED_MIME_TO_EXT[file.type];
  if (!ext) {
    throw new Error('Only JPG, PNG, and WEBP images are allowed.');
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
  if (['available', 'verified', 'confirmed', 'completed', 'fulfilled', 'paid', 'approved', 'resolved'].includes(s)) {
    return 'badge-success';
  }
  if (['pending', 'offers received', 'extension requested', 'requested', 'paused', 'partially refunded'].includes(s)) {
    return 'badge-warning';
  }
  if (['open', 'active', 'refunded'].includes(s)) {
    return 'badge-info';
  }
  if (['rejected', 'cancelled', 'expired', 'unavailable', 'removed', 'failed', 'closed'].includes(s)) {
    return 'badge-error';
  }
  return 'badge-neutral';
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
    { key: 'list-item', label: 'List Your Item', href: 'list-item.html' },
    { key: 'bookings', label: 'My Bookings', href: 'my-bookings.html' },
    { key: 'messages', label: 'Messages', href: 'messages.html' },
    { key: 'notifications', label: 'Notifications', href: 'notifications.html' },
    { key: 'profile', label: 'My Profile', href: 'profile.html' },
  ];

  if (headerMount) {
    headerMount.className = 'site-header';
    headerMount.innerHTML = `
      <div class="header-inner">
        <a href="dashboard.html" class="brand-logo">
          <span><span class="brand-campus">Campus</span><span class="brand-share">Share</span></span>
        </a>
        <nav class="desktop-nav" aria-label="Main navigation">
          ${navItems.map((item) => `
            <a href="${item.href}" class="nav-link ${item.key === activeKey ? 'active' : ''}">${item.label}</a>
          `).join('')}
        </nav>
        <div class="header-actions">
          ${renderThemeToggleButton()}
          <a href="notifications.html" class="icon-btn" aria-label="Notifications">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
              <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
            </svg>
            <span id="header-notif-badge" class="notif-count-badge hidden">0</span>
          </a>
          <button type="button" id="logout-btn" class="btn btn-secondary btn-sm">Logout</button>
        </div>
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

  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      try {
        await supabase.auth.signOut();
        window.location.href = 'login.html';
      } catch (e) {
        showToast(e.message, 'error');
      }
    });
  }

  if (!requireAuth) return null;

  const sessionData = await getSessionProfile({
    redirectTo: `${APP_BASE}/frontend/pages/login.html`,
  });
  if (!sessionData) return null;

  const user = sessionData.user;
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
 * Renders a reusable item product card HTML string.
 */
export function renderItemCard(item) {
  const img = assetUrl(item.primary_image);
  const rating = Number(item.rating_avg || 0) > 0 ? Number(item.rating_avg).toFixed(1) : 'New';
  const badgeClass = statusBadgeClass(item.status);
  return `
    <a href="item-details.html?id=${encodeURIComponent(item.id)}" class="item-card">
      <div class="item-card-media">
        <img src="${escapeHtml(img)}" alt="${escapeHtml(item.name)}" loading="lazy" onerror="this.src='${PLACEHOLDER_IMG}'">
        <span class="badge ${badgeClass} item-card-badge">${escapeHtml(item.status)}</span>
      </div>
      <div class="item-card-body">
        <div class="item-card-title">${escapeHtml(item.name)}</div>
        <div class="item-card-meta">${escapeHtml(item.category_name || 'Item')} · ★ ${rating}</div>
        <div class="item-card-price">${formatCurrency(item.price_per_day)} / day</div>
        <div class="item-card-deposit">Deposit ${formatCurrency(item.deposit_amount)}</div>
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
