/**
 * Handles student-to-student chat conversations and Supabase Realtime messaging.
 */
import {
  supabase,
  escapeHtml,
  formatDateTime,
  showToast,
  setButtonLoading,
  initStudentShell,
} from './api.js';

document.addEventListener('DOMContentLoaded', async () => {
  const user = await initStudentShell('messages');
  if (!user) return;

  const params = new URLSearchParams(window.location.search);
  let activePartnerId = Number(params.get('user_id') || 0);
  const itemId = params.get('item_id') ? Number(params.get('item_id')) : null;
  const bookingId = params.get('booking_id') ? Number(params.get('booking_id')) : null;

  const convListEl = document.getElementById('conversations-list');
  const chatHeader = document.getElementById('chat-header');
  const chatMessagesEl = document.getElementById('chat-messages');
  const chatForm = document.getElementById('chat-form');
  const chatInput = document.getElementById('chat-input');

  const loadConversations = async () => {
    try {
      const { data, error } = await supabase.rpc('get_conversations');
      if (error) throw error;
      const convs = data?.conversations || [];
      if (convs.length === 0 && !activePartnerId) {
        convListEl.innerHTML = '<p class="text-small text-muted">No conversations yet.</p>';
        return;
      }
      convListEl.innerHTML = convs.map((c) => `
        <button type="button" class="btn btn-secondary btn-full mb-2" style="justify-content:space-between;text-align:left;${Number(c.partner_id) === activePartnerId ? 'background:var(--primary-light);' : ''}" data-partner="${c.partner_id}">
          <span>${escapeHtml(c.partner_name)}</span>
          ${Number(c.unread_count) > 0 ? `<span class="badge badge-info">${c.unread_count}</span>` : ''}
        </button>
      `).join('');

      convListEl.querySelectorAll('[data-partner]').forEach((btn) => {
        btn.addEventListener('click', () => {
          activePartnerId = Number(btn.dataset.partner);
          loadMessages();
          loadConversations();
        });
      });
    } catch {
      convListEl.innerHTML = '<p class="text-small text-muted">Could not load chats.</p>';
    }
  };

  const loadMessages = async () => {
    if (!activePartnerId) return;
    chatForm.classList.remove('hidden');
    try {
      const { data: otherUser, error: uErr } = await supabase
        .from('users')
        .select('id, full_name, department, verification_status')
        .eq('id', activePartnerId)
        .maybeSingle();

      if (uErr || !otherUser) {
        throw new Error('User not found.');
      }

      chatHeader.textContent = `${otherUser.full_name} (${otherUser.department})`;

      // Mark incoming messages as read
      await supabase
        .from('messages')
        .update({ is_read: true })
        .eq('sender_id', activePartnerId)
        .eq('receiver_id', user.id)
        .eq('is_read', false);

      const { data: messages, error: mErr } = await supabase
        .from('messages')
        .select('*, items(name)')
        .or(`and(sender_id.eq.${user.id},receiver_id.eq.${activePartnerId}),and(sender_id.eq.${activePartnerId},receiver_id.eq.${user.id})`)
        .order('created_at', { ascending: true })
        .limit(200);

      if (mErr) throw mErr;

      if (!messages || messages.length === 0) {
        chatMessagesEl.innerHTML = '<p class="text-small text-muted" style="text-align:center;">Say hello and coordinate your campus meetup!</p>';
      } else {
        chatMessagesEl.innerHTML = messages.map((m) => {
          const isMine = Number(m.sender_id) === Number(user.id);
          const itemName = m.items?.name || null;
          return `
            <div class="chat-bubble ${isMine ? 'sent' : 'received'}">
              ${itemName ? `<div class="text-small" style="opacity:0.85;margin-bottom:2px;">Re: ${escapeHtml(itemName)}</div>` : ''}
              <div>${escapeHtml(m.message_text)}</div>
              <div class="text-small" style="opacity:0.75;margin-top:4px;font-size:10px;">${formatDateTime(m.created_at)}</div>
            </div>
          `;
        }).join('');
        chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
      }
    } catch (err) {
      chatMessagesEl.innerHTML = `<div class="error-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  };

  chatForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = chatInput.value.trim();
    if (!text || !activePartnerId) return;

    const btn = document.getElementById('chat-send-btn');
    setButtonLoading(btn, true, '...');
    try {
      const { error } = await supabase.rpc('send_chat_message', {
        p_receiver_id: activePartnerId,
        p_message_text: text,
        p_item_id: itemId,
        p_booking_id: bookingId,
      });
      if (error) throw error;
      chatInput.value = '';
      await loadMessages();
      await loadConversations();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setButtonLoading(btn, false);
    }
  });

  await loadConversations();
  if (activePartnerId) {
    await loadMessages();
  }

  // Subscribe to Supabase Realtime for live incoming/outgoing messages
  supabase
    .channel(`chat-${user.id}`)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'messages',
        filter: `receiver_id=eq.${user.id}`,
      },
      (payload) => {
        loadConversations();
        if (activePartnerId && Number(payload.new?.sender_id) === activePartnerId) {
          loadMessages();
        }
      }
    )
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'messages',
        filter: `sender_id=eq.${user.id}`,
      },
      () => {
        loadConversations();
        if (activePartnerId) loadMessages();
      }
    )
    .subscribe();
});
