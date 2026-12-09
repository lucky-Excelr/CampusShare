/**
 * Handles Notifications page rendering, Realtime updates, and mark-as-read actions.
 */
import {
  supabase,
  escapeHtml,
  formatDateTime,
  showToast,
  setButtonLoading,
  initStudentShell,
  refreshNotifBadge,
} from './api.js';

document.addEventListener('DOMContentLoaded', async () => {
  const user = await initStudentShell('notifications');
  if (!user) return;

  const listEl = document.getElementById('notifications-list');

  const markNotificationRead = async (notifId) => {
    const { error } = await supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('id', Number(notifId))
      .eq('user_id', user.id);
    if (error) throw error;
  };

  const markRowAsReadInDom = (rowEl) => {
    if (!rowEl) return;
    rowEl.classList.remove('unread');
    rowEl.dataset.read = 'true';
    const dot = rowEl.querySelector('.notif-dot');
    if (dot) {
      const spacer = document.createElement('span');
      spacer.style.width = '8px';
      dot.replaceWith(spacer);
    }
    const markBtn = rowEl.querySelector('.mark-one-btn');
    if (markBtn) markBtn.remove();
  };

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
        <div class="notif-item ${!n.is_read ? 'unread' : ''}" data-id="${n.id}" data-read="${n.is_read ? 'true' : 'false'}">
          <div style="display:flex;gap:12px;align-items:flex-start;">
            ${!n.is_read ? '<span class="notif-dot"></span>' : '<span style="width:8px;"></span>'}
            <div>
              <strong>${escapeHtml(n.title)}</strong>
              <p class="text-small mt-1" style="margin-bottom:4px;">${escapeHtml(n.message)}</p>
              <span class="text-small text-muted">${formatDateTime(n.created_at)}</span>
            </div>
          </div>
          <div class="flex-gap">
            ${n.link_url && !/^(javascript|data):/i.test(n.link_url.trim()) ? `<a href="${escapeHtml(n.link_url)}" class="btn btn-secondary btn-sm open-notif-link" data-id="${n.id}">Open</a>` : ''}
            ${!n.is_read ? `<button type="button" class="btn btn-secondary btn-sm mark-one-btn" data-id="${n.id}">Mark Read</button>` : ''}
          </div>
        </div>
      `).join('');

      listEl.querySelectorAll('.mark-one-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const rowEl = btn.closest('.notif-item');
          setButtonLoading(btn, true, 'Saving...');
          try {
            await markNotificationRead(btn.dataset.id);
            markRowAsReadInDom(rowEl);
            await refreshNotifBadge(user.id);
          } catch (err) {
            showToast(err.message || 'Could not mark notification as read.', 'error');
            setButtonLoading(btn, false);
          }
        });
      });

      listEl.querySelectorAll('.open-notif-link').forEach((link) => {
        link.addEventListener('click', async (e) => {
          const rowEl = link.closest('.notif-item');
          const isAlreadyRead = rowEl?.dataset.read === 'true';
          if (isAlreadyRead) return;

          e.preventDefault();
          const href = link.getAttribute('href');
          link.style.pointerEvents = 'none';
          try {
            await markNotificationRead(link.dataset.id);
            markRowAsReadInDom(rowEl);
            await refreshNotifBadge(user.id);
            window.location.href = href;
          } catch (err) {
            link.style.pointerEvents = '';
            showToast(err.message || 'Could not update notification status.', 'error');
          }
        });
      });
    } catch (err) {
      listEl.innerHTML = `<div class="error-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  };

  const markAllBtn = document.getElementById('mark-all-read-btn');
  if (markAllBtn) {
    markAllBtn.addEventListener('click', async () => {
      setButtonLoading(markAllBtn, true, 'Updating...');
      try {
        const { error } = await supabase
          .from('notifications')
          .update({ is_read: true })
          .eq('user_id', user.id)
          .eq('is_read', false);
        if (error) throw error;
        listEl.querySelectorAll('.notif-item.unread').forEach(markRowAsReadInDom);
        await refreshNotifBadge(user.id);
        showToast('All notifications marked as read.');
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        setButtonLoading(markAllBtn, false);
      }
    });
  }

  // Live refresh when notifications are inserted/updated
  supabase
    .channel(`notif-page-${user.id}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'notifications',
        filter: `user_id=eq.${user.id}`,
      },
      () => {
        refreshNotifBadge(user.id);
        load();
      }
    )
    .subscribe();

  // Re-sync from Supabase if browser restores page from back/forward cache
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) {
      refreshNotifBadge(user.id);
      load();
    }
  });

  await load();
});
