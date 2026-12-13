/**
 * Handles Required Item Board and Request Details / Offers pages.
 */
import {
  supabase,
  assetUrl,
  escapeHtml,
  formatCurrency,
  formatDateTime,
  statusBadgeClass,
  showToast,
  setButtonLoading,
  showFieldErrors,
  initStudentShell,
  renderSkeletonGrid,
  uploadImageToBucket,
} from './api.js';

document.addEventListener('DOMContentLoaded', async () => {
  const page = document.body.dataset.page;
  const user = await initStudentShell('required');
  if (!user) return;

  if (page === 'required') await initRequiredBoard(user);
  if (page === 'request-details') await initRequestDetails(user);
});

async function initRequiredBoard(user) {
  const grid = document.getElementById('requests-board-grid');
  const qInput = document.getElementById('req-search-q');
  const statusSelect = document.getElementById('req-status-filter');
  const mineCheck = document.getElementById('req-mine-only');

  const modal = document.getElementById('post-request-modal');
  document.getElementById('open-post-request-btn').addEventListener('click', () => modal.classList.remove('hidden'));
  document.getElementById('close-post-request-btn').addEventListener('click', () => modal.classList.add('hidden'));

  try {
    const { data: catData } = await supabase.rpc('get_categories_with_counts');
    document.getElementById('req_category_id').innerHTML = '<option value="">Any Category</option>' +
      (catData?.categories || []).map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  } catch { /* ignore */ }

  const loadRequests = async () => {
    grid.innerHTML = renderSkeletonGrid(4);
    try {
      const { data, error } = await supabase.rpc('list_required_requests', {
        p_q: qInput.value.trim(),
        p_status: statusSelect.value,
        p_mine: mineCheck.checked,
        p_limit: 30,
      });
      if (error) throw error;
      const list = data?.requests || [];
      if (list.length === 0) {
        grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>No requests match your filters.</p></div>`;
        return;
      }
      grid.innerHTML = list.map((r) => {
        const isMine = Number(r.requester_id) === Number(user.id);
        return `
          <div class="card" style="display:flex;flex-direction:column;gap:8px;">
            <div class="flex-between">
              <span class="badge ${statusBadgeClass(r.status)}">${escapeHtml(r.status)}</span>
              <span class="text-small text-muted">${r.offer_count} offer(s)</span>
            </div>
            <h3>${escapeHtml(r.item_name)}</h3>
            <p class="text-small text-secondary">${escapeHtml(r.description.slice(0, 100))}${r.description.length > 100 ? '...' : ''}</p>
            <div class="text-small text-muted">Qty: ${r.quantity} · Needed: ${formatDateTime(r.required_date)}</div>
            <div class="text-price">Budget ${r.budget_min != null && r.budget_max != null ? `${formatCurrency(r.budget_min)} – ${formatCurrency(r.budget_max)}` : ((r.additional_notes || '').match(/Budget Range:\s*(₹\d+\s*–\s*₹\d+)/)?.[1] || formatCurrency(r.budget_amount))}</div>
            <div class="mt-2">
              <a href="request-details.html?id=${r.id}" class="btn ${isMine ? 'btn-primary' : 'btn-accent'} btn-sm btn-full">
                ${isMine ? 'View Offers' : 'Respond to Request'}
              </a>
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      grid.innerHTML = `<div class="error-state" style="grid-column:1/-1;"><p>${escapeHtml(err.message)}</p></div>`;
    }
  };

  qInput.addEventListener('input', loadRequests);
  statusSelect.addEventListener('change', loadRequests);
  mineCheck.addEventListener('change', loadRequests);

  const form = document.getElementById('post-request-form');
  const minRangeEl = document.getElementById('budget_min_range');
  const maxRangeEl = document.getElementById('budget_max_range');
  const minInputEl = document.getElementById('budget_min');
  const maxInputEl = document.getElementById('budget_max');
  const rangeDisplayEl = document.getElementById('budget-range-display');
  const rangeFillEl = document.getElementById('budget-range-fill');
  const rangeErrEl = form.querySelector('[data-error-for="budget_range"]');

  const validateBudgetRange = (minRaw, maxRaw) => {
    const minStr = String(minRaw ?? '').trim();
    const maxStr = String(maxRaw ?? '').trim();
    if (minStr === '' || maxStr === '') return 'Budget must be between ₹0 and ₹2,000.';
    const minVal = Number(minStr);
    const maxVal = Number(maxStr);
    if (Number.isNaN(minVal) || Number.isNaN(maxVal) || minVal < 0 || maxVal > 2000) {
      return 'Budget must be between ₹0 and ₹2,000.';
    }
    if (minVal > maxVal) {
      return 'Minimum budget cannot exceed maximum budget.';
    }
    return null;
  };

  const syncBudgetUI = (minVal, maxVal) => {
    const safeMin = Math.min(2000, Math.max(0, Math.round(minVal)));
    const safeMax = Math.min(2000, Math.max(safeMin, Math.round(maxVal)));
    if (minRangeEl) {
      minRangeEl.max = '2000';
      minRangeEl.value = String(safeMin);
    }
    if (maxRangeEl) {
      maxRangeEl.max = '2000';
      maxRangeEl.value = String(safeMax);
    }
    if (minInputEl) minInputEl.value = String(safeMin);
    if (maxInputEl) maxInputEl.value = String(safeMax);
    if (rangeDisplayEl) rangeDisplayEl.textContent = `₹${safeMin} – ₹${safeMax}`;
    if (rangeFillEl) {
      rangeFillEl.style.left = `${(safeMin / 2000) * 100}%`;
      rangeFillEl.style.right = `${100 - (safeMax / 2000) * 100}%`;
    }
    if (rangeErrEl) rangeErrEl.textContent = '';
  };

  if (minRangeEl && maxRangeEl && minInputEl && maxInputEl) {
    minRangeEl.addEventListener('input', () => {
      const nextMin = Math.min(Number(minRangeEl.value), Number(maxRangeEl.value));
      syncBudgetUI(nextMin, Number(maxRangeEl.value));
    });
    maxRangeEl.addEventListener('input', () => {
      const nextMax = Math.max(Number(maxRangeEl.value), Number(minRangeEl.value));
      syncBudgetUI(Number(minRangeEl.value), nextMax);
    });
    const handleManualInput = () => {
      const err = validateBudgetRange(minInputEl.value, maxInputEl.value);
      if (err) {
        if (rangeErrEl) rangeErrEl.textContent = err;
        return;
      }
      syncBudgetUI(Number(minInputEl.value), Number(maxInputEl.value));
    };
    minInputEl.addEventListener('input', handleManualInput);
    maxInputEl.addEventListener('input', handleManualInput);
    minInputEl.addEventListener('blur', handleManualInput);
    maxInputEl.addEventListener('blur', handleManualInput);
    syncBudgetUI(0, 2000);
  }

  let isSubmitting = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    const btn = document.getElementById('post-request-submit');
    const alertBox = document.getElementById('post-request-alert');
    alertBox.innerHTML = '';
    showFieldErrors(form, {});

    if (user.role !== 'admin' && user.verification_status !== 'Verified') {
      alertBox.innerHTML = '<div class="alert alert-error">Only verified students can post requests.</div>';
      return;
    }

    const item_name = form.item_name.value.trim();
    const category_id = Number(form.category_id.value || 0);
    const description = form.description.value.trim();
    const quantity = Math.max(1, Number(form.quantity.value || 1));
    const required_date = form.required_date.value;
    const duration_value = Math.max(1, Number(form.duration_value.value || 1));
    const duration_unit = form.duration_unit.value === 'hours' ? 'hours' : 'days';
    const budgetMinRaw = minInputEl ? minInputEl.value : '0';
    const budgetMaxRaw = maxInputEl ? maxInputEl.value : '500';
    const budget_unit = duration_unit === 'hours' ? 'hour' : 'day';
    const pickup_location = form.pickup_location.value.trim();
    const additional_notes = form.additional_notes?.value.trim() || '';
    const refFile = form.reference_photo?.files?.[0];

    const errors = {};
    if (item_name.length < 3) errors.item_name = 'Please enter the item name (at least 3 characters).';
    if (description.length < 10) errors.description = 'Please describe what you need (at least 10 characters).';
    if (!required_date || new Date(required_date).getTime() < Date.now() - 3600000) {
      errors.required_date = 'Please pick a valid required date/time.';
    }
    const budgetErr = validateBudgetRange(budgetMinRaw, budgetMaxRaw);
    if (budgetErr) errors.budget_range = budgetErr;
    if (pickup_location.length < 3) errors.pickup_location = 'Please enter a campus pickup location.';

    if (Object.keys(errors).length > 0) {
      showFieldErrors(form, errors);
      alertBox.innerHTML = '<div class="alert alert-error">Please fix the highlighted fields.</div>';
      return;
    }

    const budget_min = Number(Number(budgetMinRaw).toFixed(2));
    const budget_max = Number(Number(budgetMaxRaw).toFixed(2));

    isSubmitting = true;
    setButtonLoading(btn, true, 'Posting...');
    try {
      const reference_photo = refFile
        ? await uploadImageToBucket('request-images', user.auth_user_id, refFile)
        : null;

      const basePayload = {
        requester_id: user.id,
        category_id: category_id > 0 ? category_id : null,
        item_name,
        reference_photo,
        description,
        quantity,
        required_date: new Date(required_date).toISOString(),
        duration_value,
        duration_unit,
        budget_amount: budget_max,
        budget_unit,
        pickup_location,
        additional_notes: additional_notes || null,
        status: 'Open',
      };

      let { error } = await supabase.from('required_item_requests').insert({
        ...basePayload,
        budget_min,
        budget_max,
      });

      // Graceful fallback if 020_request_budget_range.sql hasn't been executed in Supabase yet
      if (error && (error.code === 'PGRST204' || /budget_(min|max)/i.test(error.message || ''))) {
        const rangeNote = `Budget Range: ₹${Math.round(budget_min)} – ₹${Math.round(budget_max)}`;
        const fallbackRes = await supabase.from('required_item_requests').insert({
          ...basePayload,
          additional_notes: additional_notes ? `${additional_notes} | ${rangeNote}` : rangeNote,
        });
        error = fallbackRes.error;
      }
      if (error) throw error;

      showToast('Request posted to the Required Item Board!');
      modal.classList.add('hidden');
      form.reset();
      syncBudgetUI(0, 2000);
      await loadRequests();
    } catch (err) {
      alertBox.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
    } finally {
      isSubmitting = false;
      setButtonLoading(btn, false);
    }
  });

  await loadRequests();
}

async function initRequestDetails(user) {
  const mount = document.getElementById('request-details-container');
  const id = new URLSearchParams(window.location.search).get('id');
  if (!id) {
    mount.innerHTML = '<div class="error-state"><p>No request specified.</p></div>';
    return;
  }

  try {
    const { data, error } = await supabase.rpc('get_request_details', {
      p_request_id: Number(id),
    });
    if (error) throw error;

    const { request: req, offers, is_requester } = data;

    mount.innerHTML = `
      <div class="two-col-grid">
        <div>
          <div class="card mb-4">
            <div class="flex-between mb-2">
              <span class="badge ${statusBadgeClass(req.status)}">${escapeHtml(req.status)}</span>
              <span class="text-small text-muted">Posted by ${escapeHtml(req.requester_name)} (${escapeHtml(req.requester_department)})</span>
            </div>
            <h1>${escapeHtml(req.item_name)}</h1>
            ${req.reference_photo ? `<img src="${escapeHtml(assetUrl(req.reference_photo))}" alt="${escapeHtml(req.item_name)}" style="max-height:240px;border-radius:12px;margin:12px 0;">` : ''}
            <p class="mt-3">${escapeHtml(req.description)}</p>
            <div class="price-breakdown">
              <div class="price-row"><span>Quantity Needed</span><span>${req.quantity}</span></div>
              <div class="price-row"><span>Required From</span><span>${formatDateTime(req.required_date)}</span></div>
              <div class="price-row"><span>Duration</span><span>${req.duration_value} ${escapeHtml(req.duration_unit)}</span></div>
              <div class="price-row"><span>Campus Pickup</span><span>${escapeHtml(req.pickup_location)}</span></div>
              <div class="price-row total"><span>Target Budget Range</span><span>${req.budget_min != null && req.budget_max != null ? `${formatCurrency(req.budget_min)} – ${formatCurrency(req.budget_max)}` : ((req.additional_notes || '').match(/Budget Range:\s*(₹\d+\s*–\s*₹\d+)/)?.[1] || formatCurrency(req.budget_amount))}</span></div>
            </div>
            ${is_requester && ['Open', 'Offers Received'].includes(req.status) ? `
              <div class="flex-gap mt-3">
                <button type="button" id="close-req-btn" class="btn btn-secondary btn-sm">Close Request</button>
                <button type="button" id="delete-req-btn" class="btn btn-danger btn-sm">Delete Request</button>
              </div>
            ` : ''}
          </div>

          <div class="card">
            <h2 class="mb-3">Offers Received (${offers.length})</h2>
            ${offers.length === 0 ? '<p class="text-muted">No offers yet.</p>' : offers.map((o) => `
              <div class="card mb-3" style="background:var(--bg);">
                <div class="flex-between mb-2">
                  <div>
                    <strong>${escapeHtml(o.offered_item_name)}</strong>
                    <div class="text-small text-muted">by ${escapeHtml(o.owner_name)} · ★ ${Number(o.owner_rating || 0).toFixed(1)}</div>
                  </div>
                  <span class="badge ${statusBadgeClass(o.status)}">${escapeHtml(o.status)}</span>
                </div>
                <div class="text-price">${formatCurrency(o.offered_price)} / ${escapeHtml(o.price_unit)} (Deposit: ${formatCurrency(o.deposit_amount)})</div>
                <p class="text-small mt-2">Available: ${formatDateTime(o.available_from)} to ${formatDateTime(o.available_to)}</p>
                ${o.message ? `<p class="text-small">${escapeHtml(o.message)}</p>` : ''}
                ${is_requester && o.status === 'Pending' ? `
                  <div class="flex-gap mt-3">
                    <button type="button" class="btn btn-primary btn-sm offer-action-btn" data-id="${o.id}" data-action="accept">Accept Offer &amp; Book</button>
                    <button type="button" class="btn btn-danger btn-sm offer-action-btn" data-id="${o.id}" data-action="reject">Reject</button>
                  </div>
                ` : ''}
                ${o.booking_id ? `<a href="booking-details.html?id=${o.booking_id}" class="btn btn-secondary btn-sm mt-2">View Booking #${o.booking_id}</a>` : ''}
              </div>
            `).join('')}
          </div>
        </div>

        <aside class="card">
          ${is_requester ? `
            <h3>Manage Your Request</h3>
            <p class="text-small mt-2">Compare offers on the left and click <strong>Accept Offer &amp; Book</strong> to convert the best offer into a booking.</p>
          ` : `
            <h2>Send an Offer</h2>
            ${!['Open', 'Offers Received'].includes(req.status) ? '<div class="alert alert-info mt-3">This request is no longer accepting offers.</div>' : `
              <form id="respond-offer-form" class="mt-3" novalidate>
                <div class="form-group">
                  <label class="form-label" for="offered_item_name">Your Item Name</label>
                  <input class="input" type="text" id="offered_item_name" name="offered_item_name" placeholder="e.g. ESP32-WROOM-32 Kit" required>
                  <div class="field-error" data-error-for="offered_item_name"></div>
                </div>
                <div class="form-row form-row-2">
                  <div class="form-group">
                    <label class="form-label" for="offered_price">Your Price (₹)</label>
                    <input class="input" type="number" id="offered_price" name="offered_price" min="0" required>
                    <div class="field-error" data-error-for="offered_price"></div>
                  </div>
                  <div class="form-group">
                    <label class="form-label" for="price_unit">Per</label>
                    <select class="select" id="price_unit" name="price_unit">
                      <option value="day">Day</option>
                      <option value="hour">Hour</option>
                    </select>
                  </div>
                </div>
                <div class="form-group">
                  <label class="form-label" for="deposit_amount">Security Deposit (₹)</label>
                  <input class="input" type="number" id="deposit_amount" name="deposit_amount" min="0" value="100" required>
                </div>
                <div class="form-group">
                  <label class="form-label" for="available_from">Available From</label>
                  <input class="input" type="datetime-local" id="available_from" name="available_from" required>
                </div>
                <div class="form-group">
                  <label class="form-label" for="available_to">Available Until</label>
                  <input class="input" type="datetime-local" id="available_to" name="available_to" required>
                  <div class="field-error" data-error-for="available_to"></div>
                </div>
                <div class="form-group">
                  <label class="form-label" for="offer_message">Note to Requester</label>
                  <textarea class="textarea" id="offer_message" name="message" placeholder="Mention accessories or pickup availability."></textarea>
                </div>
                <button type="submit" id="send-offer-btn" class="btn btn-accent btn-full">Send Offer</button>
              </form>
            `}
          `}
        </aside>
      </div>
    `;

    mount.querySelectorAll('.offer-action-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        setButtonLoading(btn, true, 'Processing...');
        try {
          const { data: aRes, error: aErr } = await supabase.rpc('accept_request_offer', {
            p_offer_id: Number(btn.dataset.id),
            p_action: btn.dataset.action,
          });
          if (aErr) throw aErr;
          showToast(aRes.message);
          if (aRes && aRes.booking_id) {
            window.location.href = `checkout.html?booking_id=${aRes.booking_id}`;
          } else {
            initRequestDetails(user);
          }
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(btn, false);
        }
      });
    });

    const closeBtn = document.getElementById('close-req-btn');
    if (closeBtn) {
      closeBtn.addEventListener('click', async () => {
        try {
          const { error: cErr } = await supabase
            .from('required_item_requests')
            .update({ status: 'Closed' })
            .eq('id', Number(req.id))
            .eq('requester_id', user.id);
          if (cErr) throw cErr;
          showToast('Request closed.');
          initRequestDetails(user);
        } catch (err) { showToast(err.message, 'error'); }
      });
    }

    const delBtn = document.getElementById('delete-req-btn');
    if (delBtn) {
      delBtn.addEventListener('click', async () => {
        if (!confirm('Delete this request?')) return;
        try {
          const { error: dErr } = await supabase
            .from('required_item_requests')
            .delete()
            .eq('id', Number(req.id))
            .eq('requester_id', user.id);
          if (dErr) throw dErr;
          showToast('Request deleted.');
          window.location.href = 'required-items.html';
        } catch (err) { showToast(err.message, 'error'); }
      });
    }

    const offerForm = document.getElementById('respond-offer-form');
    if (offerForm) {
      offerForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('send-offer-btn');
        showFieldErrors(offerForm, {});

        const offered_item_name = offerForm.offered_item_name.value.trim();
        const offered_price = offerForm.offered_price.value;
        const price_unit = offerForm.price_unit.value;
        const deposit_amount = offerForm.deposit_amount.value;
        const available_from = offerForm.available_from.value;
        const available_to = offerForm.available_to.value;
        const message = offerForm.message.value.trim();

        const errors = {};
        if (offered_item_name.length < 3) errors.offered_item_name = 'Please enter the item name you are offering.';
        if (offered_price === '' || Number(offered_price) < 0) errors.offered_price = 'Offered price must be 0 or greater.';
        if (!available_from || !available_to || new Date(available_to) <= new Date(available_from)) {
          errors.available_to = 'Available-to time must be after available-from time.';
        }

        if (Object.keys(errors).length > 0) {
          showFieldErrors(offerForm, errors);
          return;
        }

        setButtonLoading(btn, true, 'Sending...');
        try {
          const { data: oRes, error: oErr } = await supabase.rpc('respond_to_request', {
            p_request_id: Number(req.id),
            p_offered_item_name: offered_item_name,
            p_offered_price: Number(offered_price),
            p_price_unit: price_unit,
            p_deposit_amount: Number(deposit_amount || 0),
            p_available_from: new Date(available_from).toISOString(),
            p_available_to: new Date(available_to).toISOString(),
            p_message: message || null,
            p_item_id: null,
          });
          if (oErr) throw oErr;
          showToast(oRes.message);
          initRequestDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          setButtonLoading(btn, false);
        }
      });
    }
  } catch (err) {
    mount.innerHTML = `<div class="error-state"><p>${escapeHtml(err.message)}</p></div>`;
  }
}
