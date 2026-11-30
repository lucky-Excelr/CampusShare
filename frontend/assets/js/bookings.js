/**
 * Handles My Bookings, Checkout, and Booking Details (including Handover/Return OTP & Reviews).
 */
import {
  supabase,
  escapeHtml,
  formatCurrency,
  formatDateTime,
  statusBadgeClass,
  showToast,
  setButtonLoading,
  initStudentShell,
  renderSkeletonGrid,
  uploadImageToBucket,
  getSignedStorageUrl,
} from './api.js';

document.addEventListener('DOMContentLoaded', async () => {
  const page = document.body.dataset.page;
  const user = await initStudentShell('bookings');
  if (!user) return;

  if (page === 'bookings') await initMyBookings(user);
  if (page === 'checkout') await initCheckout(user);
  if (page === 'booking-details') await initBookingDetails(user);
});

async function initMyBookings(user) {
  const listEl = document.getElementById('bookings-list');
  const roleSelect = document.getElementById('booking-role-filter');
  let activeTab = 'upcoming';

  const load = async () => {
    listEl.innerHTML = renderSkeletonGrid(4);
    try {
      let query = supabase
        .from('bookings')
        .select(`
          *,
          items(name, pickup_location),
          borrower:users!bookings_borrower_id_fkey(full_name),
          owner:users!bookings_owner_id_fkey(full_name)
        `)
        .order('created_at', { ascending: false });

      if (roleSelect.value === 'borrower') {
        query = query.eq('borrower_id', user.id);
      } else if (roleSelect.value === 'owner') {
        query = query.eq('owner_id', user.id);
      } else {
        query = query.or(`borrower_id.eq.${user.id},owner_id.eq.${user.id}`);
      }

      if (activeTab === 'upcoming') {
        query = query.in('status', ['Requested', 'Approved', 'Confirmed']);
      } else if (activeTab === 'active') {
        query = query.in('status', ['Active', 'Extension Requested']);
      } else if (activeTab === 'completed') {
        query = query.eq('status', 'Completed');
      } else if (activeTab === 'cancelled') {
        query = query.in('status', ['Cancelled', 'Rejected']);
      }

      const { data: rows, error } = await query;
      if (error) throw error;

      if (!rows || rows.length === 0) {
        listEl.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>No ${activeTab} bookings found.</p><a href="explore.html" class="btn btn-primary btn-sm">Explore Items</a></div>`;
        return;
      }

      listEl.innerHTML = rows.map((b) => {
        const isOwner = Number(b.owner_id) === Number(user.id);
        const itemName = b.items?.name || 'Item';
        const borrowerName = b.borrower?.full_name || 'Borrower';
        const ownerName = b.owner?.full_name || 'Owner';
        return `
          <a href="booking-details.html?id=${b.id}" class="card" style="text-decoration:none;color:inherit;display:flex;flex-direction:column;gap:8px;">
            <div class="flex-between">
              <span class="badge ${statusBadgeClass(b.status)}">${escapeHtml(b.status)}</span>
              <span class="badge badge-neutral">${isOwner ? 'You are Owner' : 'You are Borrower'}</span>
            </div>
            <h3>${escapeHtml(itemName)}</h3>
            <p class="text-small text-muted">${formatDateTime(b.start_time)} → ${formatDateTime(b.end_time)}</p>
            <div class="text-small text-secondary">${isOwner ? `Borrower: ${escapeHtml(borrowerName)}` : `Owner: ${escapeHtml(ownerName)}`}</div>
            <div class="text-price">Total: ${formatCurrency(b.total_amount)}</div>
          </a>
        `;
      }).join('');
    } catch (err) {
      listEl.innerHTML = `<div class="error-state" style="grid-column:1/-1;"><p>${escapeHtml(err.message)}</p></div>`;
    }
  };

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      load();
    });
  });

  roleSelect.addEventListener('change', load);
  await load();
}

async function initCheckout() {
  const mount = document.getElementById('checkout-container');
  const bookingId = new URLSearchParams(window.location.search).get('booking_id');
  if (!bookingId) {
    mount.innerHTML = '<div class="error-state"><p>Missing booking ID.</p></div>';
    return;
  }

  try {
    const { data: det, error: detErr } = await supabase.rpc('get_booking_details', {
      p_booking_id: Number(bookingId),
    });
    if (detErr) throw detErr;
    const b = det.booking;

    const { data: payInit, error: payErr } = await supabase.rpc('init_checkout', {
      p_booking_id: Number(bookingId),
    });
    if (payErr) throw payErr;

    const { payment_id, transaction_ref, is_simulated, breakdown } = payInit;

    mount.innerHTML = `
      <div class="card">
        ${is_simulated ? `
          <div class="alert alert-warning">
            <div><strong>Simulated Payment Mode:</strong> Gateway credentials are not configured. This is a clearly labelled simulated payment — not a real money transaction.</div>
          </div>
        ` : ''}

        <h2>${escapeHtml(b.item_name)}</h2>
        <p class="text-small text-muted mt-2">${formatDateTime(b.start_time)} → ${formatDateTime(b.end_time)}</p>
        <p class="text-small text-muted">Campus Pickup: ${escapeHtml(b.pickup_location)}</p>

        <div class="price-breakdown mt-4">
          <div class="price-row"><span>Item Rent</span><span>${formatCurrency(breakdown.rent_amount)}</span></div>
          <div class="price-row"><span>Refundable Security Deposit</span><span>${formatCurrency(breakdown.deposit_amount)}</span></div>
          <div class="price-row"><span>Additional Charges</span><span>${formatCurrency(breakdown.extra_charges)}</span></div>
          <div class="price-row total"><span>Final Payable Amount</span><span>${formatCurrency(breakdown.total_amount)}</span></div>
        </div>

        <p class="text-small text-muted mb-3">Transaction Ref: <code>${escapeHtml(transaction_ref)}</code></p>

        <div class="flex-gap">
          <button type="button" id="pay-success-btn" class="btn btn-accent">
            ${is_simulated ? 'Complete Simulated Payment' : 'Pay Now'}
          </button>
          ${is_simulated ? '<button type="button" id="pay-fail-btn" class="btn btn-danger">Simulate Failed Payment</button>' : ''}
          <a href="booking-details.html?id=${bookingId}" class="btn btn-secondary">Back</a>
        </div>
      </div>
    `;

    const verify = async (result, btn) => {
      setButtonLoading(btn, true, 'Verifying on server...');
      try {
        const { data: vRes, error: vErr } = await supabase.rpc('verify_payment', {
          p_payment_id: Number(payment_id),
          p_simulate_result: result,
        });
        if (vErr) throw vErr;
        if (vRes.failed) {
          throw new Error(vRes.message || 'Payment failed.');
        }
        showToast(vRes.message);
        window.location.href = `booking-details.html?id=${bookingId}`;
      } catch (err) {
        showToast(err.message, 'error');
        setButtonLoading(btn, false);
      }
    };

    document.getElementById('pay-success-btn').addEventListener('click', (e) => verify('success', e.currentTarget));
    const failBtn = document.getElementById('pay-fail-btn');
    if (failBtn) {
      failBtn.addEventListener('click', (e) => verify('fail', e.currentTarget));
    }
  } catch (err) {
    mount.innerHTML = `<div class="error-state"><p>${escapeHtml(err.message)}</p></div>`;
  }
}

async function initBookingDetails(user) {
  const mount = document.getElementById('booking-details-container');
  const bookingId = new URLSearchParams(window.location.search).get('id');
  if (!bookingId) {
    mount.innerHTML = '<div class="error-state"><p>No booking specified.</p></div>';
    return;
  }

  try {
    const { data: res, error } = await supabase.rpc('get_booking_details', {
      p_booking_id: Number(bookingId),
    });
    if (error) throw error;

    const { booking: b, payment, handover, condition_photos, is_borrower, is_owner, has_reviewed } = res;

    // Resolve signed URLs for private condition photos
    const signedPhotos = await Promise.all(
      (condition_photos || []).map(async (p) => ({
        ...p,
        signedUrl: await getSignedStorageUrl(p.photo_path).catch(() => null),
      }))
    );

    const steps = ['Requested', 'Approved', 'Confirmed', 'Active', 'Completed'];
    const currentIdx = steps.indexOf(b.status === 'Extension Requested' ? 'Active' : b.status);

    const otherId = is_borrower ? b.owner_id : b.borrower_id;
    const otherName = is_borrower ? b.owner_name : b.borrower_name;
    const otherPhone = is_borrower ? b.owner_mobile : b.borrower_mobile;

    mount.innerHTML = `
      <div class="section-header">
        <div>
          <h1>Booking #${b.id} — ${escapeHtml(b.item_name)}</h1>
          <span class="badge ${statusBadgeClass(b.status)} mt-2">${escapeHtml(b.status)}</span>
        </div>
        <div class="flex-gap">
          <a href="messages.html?user_id=${otherId}&booking_id=${b.id}" class="btn btn-secondary btn-sm">Chat with ${escapeHtml(otherName)}</a>
          <button type="button" id="report-booking-btn" class="btn btn-danger btn-sm">Report</button>
        </div>
      </div>

      ${currentIdx >= 0 ? `
        <div class="card mb-4">
          <div class="step-tracker">
            ${steps.map((st, idx) => `
              <div class="step-item ${idx < currentIdx ? 'done' : (idx === currentIdx ? 'current' : '')}">
                <div class="step-dot">${idx < currentIdx ? '✓' : idx + 1}</div>
                <span>${st}</span>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}

      <div class="two-col-grid">
        <div>
          <div class="card mb-4">
            <h2 class="mb-3">Rental Summary</h2>
            <p><strong>Pickup:</strong> ${formatDateTime(b.start_time)}</p>
            <p><strong>Return:</strong> ${formatDateTime(b.end_time)}</p>
            <p><strong>Campus Meetup Location:</strong> ${escapeHtml(b.pickup_location)} (No delivery)</p>
            ${otherPhone ? `<div class="alert alert-info mt-3"><strong>${escapeHtml(otherName)}'s Phone:</strong> ${escapeHtml(otherPhone)} (Visible only for approved bookings)</div>` : ''}

            <div class="price-breakdown mt-3">
              <div class="price-row"><span>Rent</span><span>${formatCurrency(b.rent_amount)}</span></div>
              <div class="price-row"><span>Refundable Deposit</span><span>${formatCurrency(b.deposit_amount)}</span></div>
              <div class="price-row"><span>Extra Charges</span><span>${formatCurrency(b.extra_charges)}</span></div>
              <div class="price-row total"><span>Total</span><span>${formatCurrency(b.total_amount)}</span></div>
            </div>

            ${payment ? `<p class="text-small text-muted">Payment: <strong>${escapeHtml(payment.status)}</strong> · Ref: <code>${escapeHtml(payment.transaction_ref)}</code> (${escapeHtml(payment.payment_mode)})</p>` : ''}
          </div>

          <div class="card mb-4">
            <h2 class="mb-3">Next Steps</h2>

            ${is_owner && b.status === 'Requested' ? `
              <div class="flex-gap">
                <button type="button" class="btn btn-primary owner-resp-btn" data-action="approve">Approve Booking</button>
                <button type="button" class="btn btn-danger owner-resp-btn" data-action="reject">Reject</button>
              </div>
            ` : ''}

            ${is_borrower && b.status === 'Approved' ? `
              <a href="checkout.html?booking_id=${b.id}" class="btn btn-accent">Proceed to Checkout &amp; Pay</a>
            ` : ''}

            ${['Requested', 'Approved', 'Confirmed'].includes(b.status) ? `
              <button type="button" id="cancel-booking-btn" class="btn btn-danger btn-sm mt-3">Cancel Booking</button>
            ` : ''}

            ${b.status === 'Confirmed' ? `
              <div class="mt-3">
                <h3>Campus Pickup Handover (OTP)</h3>
                ${is_owner ? `
                  <p class="text-small mt-2">Generate a pickup OTP and share it with the borrower when you meet on campus.</p>
                  ${handover && handover.pickup_otp ? `<div class="otp-box mb-3">${escapeHtml(handover.pickup_otp)}</div>` : ''}
                  <button type="button" id="gen-pickup-otp-btn" class="btn btn-primary btn-sm">Generate Pickup OTP</button>
                ` : ''}
                ${is_borrower ? `
                  <form id="confirm-pickup-form" class="mt-3" enctype="multipart/form-data">
                    <div class="form-group">
                      <label class="form-label" for="pickup_otp">Enter Handover OTP from Owner</label>
                      <input class="input" type="text" id="pickup_otp" name="otp" maxlength="6" placeholder="6-digit OTP" required>
                    </div>
                    <div class="form-group">
                      <label class="form-label" for="pickup_photo">Pickup Condition Photo (optional)</label>
                      <input class="input" type="file" id="pickup_photo" name="condition_photo" accept="image/jpeg,image/png,image/webp">
                    </div>
                    <button type="submit" class="btn btn-accent">Confirm Pickup &amp; Start Rental</button>
                  </form>
                ` : ''}
              </div>
            ` : ''}

            ${['Active', 'Extension Requested'].includes(b.status) ? `
              <div class="mt-3">
                <h3>Campus Return Handover (OTP)</h3>
                ${is_borrower ? `
                  <p class="text-small mt-2">Generate a return OTP and share it with the owner when returning the item.</p>
                  ${handover && handover.return_otp ? `<div class="otp-box mb-3">${escapeHtml(handover.return_otp)}</div>` : ''}
                  <button type="button" id="gen-return-otp-btn" class="btn btn-primary btn-sm">Generate Return OTP</button>

                  ${b.status === 'Active' ? `
                    <form id="extend-booking-form" class="mt-4">
                      <div class="form-group">
                        <label class="form-label" for="new_end_time">Request Extension Until</label>
                        <input class="input" type="datetime-local" id="new_end_time" name="new_end_time" required>
                      </div>
                      <button type="submit" class="btn btn-secondary btn-sm">Request Extension</button>
                    </form>
                  ` : '<div class="alert alert-warning mt-3">Extension request pending owner approval.</div>'}
                ` : ''}

                ${is_owner ? `
                  ${b.status === 'Extension Requested' ? `
                    <div class="alert alert-warning mb-3">
                      <div>Borrower requested extension until <strong>${formatDateTime(b.requested_end_time)}</strong> (+${formatCurrency(b.extension_rent)}).</div>
                      <div class="flex-gap mt-2">
                        <button type="button" class="btn btn-primary btn-sm owner-resp-btn" data-action="approve_extension">Approve Extension</button>
                        <button type="button" class="btn btn-danger btn-sm owner-resp-btn" data-action="reject_extension">Decline</button>
                      </div>
                    </div>
                  ` : ''}
                  <form id="confirm-return-form" class="mt-3" enctype="multipart/form-data">
                    <div class="form-group">
                      <label class="form-label" for="return_otp">Enter Return OTP from Borrower</label>
                      <input class="input" type="text" id="return_otp" name="otp" maxlength="6" placeholder="6-digit OTP" required>
                    </div>
                    <div class="form-group">
                      <label class="form-label" for="condition_ok">Item Condition on Return</label>
                      <select class="select" id="condition_ok" name="condition_ok">
                        <option value="1">Good Condition (Release Deposit Refund)</option>
                        <option value="0">Damaged / Dispute (Hold Deposit)</option>
                      </select>
                    </div>
                    <div class="form-group">
                      <label class="form-label" for="return_notes">Return Notes</label>
                      <input class="input" type="text" id="return_notes" name="return_notes" placeholder="Optional condition notes">
                    </div>
                    <div class="form-group">
                      <label class="form-label" for="return_photo">Return Condition Photo (optional)</label>
                      <input class="input" type="file" id="return_photo" name="condition_photo" accept="image/jpeg,image/png,image/webp">
                    </div>
                    <button type="submit" class="btn btn-accent">Confirm Return &amp; Complete</button>
                  </form>
                ` : ''}
              </div>
            ` : ''}
          </div>

          ${signedPhotos.filter((p) => p.signedUrl).length > 0 ? `
            <div class="card mb-4">
              <h3 class="mb-3">Condition Photos</h3>
              <div class="preview-grid">
                ${signedPhotos.filter((p) => p.signedUrl).map((p) => `
                  <a href="${escapeHtml(p.signedUrl)}" target="_blank" rel="noopener noreferrer" class="preview-thumb">
                    <img src="${escapeHtml(p.signedUrl)}" alt="${escapeHtml(p.stage)} photo">
                  </a>
                `).join('')}
              </div>
            </div>
          ` : ''}
        </div>

        <aside>
          ${b.status === 'Completed' && !has_reviewed ? `
            <div class="card">
              <h2 class="mb-3">Rate &amp; Review</h2>
              <form id="review-form">
                <div class="form-group">
                  <label class="form-label" for="item_quality_rating">Item Quality (1-5)</label>
                  <select class="select" id="item_quality_rating" name="item_quality_rating">
                    <option value="5">5 - Excellent</option><option value="4">4 - Good</option><option value="3">3 - Okay</option><option value="2">2 - Poor</option><option value="1">1 - Bad</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label" for="behaviour_rating">${is_borrower ? 'Owner Behaviour' : 'Borrower Responsibility'} (1-5)</label>
                  <select class="select" id="behaviour_rating" name="behaviour_rating">
                    <option value="5">5 - Excellent</option><option value="4">4 - Good</option><option value="3">3 - Okay</option><option value="2">2 - Poor</option><option value="1">1 - Bad</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label" for="timeliness_rating">Timely Pickup/Return (1-5)</label>
                  <select class="select" id="timeliness_rating" name="timeliness_rating">
                    <option value="5">5 - On Time</option><option value="4">4 - Good</option><option value="3">3 - Okay</option><option value="2">2 - Late</option><option value="1">1 - Very Late</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label" for="overall_rating">Overall Experience (1-5)</label>
                  <select class="select" id="overall_rating" name="overall_rating">
                    <option value="5">5 ★</option><option value="4">4 ★</option><option value="3">3 ★</option><option value="2">2 ★</option><option value="1">1 ★</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label" for="comment">Comment</label>
                  <textarea class="textarea" id="comment" name="comment" placeholder="Share your campus rental experience..."></textarea>
                </div>
                <button type="submit" class="btn btn-primary btn-full">Submit Verified Review</button>
              </form>
            </div>
          ` : has_reviewed ? '<div class="card"><div class="alert alert-success" style="margin-bottom:0;">You have already reviewed this completed rental.</div></div>' : ''}
        </aside>
      </div>
    `;

    mount.querySelectorAll('.owner-resp-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        setButtonLoading(btn, true, 'Updating...');
        try {
          const { data: r, error: rErr } = await supabase.rpc('respond_booking', {
            p_booking_id: Number(b.id),
            p_action: btn.dataset.action,
          });
          if (rErr) throw rErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) {
          showToast(err.message, 'error');
          setButtonLoading(btn, false);
        }
      });
    });

    const cancelBtn = document.getElementById('cancel-booking-btn');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', async () => {
        const reason = prompt('Reason for cancelling (optional):') || 'Cancelled by user';
        try {
          const { data: r, error: rErr } = await supabase.rpc('cancel_booking', {
            p_booking_id: Number(b.id),
            p_reason: reason,
          });
          if (rErr) throw rErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) { showToast(err.message, 'error'); }
      });
    }

    const genPickupBtn = document.getElementById('gen-pickup-otp-btn');
    if (genPickupBtn) {
      genPickupBtn.addEventListener('click', async () => {
        try {
          const { error: oErr } = await supabase.rpc('generate_handover_otp', {
            p_booking_id: Number(b.id),
            p_stage: 'pickup',
          });
          if (oErr) throw oErr;
          showToast('Pickup OTP generated.');
          initBookingDetails(user);
        } catch (err) { showToast(err.message, 'error'); }
      });
    }

    const genReturnBtn = document.getElementById('gen-return-otp-btn');
    if (genReturnBtn) {
      genReturnBtn.addEventListener('click', async () => {
        try {
          const { error: oErr } = await supabase.rpc('generate_handover_otp', {
            p_booking_id: Number(b.id),
            p_stage: 'return',
          });
          if (oErr) throw oErr;
          showToast('Return OTP generated.');
          initBookingDetails(user);
        } catch (err) { showToast(err.message, 'error'); }
      });
    }

    const pickupForm = document.getElementById('confirm-pickup-form');
    if (pickupForm) {
      pickupForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const file = pickupForm.condition_photo.files?.[0];
          const photoPath = file ? await uploadImageToBucket('condition-photos', user.auth_user_id, file) : null;
          const { data: r, error: pErr } = await supabase.rpc('confirm_pickup', {
            p_booking_id: Number(b.id),
            p_otp: pickupForm.otp.value.trim(),
            p_photo_path: photoPath,
          });
          if (pErr) throw pErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) { showToast(err.message, 'error'); }
      });
    }

    const returnForm = document.getElementById('confirm-return-form');
    if (returnForm) {
      returnForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const file = returnForm.condition_photo.files?.[0];
          const photoPath = file ? await uploadImageToBucket('condition-photos', user.auth_user_id, file) : null;
          const { data: r, error: retErr } = await supabase.rpc('confirm_return', {
            p_booking_id: Number(b.id),
            p_otp: returnForm.otp.value.trim(),
            p_condition_ok: returnForm.condition_ok.value === '1',
            p_return_notes: returnForm.return_notes.value.trim(),
            p_photo_path: photoPath,
          });
          if (retErr) throw retErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) { showToast(err.message, 'error'); }
      });
    }

    const extendForm = document.getElementById('extend-booking-form');
    if (extendForm) {
      extendForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const { data: r, error: exErr } = await supabase.rpc('extend_booking', {
            p_booking_id: Number(b.id),
            p_new_end_time: new Date(extendForm.new_end_time.value).toISOString(),
          });
          if (exErr) throw exErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) { showToast(err.message, 'error'); }
      });
    }

    const revForm = document.getElementById('review-form');
    if (revForm) {
      revForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const { data: r, error: revErr } = await supabase.rpc('submit_review', {
            p_booking_id: Number(b.id),
            p_item_quality: Number(revForm.item_quality_rating.value),
            p_behaviour: Number(revForm.behaviour_rating.value),
            p_timeliness: Number(revForm.timeliness_rating.value),
            p_overall: Number(revForm.overall_rating.value),
            p_comment: revForm.comment.value.trim(),
          });
          if (revErr) throw revErr;
          showToast(r.message);
          initBookingDetails(user);
        } catch (err) { showToast(err.message, 'error'); }
      });
    }

    const repBtn = document.getElementById('report-booking-btn');
    if (repBtn) {
      repBtn.addEventListener('click', async () => {
        const reason = prompt('Reason for reporting this booking:');
        if (!reason || reason.trim().length < 3) return;
        const details = prompt('Details:') || reason;
        try {
          const { error: repErr } = await supabase.from('reports').insert({
            reporter_id: user.id,
            target_type: 'booking',
            target_id: Number(b.id),
            reason: reason.trim(),
            details: details.trim(),
          });
          if (repErr) throw repErr;
          showToast('Report submitted. The campus admin will review it shortly.');
        } catch (err) { showToast(err.message, 'error'); }
      });
    }
  } catch (err) {
    mount.innerHTML = `<div class="error-state"><p>${escapeHtml(err.message)}</p></div>`;
  }
}
