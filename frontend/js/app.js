// RentManager — frontend logic

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const PAGE_META = {
  dashboard: { title: "Dashboard", subtitle: "Overview of your property performance" },
  rooms: { title: "Rooms", subtitle: "Manage units, rent and availability" },
  tenants: { title: "Tenants", subtitle: "Onboard tenants and keep their details in one place" },
  payments: { title: "Payments", subtitle: "Record collections and review payment history" },
  meter: { title: "Meter Readings", subtitle: "Manage electricity usage and billing" },
  documents: { title: "Documents", subtitle: "Access and organise documents for every tenant and room" },
};

const BADGE_VARIANT = {
  Occupied: "info",
  Vacant: "warning",
  Active: "success",
  Inactive: "danger",
  Rent: "info",
  Electricity: "warning",
  Advance: "success",
  Combined: "indigo",
};

let editingRoomId = null;
let editingTenantId = null;
let editingMeterId = null;
let roomCache = [];
let tenantCache = [];
let meterCache = [];

/* ---------- Helpers ---------- */

async function request(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "Something went wrong.");
  }
  return data;
}

function formatCurrency(value) {
  return "\u20B9" + Number(value || 0).toLocaleString("en-IN");
}

function formatMonth(value) {
  const match = /^(\d{4})-(\d{2})$/.exec(value || "");
  if (!match) return value || "-";
  return `${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
}

function formatDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
  if (!match) return value || "-";
  return `${match[3]} ${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function badgeClass(value) {
  return `badge--${BADGE_VARIANT[value] || "info"}`;
}

function toast(message, variant = "info") {
  let container = document.querySelector(".toasts");
  if (!container) {
    container = document.createElement("div");
    container.className = "toasts";
    document.body.appendChild(container);
  }

  const el = document.createElement("div");
  el.className = `toast toast--${variant}`;
  el.textContent = message;
  container.appendChild(el);

  setTimeout(() => {
    el.classList.add("toast--out");
    setTimeout(() => el.remove(), 300);
  }, 2800);
}

/* ---------- Navigation ---------- */

function showPage(page) {
  document.querySelectorAll(".page").forEach((section) => {
    section.classList.toggle("hidden", section.id !== page);
  });

  document.querySelectorAll(".nav__item").forEach((item) => {
    item.classList.toggle("is-active", item.dataset.page === page);
  });

  const meta = PAGE_META[page];
  if (meta) {
    document.getElementById("pageTitle").textContent = meta.title;
    document.getElementById("pageSubtitle").textContent = meta.subtitle;
  }

  if (page === "dashboard") loadDashboard();
  if (page === "rooms") loadRooms();
  if (page === "tenants") loadTenants();
  if (page === "payments") loadPayments();
  if (page === "meter") loadMeterReadings();
  if (page === "documents") loadDocumentsPage();
}

/* ---------- Dashboard ---------- */

async function loadDashboard() {
  try {
    const data = await request("/api/dashboard");

    document.getElementById("totalTenants").textContent = data.activeTenants;
    document.getElementById("totalRooms").textContent = data.totalRooms;
    document.getElementById("income").textContent = formatCurrency(data.totalCollected);
    document.getElementById("pending").textContent = formatCurrency(await calculatePendingRent());

    const total = Number(data.totalRooms) || 0;
    const occupied = Number(data.occupiedRooms) || 0;
    const percent = total ? Math.round((occupied / total) * 100) : 0;

    document.getElementById("occupancyFill").style.width = `${percent}%`;
    document.getElementById("occupancyPercent").textContent = `${percent}%`;
    document.getElementById("occupiedCount").textContent = occupied;
    document.getElementById("vacantCount").textContent = Number(data.vacantRooms) || 0;
  } catch (error) {
    toast(error.message, "error");
  }
}

async function calculatePendingRent() {
  const [tenants, payments] = await Promise.all([
    request("/api/tenants"),
    request("/api/payments"),
  ]);

  const currentMonth = new Date().toISOString().slice(0, 7);

  const rentDue = tenants
    .filter((tenant) => tenant.status === "Active")
    .reduce((sum, tenant) => sum + tenant.monthly_rent, 0);

  const rentCollected = payments
    .filter((payment) => payment.payment_type === "Rent" && payment.payment_month === currentMonth)
    .reduce((sum, payment) => sum + payment.amount, 0);

  return Math.max(rentDue - rentCollected, 0);
}

/* ---------- Rooms ---------- */

async function loadRooms() {
  try {
    const rooms = await request("/api/rooms");
    roomCache = rooms;
    const list = document.getElementById("roomList");

    list.innerHTML = rooms.length
      ? rooms
          .map(
            (room) => `
              <div class="row">
                <div class="row__main">
                  <span class="row__title">Room ${escapeHtml(room.room_number)}</span>
                  <span class="row__meta">${formatCurrency(room.monthly_rent)} / month</span>
                </div>
                <div class="row__side">
                  <span class="badge ${badgeClass(room.status)}">${escapeHtml(room.status)}</span>
                  <div class="row__actions">
                    <button type="button" class="btn btn--sm btn--soft" onclick="openRoomDocuments(${room.id})">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="width:14px;height:14px;"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
                      Files
                    </button>
                    <button type="button" class="btn btn--sm btn--soft" onclick="startRoomEdit(${room.id})">Edit</button>
                    <button type="button" class="btn btn--sm btn--danger" onclick="removeRoom(${room.id})">Remove</button>
                  </div>
                </div>
              </div>`
          )
          .join("")
      : '<p class="empty">No rooms added yet.</p>';

    const select = document.getElementById("tenantRoom");
    select.innerHTML = '<option value="">Select room</option>';
    rooms
      .filter((room) => room.status === "Vacant")
      .forEach((room) => {
        const option = document.createElement("option");
        option.value = room.id;
        option.textContent = `Room ${room.room_number}`;
        select.appendChild(option);
      });
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ---------- Tenants ---------- */

async function loadTenants() {
  try {
    const tenants = await request("/api/tenants");
    tenantCache = tenants;
    const list = document.getElementById("tenantList");

    list.innerHTML = tenants.length
      ? tenants
          .map(
            (tenant) => `
              <div class="row">
                <div class="row__main">
                  <span class="row__title">${escapeHtml(tenant.name)}</span>
                  <span class="row__meta">Room ${escapeHtml(tenant.room_number || "\u2014")} &middot; ${escapeHtml(tenant.phone || "No phone")}</span>
                </div>
                <div class="row__side">
                  <span class="row__amount">${formatCurrency(tenant.monthly_rent)}</span>
                  <span class="badge ${badgeClass(tenant.status)}">${escapeHtml(tenant.status)}</span>
                  <div class="row__actions">
                    <button type="button" class="btn btn--sm btn--soft" onclick="openTenantDocuments(${tenant.id})">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="width:14px;height:14px;"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
                      Files
                    </button>
                    <button type="button" class="btn btn--sm btn--soft" onclick="sendDueReminder(${tenant.id})">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 1 1-7.6-12.7 8.38 8.38 0 0 1 3.8.9L21 3z"/></svg>
                      Remind
                    </button>
                    <button type="button" class="btn btn--sm btn--soft" onclick="startTenantEdit(${tenant.id})">Edit</button>
                    <button type="button" class="btn btn--sm btn--danger" onclick="removeTenant(${tenant.id})">Remove</button>
                  </div>
                </div>
              </div>`
          )
          .join("")
      : '<p class="empty">No tenants added yet.</p>';

    const select = document.getElementById("paymentTenant");
    select.innerHTML = '<option value="">Select tenant</option>';
    tenants
      .filter((tenant) => tenant.status === "Active")
      .forEach((tenant) => {
        const option = document.createElement("option");
        option.value = tenant.id;
        option.textContent = tenant.room_number
          ? `${tenant.name} (Room ${tenant.room_number})`
          : tenant.name;
        select.appendChild(option);
      });

    // Also update meter tenant select
    const meterSelect = document.getElementById("meterTenant");
    if (meterSelect) {
      meterSelect.innerHTML = select.innerHTML;
    }
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ---------- WhatsApp Notifications ---------- */

function openWhatsApp(phone, message) {
  const cleanPhone = phone.replace(/\D/g, "");
  const url = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`;
  window.open(url, "_blank");
}

async function sendDueReminder(tenantId) {
  try {
    const result = await request(`/api/notifications/reminder/${tenantId}`, { method: "POST" });
    if (result.success) {
      toast(result.email_sent ? "Reminder sent on WhatsApp and emailed to you." : "Reminder sent on WhatsApp.", "success");
    } else if (result.code === "CONFIG_MISSING") {
      toast("API not configured. Opening WhatsApp Web...", "info");
      openWhatsApp(result.phone, result.message);
    } else if (result.code === "NO_PHONE") {
      if (result.email_sent) toast("Dues emailed to you. Tenant has no phone number.", "success");
      else toast("Tenant has no phone number.", "error");
    } else {
      toast(result.error || "Failed to send WhatsApp.", "error");
    }
  } catch (error) {
    toast(error.message, "error");
  }
}

async function sendBillWhatsApp(readingId) {
  try {
    const result = await request(`/api/notifications/bill/${readingId}`, { method: "POST" });
    if (result.success) {
      toast("Bill sent on WhatsApp.", "success");
    } else if (result.code === "CONFIG_MISSING") {
      toast("API not configured. Opening WhatsApp Web...", "info");
      openWhatsApp(result.phone, result.message);
    } else {
      toast(result.error || "Failed to send WhatsApp.", "error");
    }
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ---------- Meter Readings ---------- */

async function loadMeterReadings() {
  try {
    const readings = await request("/api/meter-readings");
    meterCache = readings;
    const list = document.getElementById("meterList");

    if (!readings.length) {
      list.innerHTML = '<p class="empty">No meter readings recorded yet.</p>';
      return;
    }

    list.innerHTML = readings
      .map((m) => `
        <div class="row">
          <div class="row__main">
            <span class="row__title">${escapeHtml(m.name)} (Room ${escapeHtml(m.room_number || "\u2014")})</span>
            <span class="row__meta">${formatMonth(m.reading_month)} &middot; ${m.previous_reading} \u2192 ${m.current_reading} (${m.units_consumed} units)</span>
          </div>
          <div class="row__side">
            <span class="row__amount">${formatCurrency(m.bill_amount)}</span>
            <div class="row__actions">
              <button type="button" class="btn btn--sm btn--soft" onclick="sendBillWhatsApp(${m.id})">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 1 1-7.6-12.7 8.38 8.38 0 0 1 3.8.9L21 3z"/></svg>
                WhatsApp
              </button>
              <button type="button" class="btn btn--sm btn--soft" onclick="startMeterEdit(${m.id})">Edit</button>
              <button type="button" class="btn btn--sm btn--danger" onclick="removeMeterReading(${m.id})">Remove</button>
            </div>
          </div>
        </div>`)
      .join("");
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ---------- Meter Edit/Remove ---------- */

function startMeterEdit(id) {
  const reading = meterCache.find(m => m.id === id);
  if (!reading) return;
  editingMeterId = id;
  document.getElementById("meterTenant").value = reading.tenant_id;
  document.getElementById("readingMonth").value = reading.reading_month;
  document.getElementById("currentReading").value = reading.current_reading;
  document.getElementById("ratePerUnit").value = reading.rate_per_unit;
  document.getElementById("meterFormTitle").textContent = "Edit meter reading";
  document.getElementById("meterSubmitLabel").textContent = "Save Changes";
  document.getElementById("meterCancelBtn").classList.remove("hidden");
  document.getElementById("meterForm").scrollIntoView({ behavior: 'smooth' });
}

function resetMeterForm() {
  editingMeterId = null;
  document.getElementById("meterForm").reset();
  document.getElementById("ratePerUnit").value = "10.00";
  document.getElementById("meterFormTitle").textContent = "Record Meter Reading";
  document.getElementById("meterSubmitLabel").textContent = "Save Reading";
  document.getElementById("meterCancelBtn").classList.add("hidden");
}

async function removeMeterReading(id) {
  if (!confirm("Are you sure you want to remove this meter reading?")) return;
  try {
    await request(`/api/meter-readings/${id}`, { method: "DELETE" });
    toast("Meter reading removed.", "success");
    loadMeterReadings();
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ---------- Payments ---------- */

async function loadPayments() {
  try {
    const payments = await request("/api/payments");
    const list = document.getElementById("paymentList");

    if (!payments.length) {
      list.innerHTML = '<p class="empty">No payments recorded yet.</p>';
      return;
    }

    list.innerHTML = payments
      .map((payment) => {
        const meta = [
          formatMonth(payment.payment_month),
          formatDate(payment.payment_date),
          payment.room_number ? `Room ${escapeHtml(payment.room_number)}` : null,
          payment.note ? escapeHtml(payment.note) : null,
        ]
          .filter(Boolean)
          .join(" &middot; ");

        return `
          <div class="row">
            <div class="row__main">
              <span class="row__title">${escapeHtml(payment.name)}</span>
              <span class="row__meta">${meta}</span>
            </div>
            <div class="row__side">
              <span class="row__amount">${formatCurrency(payment.amount)}</span>
              <span class="badge ${badgeClass(payment.payment_type)}">${escapeHtml(payment.payment_type)}</span>
              <div class="row__actions">
                <button type="button" class="btn btn--sm btn--danger" onclick="removePayment(${payment.id})">Remove</button>
              </div>
            </div>
          </div>`;
      })
      .join("");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function removePayment(id) {
  if (!confirm("Are you sure you want to delete this payment record? This action cannot be undone.")) return;
  try {
    await request(`/api/payments/${id}`, { method: "DELETE" });
    toast("Payment record deleted.", "success");
    loadPayments();
    loadDashboard();
  } catch (error) {
    toast(error.message, "error");
  }
}

function exportPaymentHistoryPdf() {
  const type = document.getElementById("exportType").value;
  toast("Preparing PDF report...", "info");
  window.location.href = `/api/reports/payments.pdf?type=${encodeURIComponent(type)}`;
}

/* ---------- Room Edit/Remove ---------- */

function startRoomEdit(id) {
  const room = roomCache.find(r => r.id === id);
  if (!room) return;
  editingRoomId = id;
  document.getElementById("roomNumber").value = room.room_number;
  document.getElementById("roomRent").value = room.monthly_rent;
  document.getElementById("roomFormTitle").textContent = "Edit room";
  document.getElementById("roomSubmitLabel").textContent = "Save Changes";
  document.getElementById("roomCancelBtn").classList.remove("hidden");
  document.getElementById("roomForm").scrollIntoView({ behavior: 'smooth' });
}

function resetRoomForm() {
  editingRoomId = null;
  document.getElementById("roomForm").reset();
  document.getElementById("roomFormTitle").textContent = "Add a room";
  document.getElementById("roomSubmitLabel").textContent = "Add Room";
  document.getElementById("roomCancelBtn").classList.add("hidden");
}

async function removeRoom(id) {
  if (!confirm("Are you sure you want to remove this room?")) return;
  try {
    await request(`/api/rooms/${id}`, { method: "DELETE" });
    toast("Room removed successfully.", "success");
    loadRooms();
    loadDashboard();
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ---------- Tenant Edit/Remove ---------- */

function startTenantEdit(id) {
  const tenant = tenantCache.find(t => t.id === id);
  if (!tenant) return;
  editingTenantId = id;
  document.getElementById("tenantName").value = tenant.name;
  document.getElementById("tenantPhone").value = tenant.phone;
  document.getElementById("tenantRoom").value = tenant.room_id || "";
  document.getElementById("tenantRent").value = tenant.monthly_rent;
  document.getElementById("tenantAdvance").value = tenant.advance_amount;
  document.getElementById("joiningDate").value = tenant.joining_date;
  document.getElementById("tenantFormTitle").textContent = "Edit tenant";
  document.getElementById("tenantSubmitLabel").textContent = "Save Changes";
  document.getElementById("tenantCancelBtn").classList.remove("hidden");
  document.getElementById("tenantForm").scrollIntoView({ behavior: 'smooth' });
}

function resetTenantForm() {
  editingTenantId = null;
  document.getElementById("tenantForm").reset();
  document.getElementById("tenantFormTitle").textContent = "Add a tenant";
  document.getElementById("tenantSubmitLabel").textContent = "Add Tenant";
  document.getElementById("tenantCancelBtn").classList.add("hidden");
}

async function removeTenant(id) {
  if (!confirm("Are you sure you want to remove this tenant? All history will be lost.")) return;
  try {
    await request(`/api/tenants/${id}`, { method: "DELETE" });
    toast("Tenant removed successfully.", "success");
    loadTenants();
    loadRooms();
    loadDashboard();
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ---------- Forms ---------- */

document.getElementById("roomForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload = {
    room_number: document.getElementById("roomNumber").value.trim(),
    monthly_rent: Number(document.getElementById("roomRent").value),
  };
  try {
    if (editingRoomId) {
      await request(`/api/rooms/${editingRoomId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      toast("Room updated successfully.", "success");
    } else {
      await request("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      toast("Room added successfully.", "success");
    }
    resetRoomForm();
    loadRooms();
    loadDashboard();
  } catch (error) {
    toast(error.message, "error");
  }
});

document.getElementById("roomCancelBtn").onclick = resetRoomForm;

document.getElementById("tenantForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload = {
    name: document.getElementById("tenantName").value.trim(),
    phone: document.getElementById("tenantPhone").value.trim(),
    room_id: Number(document.getElementById("tenantRoom").value),
    monthly_rent: Number(document.getElementById("tenantRent").value),
    advance_amount: Number(document.getElementById("tenantAdvance").value) || 0,
    joining_date: document.getElementById("joiningDate").value,
  };
  try {
    if (editingTenantId) {
      await request(`/api/tenants/${editingTenantId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      toast("Tenant updated successfully.", "success");
    } else {
      await request("/api/tenants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      toast("Tenant added successfully.", "success");
    }
    resetTenantForm();
    loadTenants();
    loadRooms();
    loadDashboard();
  } catch (error) {
    toast(error.message, "error");
  }
});

document.getElementById("tenantCancelBtn").onclick = resetTenantForm;

document.getElementById("paymentForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  
  const paymentType = document.getElementById("paymentType").value;
  const paymentMonth = document.getElementById("paymentMonth").value;
  
  if (paymentType !== "Advance" && !paymentMonth) {
    toast("Payment month is required for this payment type.", "error");
    return;
  }

  const payload = {
    tenant_id: Number(document.getElementById("paymentTenant").value),
    payment_type: paymentType,
    amount: Number(document.getElementById("paymentAmount").value),
    payment_date: document.getElementById("paymentDate").value,
    payment_month: paymentType === "Advance" ? "" : paymentMonth,
    note: document.getElementById("paymentNote").value.trim(),
    send_whatsapp: document.getElementById("sendWhatsAppPayment").checked,
  };
  try {
    const result = await request("/api/payments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    event.target.reset();
    toast("Payment recorded successfully.", "success");
    if (result.whatsapp_fallback) {
      toast("API not configured. Opening WhatsApp Web...", "info");
      openWhatsApp(result.whatsapp_fallback.phone, result.whatsapp_fallback.message);
    }
    loadPayments();
    loadDashboard();
  } catch (error) {
    toast(error.message, "error");
  }
});

document.getElementById("meterForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload = {
    tenant_id: Number(document.getElementById("meterTenant").value),
    reading_month: document.getElementById("readingMonth").value,
    current_reading: Number(document.getElementById("currentReading").value),
    rate_per_unit: Number(document.getElementById("ratePerUnit").value),
  };
  try {
    if (editingMeterId) {
      await request(`/api/meter-readings/${editingMeterId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      toast("Meter reading updated.", "success");
    } else {
      await request("/api/meter-readings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      toast("Meter reading saved.", "success");
    }
    resetMeterForm();
    loadMeterReadings();
  } catch (error) {
    toast(error.message, "error");
  }
});

document.getElementById("meterCancelBtn").onclick = resetMeterForm;

document.getElementById("paymentType").addEventListener("change", (e) => {
  const monthField = document.getElementById("paymentMonth").closest(".field");
  if (e.target.value === "Advance") {
    monthField.style.display = "none";
  } else {
    monthField.style.display = "flex";
  }
});

document.getElementById("exportPdfBtn").addEventListener("click", exportPaymentHistoryPdf);

/* ---------- Documents (folders + files) ---------- */

const DOC_ICON = {
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 12S5 5 12 5s10.5 7 10.5 7-3.5 7-10.5 7S1.5 12 1.5 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  replace: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M3 21v-5h5"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>',
};

const documentsState = {
  view: "modal",
  ownerType: null,
  ownerId: null,
  label: "",
  folderId: null,
  tree: [],
};

function docsView() {
  return documentsState.view === "page"
    ? { breadcrumb: "pageDocsBreadcrumb", body: "pageDocsBody" }
    : { breadcrumb: "docsBreadcrumb", body: "docsBody" };
}

let nameDialogCallback = null;
let replaceTargetId = null;

function openTenantDocuments(id) {
  const tenant = tenantCache.find((t) => t.id === id);
  const label = tenant
    ? `${tenant.name}${tenant.room_number ? ` (Room ${tenant.room_number})` : ""}`
    : "Tenant";
  openDocuments("tenant", id, label);
}

function openRoomDocuments(id) {
  const room = roomCache.find((r) => r.id === id);
  openDocuments("room", id, room ? `Room ${room.room_number}` : "Room");
}

function openDocuments(ownerType, ownerId, label) {
  documentsState.view = "modal";
  documentsState.ownerType = ownerType;
  documentsState.ownerId = ownerId;
  documentsState.label = label;
  documentsState.folderId = null;
  document.getElementById("docsTitle").textContent = `${label} \u2014 Documents`;
  document.getElementById("docsModal").classList.remove("hidden");
  document.getElementById("docsModal").setAttribute("aria-hidden", "false");
  loadDocuments();
}

function closeDocuments() {
  document.getElementById("docsModal").classList.add("hidden");
  document.getElementById("docsModal").setAttribute("aria-hidden", "true");
  documentsState.folderId = null;
  documentsState.tree = [];
}

async function loadDocuments() {
  const body = document.getElementById(docsView().body);
  try {
    const data = await request(
      `/api/documents/tree?owner_type=${documentsState.ownerType}&owner_id=${documentsState.ownerId}`
    );
    documentsState.tree = data.folders || [];
    renderBreadcrumb();
    renderDocuments();
  } catch (error) {
    body.innerHTML = `<p class="empty">${escapeHtml(error.message)}</p>`;
  }
}

function renderBreadcrumb() {
  const crumbs = ['<button type="button" class="crumb" onclick="openFolder(null)">All Folders</button>'];
  if (documentsState.folderId) {
    const folder = documentsState.tree.find((f) => f.id === documentsState.folderId);
    if (folder) {
      crumbs.push('<span class="crumb-sep">/</span>');
      crumbs.push(`<span class="crumb crumb--current">${escapeHtml(folder.name)}</span>`);
    } else {
      documentsState.folderId = null;
    }
  }
  document.getElementById(docsView().breadcrumb).innerHTML = crumbs.join("");
}

function renderDocuments() {
  const body = document.getElementById(docsView().body);

  if (!documentsState.tree.length) {
    body.innerHTML = `
      <div class="docs__empty">
        ${DOC_ICON.folder}
        <p>No folders yet. Create folders like <b>Rent Receipts</b> or <b>Agreements</b> to organise documents.</p>
      </div>`;
    return;
  }

  if (documentsState.folderId) {
    const folder = documentsState.tree.find((f) => f.id === documentsState.folderId);
    if (!folder) {
      documentsState.folderId = null;
      renderDocuments();
      return;
    }
    body.innerHTML = folder.files.length
      ? `<div class="docs__files">${folder.files.map(fileCard).join("")}</div>`
      : '<div class="docs__empty"><p>This folder is empty. Use <b>Upload File</b> to add PDFs or images.</p></div>';
    return;
  }

  body.innerHTML = `<div class="docs__folders">${documentsState.tree.map(folderCard).join("")}</div>`;
}

function folderCard(folder) {
  const count = folder.files.length;
  return `
    <div class="folder-card" onclick="openFolder(${folder.id})">
      <span class="folder-card__icon">${DOC_ICON.folder}</span>
      <div class="folder-card__body">
        <span class="folder-card__name" title="${escapeHtml(folder.name)}">${escapeHtml(folder.name)}</span>
        <span class="folder-card__meta">${count} file${count === 1 ? "" : "s"}</span>
      </div>
      <div class="folder-card__actions">
        <button type="button" class="icon-btn" title="Rename folder" onclick="event.stopPropagation(); renameFolder(${folder.id})">${DOC_ICON.edit}</button>
        <button type="button" class="icon-btn icon-btn--danger" title="Delete folder" onclick="event.stopPropagation(); deleteFolder(${folder.id})">${DOC_ICON.trash}</button>
      </div>
    </div>`;
}

function fileCard(file) {
  const isImage = /^image\//.test(file.mime_type);
  const thumb = isImage
    ? `<img class="file-card__thumb" src="/api/documents/${file.id}/view" alt="">`
    : `<span class="file-card__thumb file-card__thumb--doc">${DOC_ICON.file}</span>`;
  return `
    <div class="file-card">
      <div class="file-card__preview" title="Preview" onclick="previewDocument(${file.id})">${thumb}</div>
      <div class="file-card__main">
        <span class="file-card__name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span>
        <span class="file-card__meta">${formatBytes(file.file_size)} &middot; ${formatDate(String(file.created_at).slice(0, 10))}</span>
      </div>
      <div class="file-card__actions">
        <button type="button" class="icon-btn" title="Preview" onclick="previewDocument(${file.id})">${DOC_ICON.eye}</button>
        <button type="button" class="icon-btn" title="Download" onclick="downloadDocument(${file.id})">${DOC_ICON.download}</button>
        <button type="button" class="icon-btn" title="Rename" onclick="renameDocument(${file.id})">${DOC_ICON.edit}</button>
        <button type="button" class="icon-btn" title="Replace" onclick="replaceDocument(${file.id})">${DOC_ICON.replace}</button>
        <button type="button" class="icon-btn icon-btn--danger" title="Delete" onclick="deleteDocument(${file.id})">${DOC_ICON.trash}</button>
      </div>
    </div>`;
}

function openFolder(id) {
  documentsState.folderId = id;
  renderBreadcrumb();
  renderDocuments();
}

function findDocument(id) {
  for (const folder of documentsState.tree) {
    const match = folder.files.find((file) => file.id === id);
    if (match) return match;
  }
  return null;
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function isAllowedDocument(name) {
  return /\.(pdf|jpe?g|png)$/i.test(String(name || ""));
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read the selected file."));
    reader.readAsDataURL(file);
  });
}

function addFolder() {
  openNameDialog("New folder", "", async (name) => {
    try {
      await request("/api/folders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_type: documentsState.ownerType,
          owner_id: documentsState.ownerId,
          name,
        }),
      });
      toast("Folder created.", "success");
      loadDocuments();
    } catch (error) {
      toast(error.message, "error");
    }
  });
}

function renameFolder(id) {
  const folder = documentsState.tree.find((f) => f.id === id);
  if (!folder) return;
  openNameDialog("Rename folder", folder.name, async (name) => {
    try {
      await request(`/api/folders/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      toast("Folder renamed.", "success");
      loadDocuments();
    } catch (error) {
      toast(error.message, "error");
    }
  });
}

async function deleteFolder(id) {
  if (!confirm("Delete this folder and all of its files permanently?")) return;
  try {
    await request(`/api/folders/${id}`, { method: "DELETE" });
    if (documentsState.folderId === id) documentsState.folderId = null;
    toast("Folder deleted.", "success");
    loadDocuments();
  } catch (error) {
    toast(error.message, "error");
  }
}

function triggerUpload() {
  if (!documentsState.folderId) {
    toast("Open a folder first, then upload files into it.", "info");
    return;
  }
  const input = document.getElementById("docsFileInput");
  input.value = "";
  input.click();
}

async function handleUploadFiles(event) {
  const files = Array.from(event.target.files || []);
  event.target.value = "";
  if (!files.length) return;

  const folderId = documentsState.folderId;
  let uploaded = 0;
  let failed = 0;

  for (const file of files) {
    if (!isAllowedDocument(file.name)) {
      failed++;
      continue;
    }
    try {
      const data = await readFileAsDataUrl(file);
      await request("/api/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folder_id: folderId, name: file.name, data }),
      });
      uploaded++;
    } catch (error) {
      failed++;
    }
  }

  if (uploaded) toast(`${uploaded} file${uploaded === 1 ? "" : "s"} uploaded.`, "success");
  if (failed) toast(`${failed} file${failed === 1 ? "" : "s"} could not be uploaded.`, "error");
  loadDocuments();
}

function renameDocument(id) {
  const file = findDocument(id);
  if (!file) return;
  openNameDialog("Rename file", file.name.replace(/\.[^./\\]+$/, ""), async (name) => {
    try {
      await request(`/api/documents/${id}/rename`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      toast("File renamed.", "success");
      loadDocuments();
    } catch (error) {
      toast(error.message, "error");
    }
  });
}

function replaceDocument(id) {
  replaceTargetId = id;
  const input = document.getElementById("docsReplaceInput");
  input.value = "";
  input.click();
}

async function handleReplaceFile(event) {
  const file = (event.target.files || [])[0];
  event.target.value = "";
  const id = replaceTargetId;
  replaceTargetId = null;
  if (!file || !id) return;

  if (!isAllowedDocument(file.name)) {
    toast("Only PDF, JPG, JPEG and PNG files are allowed.", "error");
    return;
  }

  try {
    const data = await readFileAsDataUrl(file);
    await request(`/api/documents/${id}/replace`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data }),
    });
    toast("File replaced.", "success");
    loadDocuments();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function deleteDocument(id) {
  if (!confirm("Delete this file permanently?")) return;
  try {
    await request(`/api/documents/${id}`, { method: "DELETE" });
    toast("File deleted.", "success");
    loadDocuments();
  } catch (error) {
    toast(error.message, "error");
  }
}

function downloadDocument(id) {
  const link = document.createElement("a");
  link.href = `/api/documents/${id}/download`;
  link.download = "";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function previewDocument(id) {
  const file = findDocument(id);
  if (!file) return;
  const url = `/api/documents/${id}/view`;
  document.getElementById("previewTitle").textContent = file.name;
  document.getElementById("previewSubtitle").textContent =
    `${formatBytes(file.file_size)} \u00b7 ${formatDate(String(file.created_at).slice(0, 10))}`;
  document.getElementById("previewBody").innerHTML = /^image\//.test(file.mime_type)
    ? `<img src="${url}" alt="${escapeHtml(file.name)}">`
    : `<iframe src="${url}" title="${escapeHtml(file.name)}"></iframe>`;
  document.getElementById("previewModal").classList.remove("hidden");
  document.getElementById("previewModal").setAttribute("aria-hidden", "false");
}

function closePreview() {
  document.getElementById("previewModal").classList.add("hidden");
  document.getElementById("previewModal").setAttribute("aria-hidden", "true");
  document.getElementById("previewBody").innerHTML = "";
}

function openNameDialog(title, value, callback) {
  document.getElementById("nameModalTitle").textContent = title;
  const input = document.getElementById("nameModalInput");
  input.value = value || "";
  nameDialogCallback = callback;
  document.getElementById("nameModal").classList.remove("hidden");
  document.getElementById("nameModal").setAttribute("aria-hidden", "false");
  setTimeout(() => {
    input.focus();
    input.select();
  }, 40);
}

function closeNameDialog() {
  document.getElementById("nameModal").classList.add("hidden");
  document.getElementById("nameModal").setAttribute("aria-hidden", "true");
  nameDialogCallback = null;
}

function submitNameDialog() {
  const value = document.getElementById("nameModalInput").value.trim();
  if (!value) {
    toast("Please enter a name.", "error");
    return;
  }
  const callback = nameDialogCallback;
  closeNameDialog();
  if (callback) callback(value);
}

async function loadDocumentsPage() {
  try {
    const [tenants, rooms] = await Promise.all([request("/api/tenants"), request("/api/rooms")]);
    tenantCache = tenants;
    roomCache = rooms;

    const select = document.getElementById("docsOwnerSelect");
    const previous = select.value;
    const tenantOptions = tenants
      .map((t) => `<option value="tenant:${t.id}">${escapeHtml(t.name)}${t.room_number ? ` \u2014 Room ${escapeHtml(t.room_number)}` : ""}</option>`)
      .join("");
    const roomOptions = rooms
      .map((r) => `<option value="room:${r.id}">Room ${escapeHtml(r.room_number)}</option>`)
      .join("");

    select.innerHTML =
      '<option value="">Select tenant or room</option>' +
      (tenants.length ? `<optgroup label="Tenants">${tenantOptions}</optgroup>` : "") +
      (rooms.length ? `<optgroup label="Rooms">${roomOptions}</optgroup>` : "");

    if (previous && select.querySelector(`option[value="${previous}"]`)) {
      select.value = previous;
      onDocsOwnerChange();
    } else {
      select.value = "";
      document.getElementById("documentsPanel").style.display = "none";
      if (documentsState.view === "page") {
        documentsState.view = "modal";
        documentsState.ownerType = null;
      }
    }
  } catch (error) {
    toast(error.message, "error");
  }
}

function onDocsOwnerChange() {
  const value = document.getElementById("docsOwnerSelect").value;
  const panel = document.getElementById("documentsPanel");

  if (!value) {
    panel.style.display = "none";
    if (documentsState.view === "page") {
      documentsState.view = "modal";
      documentsState.ownerType = null;
    }
    return;
  }

  const [ownerType, rawId] = value.split(":");
  const ownerId = Number(rawId);
  let label = "Documents";

  if (ownerType === "tenant") {
    const tenant = tenantCache.find((t) => t.id === ownerId);
    label = tenant
      ? `${tenant.name}${tenant.room_number ? ` (Room ${tenant.room_number})` : ""}`
      : "Tenant";
  } else {
    const room = roomCache.find((r) => r.id === ownerId);
    label = room ? `Room ${room.room_number}` : "Room";
  }

  documentsState.view = "page";
  documentsState.ownerType = ownerType;
  documentsState.ownerId = ownerId;
  documentsState.label = label;
  documentsState.folderId = null;

  document.getElementById("pageDocsTitle").textContent = `${label} \u2014 Documents`;
  document.getElementById("pageDocsSubtitle").textContent = "Create folders and keep every document organised.";
  panel.style.display = "";
  loadDocuments();
}

document.getElementById("docsAddFolderBtn").addEventListener("click", addFolder);
document.getElementById("docsUploadBtn").addEventListener("click", triggerUpload);
document.getElementById("docsFileInput").addEventListener("change", handleUploadFiles);
document.getElementById("docsReplaceInput").addEventListener("change", handleReplaceFile);
document.getElementById("pageDocsAddFolderBtn").addEventListener("click", addFolder);
document.getElementById("pageDocsUploadBtn").addEventListener("click", triggerUpload);
document.getElementById("docsOwnerSelect").addEventListener("change", onDocsOwnerChange);
document.getElementById("nameModalInput").addEventListener("keydown", (event) => {
  if (event.key === "Enter") submitNameDialog();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  closeNameDialog();
  closePreview();
});

/* ---------- Auth (owner email gate) ---------- */

function isLoggedIn() {
  try {
    return localStorage.getItem("rentManagerAuth") === "1";
  } catch (error) {
    return false;
  }
}

function showLogin() {
  document.documentElement.classList.add("auth-locked");
  document.documentElement.classList.remove("auth-ok");
  document.getElementById("loginScreen").classList.add("is-active");
  document.getElementById("createScreen").classList.remove("is-active");
  const input = document.getElementById("loginEmail");
  if (input) setTimeout(() => input.focus(), 60);
}

function showCreate() {
  document.documentElement.classList.add("auth-locked");
  document.documentElement.classList.remove("auth-ok");
  document.getElementById("createScreen").classList.add("is-active");
  document.getElementById("loginScreen").classList.remove("is-active");
  const input = document.getElementById("createEmail");
  if (input) setTimeout(() => input.focus(), 60);
}

function showApp() {
  document.documentElement.classList.remove("auth-locked");
  document.documentElement.classList.add("auth-ok");
}

function completeSignIn(email) {
  try {
    localStorage.setItem("rentManagerAuth", "1");
    localStorage.setItem("rentManagerEmail", email);
  } catch (error) {}
  showApp();
  loadDashboard();
}

async function loadAuthState() {
  try {
    const status = await request("/api/auth/status");
    if (status.configured) {
      const emailInput = document.getElementById("loginEmail");
      if (status.email && !emailInput.value) emailInput.value = status.email;
      showLogin();
    } else {
      const emailInput = document.getElementById("createEmail");
      if (status.main_email && !emailInput.value) emailInput.value = status.main_email;
      showCreate();
    }
  } catch (error) {
    showLogin();
  }
}

async function handleLogin(event) {
  event.preventDefault();
  const email = document.getElementById("loginEmail").value.trim();
  const password = document.getElementById("loginPassword").value;
  const errorBox = document.getElementById("loginError");
  const button = document.getElementById("loginSubmitBtn");

  errorBox.classList.add("hidden");
  errorBox.textContent = "";
  button.disabled = true;

  try {
    const result = await request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    completeSignIn(result.email || email);
    toast("Welcome back.", "success");
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.classList.remove("hidden");
  } finally {
    button.disabled = false;
  }
}

async function handleCreate(event) {
  event.preventDefault();
  const email = document.getElementById("createEmail").value.trim();
  const password = document.getElementById("createPassword").value;
  const confirm = document.getElementById("createConfirm").value;
  const errorBox = document.getElementById("createError");
  const button = document.getElementById("createSubmitBtn");

  errorBox.classList.add("hidden");
  errorBox.textContent = "";

  if (password !== confirm) {
    errorBox.textContent = "Passwords do not match.";
    errorBox.classList.remove("hidden");
    return;
  }

  button.disabled = true;
  try {
    const result = await request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    completeSignIn(result.email || email);
    toast("Account created. You are now signed in.", "success");
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.classList.remove("hidden");
  } finally {
    button.disabled = false;
  }
}

function logout() {
  try {
    localStorage.removeItem("rentManagerAuth");
    localStorage.removeItem("rentManagerEmail");
  } catch (error) {}

  const password = document.getElementById("loginPassword");
  if (password) password.value = "";
  const loginError = document.getElementById("loginError");
  if (loginError) loginError.classList.add("hidden");

  showLogin();
}

/* ---------- Init ---------- */

function initVisualFilters() {
  const brightness = document.getElementById('brightnessRange');
  const contrast = document.getElementById('contrastRange');
  const saturation = document.getElementById('saturationRange');
  const themeToggle = document.getElementById('themeToggle');
  const muteClick = document.getElementById('muteClick');
  const playMusic = document.getElementById('playMusic');
  const musicVol = document.getElementById('musicVolume');
  const soundVol = document.getElementById('soundVolume');
  const filterToggle = document.querySelector('.filter-toggle');
  const filterMenu = document.querySelector('.filter-menu');
  const body = document.body;

  let audioCtx;
  let musicSource;
  let bgMusic = new Audio();
  bgMusic.loop = true;
  bgMusic.src = "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3"; 
  
  let isMusicPlaying = false;

  const updateFilters = () => {
    body.style.setProperty('--brightness', `${brightness.value}%`);
    body.style.setProperty('--contrast', `${contrast.value}%`);
    body.style.setProperty('--saturation', `${saturation.value}%`);
    
    bgMusic.volume = musicVol.value / 100;
    
    localStorage.setItem('rentManagerFilters', JSON.stringify({
      brightness: brightness.value,
      contrast: contrast.value,
      saturation: saturation.value,
      isNight: body.classList.contains('night-mode'),
      isMuted: muteClick.checked,
      isMusic: playMusic.checked,
      musicVolume: musicVol.value,
      soundVolume: soundVol.value
    }));
  };

  [brightness, contrast, saturation, musicVol, soundVol].forEach(el => {
    el.addEventListener('input', updateFilters);
  });

  // Toggle Settings Menu on Click
  filterToggle.addEventListener('click', (e) => {
    e.stopPropagation();
    filterMenu.classList.toggle('is-open');
  });

  // Close Settings Menu when clicking outside
  document.addEventListener('click', (e) => {
    if (!filterMenu.contains(e.target) && !filterToggle.contains(e.target)) {
      filterMenu.classList.remove('is-open');
    }
  });

  themeToggle.addEventListener('click', () => {
    const isNight = body.classList.toggle('night-mode');
    document.getElementById('themeIcon').textContent = isNight ? '☀️' : '🌙';
    document.getElementById('themeText').textContent = isNight ? 'Day Mode' : 'Night Mode';
    
    if (isNight) {
      body.style.setProperty('--glass', 'rgba(15, 23, 42, 0.8)');
      body.style.setProperty('--surface', 'rgba(15, 23, 42, 0.95)');
      body.style.setProperty('--text', '#f8fafc');
      body.style.setProperty('--muted', '#94a3b8');
      body.style.setProperty('--border', 'rgba(255, 255, 255, 0.1)');
    } else {
      body.style.setProperty('--glass', 'rgba(255, 255, 255, 0.75)');
      body.style.setProperty('--surface', 'rgba(255, 255, 255, 0.95)');
      body.style.setProperty('--text', '#0f172a');
      body.style.setProperty('--muted', '#64748b');
      body.style.setProperty('--border', 'rgba(230, 234, 241, 0.5)');
    }
    updateFilters();
  });

  const startAudio = () => {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
  };

  muteClick.addEventListener('change', updateFilters);

  playMusic.addEventListener('change', async () => {
    startAudio();
    if (playMusic.checked) {
      bgMusic.play().catch(e => console.log("Audio play blocked by browser."));
    } else {
      bgMusic.pause();
    }
    updateFilters();
  });

  // Load saved settings
  const saved = JSON.parse(localStorage.getItem('rentManagerFilters'));
  if (saved) {
    brightness.value = saved.brightness;
    contrast.value = saved.contrast;
    saturation.value = saved.saturation;
    musicVol.value = saved.musicVolume || 20;
    soundVol.value = saved.soundVolume || 50;
    if (saved.isNight) themeToggle.click();
    if (saved.isMuted) muteClick.checked = true;
    if (saved.isMusic) {
      playMusic.checked = true;
      document.addEventListener('click', () => {
        startAudio();
        bgMusic.play().catch(e => {});
      }, { once: true });
    }
    updateFilters();
  }
}

function initClickFeedback() {
  let audioCtx;

  function playClickSound() {
    if (document.getElementById('muteClick').checked) return;
    const volume = document.getElementById('soundVolume').value / 100;
    
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();

    const oscillator = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();

    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(800, audioCtx.currentTime);
    oscillator.frequency.exponentialRampToValueAtTime(100, audioCtx.currentTime + 0.1);

    gainNode.gain.setValueAtTime(volume * 0.2, audioCtx.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.1);

    oscillator.connect(gainNode);
    gainNode.connect(audioCtx.destination);

    oscillator.start();
    oscillator.stop(audioCtx.currentTime + 0.1);
  }

  document.addEventListener('mousedown', e => {
    const button = e.target.closest('button, .nav__item, .stat, .btn');
    if (!button) return;

    playClickSound();

    // Ripple
    const rect = button.getBoundingClientRect();
    const ripple = document.createElement('span');
    ripple.className = 'ripple';
    
    const size = Math.max(rect.width, rect.height);
    ripple.style.width = ripple.style.height = `${size}px`;
    
    const x = e.clientX - rect.left - size / 2;
    const y = e.clientY - rect.top - size / 2;
    
    ripple.style.left = `${x}px`;
    ripple.style.top = `${y}px`;
    
    button.appendChild(ripple);
    setTimeout(() => ripple.remove(), 600);

    // Simple press feedback
    button.style.transform = 'scale(0.96)';
    setTimeout(() => {
      button.style.transform = '';
    }, 100);
  });
}

document.addEventListener("DOMContentLoaded", () => {
  initVisualFilters();
  initClickFeedback();

  document.getElementById("loginForm").addEventListener("submit", handleLogin);
  document.getElementById("createForm").addEventListener("submit", handleCreate);
  document.getElementById("toCreateBtn").addEventListener("click", showCreate);
  document.getElementById("toLoginBtn").addEventListener("click", showLogin);

  if (isLoggedIn()) {
    showApp();
    loadDashboard();
  } else {
    loadAuthState();
  }
});
