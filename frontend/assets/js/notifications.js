/**
 * Handles Notifications page rendering, Realtime updates, and mark-as-read actions.
 */
import {
  supabase,
  escapeHtml,
  formatDateTime,
  showToast,
  initStudentShell,
  refreshNotifBadge,
} from './api.js';

document.addEventListener('DOMContentLoaded', async () => {
  const user = await initStudentShell('notifications');
  if (!user) return;

  const listEl = document.getElementById('notifications-list');

  const load = async () => {
    listEl.innerHTML = '<div style="padding:20px;"><div class="skeleton" style="height:60px;"></div></div>';
    try {
      const { data: items, error } = await supabase
        .from('notifications')
        .select('*')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(60);

      if (error) throw error;

      if (!items || items.length === 0) {
        listEl.innerHTML = '<div class="empty-state" style="border:none;"><p>You have no notifications yet.</p></div>';
        return;
      }

      listEl.innerHTML = items.map((n) => `
        <div class="notif-item ${!n.is_read ? 'unread' : ''}">
          <div style="display:flex;gap:12px;align-items:flex-start;">
            ${!n.is_read ? '<span class="notif-dot"></span>' : '<span style="width:8px;"></span>'}
            <div>
              <strong>${escapeHtml(n.title)}</strong>
              <p class="text-small mt-1" style="margin-bottom:4px;">${escapeHtml(n.message)}</p>
              <span class="text-small text-muted">${formatDateTime(n.created_at)}</span>
            </div>
          </div>
          <div class="flex-gap">
            ${n.link_url && !/^(javascript|data):/i.test(n.link_url.trim()) ? `<a href="${escapeHtml(n.link_url)}" class="btn btn-secondary btn-sm">Open</a>` : ''}
            ${!n.is_read ? `<button type="button" class="btn btn-secondary btn-sm mark-one-btn" data-id="${n.id}">Mark Read</button>` : ''}
          </div>
        </div>
      `).join('');

      listEl.querySelectorAll('.mark-one-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await supabase
            .from('notifications')
            .update({ is_read: true })
            .eq('id', Number(btn.dataset.id))
            .eq('user_id', user.id);
          await refreshNotifBadge(user.id);
          load();
        });
      });
    } catch (err) {
      listEl.innerHTML = `<div class="error-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  };

  document.getElementById('mark-all-read-btn').addEventListener('click', async () => {
    try {
      const { error } = await supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('user_id', user.id)
        .eq('is_read', false);
      if (error) throw error;
      showToast('All notifications marked as read.');
      await refreshNotifBadge(user.id);
      load();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Live refresh when new notifications arrive
  supabase
    .channel(`notif-page-${user.id}`)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'notifications',
        filter: `user_id=eq.${user.id}`,
      },
      () => load()
    )
    .subscribe();

  await load();
});
