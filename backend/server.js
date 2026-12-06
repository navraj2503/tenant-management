
const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const Database = require("better-sqlite3");
const PDFDocument = require("pdfkit");
const nodemailer = require("nodemailer");

require("dotenv").config({ path: path.join(__dirname, ".env") });

const app = express();
const PORT = process.env.PORT || 3000;

// WhatsApp Helper
async function sendWhatsApp(to, templateName, components = []) {
  const { WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_GRAPH_VERSION } = process.env;
  
  const isPlaceholder = (val) => !val || val.includes("your_") || val === "";
  
  if (isPlaceholder(WHATSAPP_TOKEN) || isPlaceholder(WHATSAPP_PHONE_NUMBER_ID)) {
    return { success: false, error: "WhatsApp API not configured", code: "CONFIG_MISSING" };
  }

  const url = `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION || 'v21.0'}/${WHATSAPP_PHONE_NUMBER_ID}/messages`;
  
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: to.startsWith('+') ? to.substring(1) : to,
        type: "template",
        template: {
          name: templateName,
          language: { code: process.env.WHATSAPP_LANGUAGE || "en" },
          components: components
        }
      })
    });

    const result = await response.json();
    return { success: response.ok, data: result };
  } catch (error) {
    console.error("WhatsApp Send Error:", error);
    return { success: false, error: error.message };
  }
}

// Storage root — override with DATA_DIR on hosts that mount a persistent disk
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
fs.mkdirSync(DATA_DIR, { recursive: true });

// Database
const db = new Database(path.join(DATA_DIR, "rentals.db"));

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

// Middleware
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

// Serve website
app.use(express.static(path.join(__dirname, "..", "frontend")));

// Create database tables
db.exec(`
  CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_number TEXT NOT NULL UNIQUE,
    monthly_rent REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'Vacant'
  );

  CREATE TABLE IF NOT EXISTS tenants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT,
    room_id INTEGER,
    monthly_rent REAL NOT NULL DEFAULT 0,
    advance_amount REAL NOT NULL DEFAULT 0,
    joining_date TEXT,
    status TEXT NOT NULL DEFAULT 'Active',
    FOREIGN KEY (room_id) REFERENCES rooms(id)
  );

  CREATE TABLE IF NOT EXISTS monthly_dues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL,
    payment_month TEXT NOT NULL,
    rent_due REAL NOT NULL DEFAULT 0,
    electricity_due REAL NOT NULL DEFAULT 0,
    UNIQUE(tenant_id, payment_month),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  );

  CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL,
    payment_type TEXT NOT NULL,
    amount REAL NOT NULL,
    payment_date TEXT NOT NULL,
    payment_month TEXT,
    note TEXT,
    source TEXT DEFAULT 'Manual',
    external_ref TEXT,
    verified INTEGER NOT NULL DEFAULT 1,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  );

  CREATE UNIQUE INDEX IF NOT EXISTS
    unique_external_payment
  ON payments(source, external_ref)
  WHERE external_ref IS NOT NULL;

  CREATE TABLE IF NOT EXISTS bank_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bank_reference TEXT,
    transaction_date TEXT NOT NULL,
    description TEXT,
    amount REAL NOT NULL,
    fingerprint TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'Pending',
    tenant_id INTEGER,
    imported_at TEXT NOT NULL,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  );

  CREATE TABLE IF NOT EXISTS meter_readings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL,
    reading_month TEXT NOT NULL,
    previous_reading REAL NOT NULL,
    current_reading REAL NOT NULL,
    units_consumed REAL NOT NULL,
    rate_per_unit REAL NOT NULL,
    bill_amount REAL NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(tenant_id, reading_month),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  );

  CREATE TABLE IF NOT EXISTS notification_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL,
    notification_type TEXT NOT NULL,
    payment_month TEXT NOT NULL,
    scheduled_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'Pending',
    external_message_id TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(tenant_id, notification_type, payment_month, scheduled_date),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  );

  CREATE TABLE IF NOT EXISTS document_folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_type TEXT NOT NULL,
    owner_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(owner_type, owner_id, name)
  );

  CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    folder_id INTEGER NOT NULL,
    owner_type TEXT NOT NULL,
    owner_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (folder_id) REFERENCES document_folders(id)
  );

  CREATE TABLE IF NOT EXISTS owner_account (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

// Health check
app.get("/api/status", (req, res) => {
  res.json({
    success: true,
    message: "Rental Management System is running",
    database: "Connected"
  });
});

// Dashboard summary
app.get("/api/dashboard", (req, res) => {
  const rooms = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN status = 'Occupied' THEN 1 ELSE 0 END) AS occupied
    FROM rooms
  `).get();

  const tenants = db.prepare(`
    SELECT COUNT(*) AS total
    FROM tenants
    WHERE status = 'Active'
  `).get();

  const payments = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) AS collected
    FROM payments
    WHERE verified = 1
  `).get();

  res.json({
    totalRooms: rooms.total,
    occupiedRooms: rooms.occupied || 0,
    vacantRooms: rooms.total - (rooms.occupied || 0),
    activeTenants: tenants.total,
    totalCollected: payments.collected
  });
});

// Get rooms
app.get("/api/rooms", (req, res) => {
  res.json(db.prepare(`
    SELECT * FROM rooms ORDER BY room_number
  `).all());
});

// Add room
app.post("/api/rooms", (req, res) => {
  const { room_number, monthly_rent } = req.body;

  if (!room_number || !Number.isFinite(monthly_rent) || monthly_rent < 0) {
    return res.status(400).json({ error: "Invalid room information." });
  }

  try {
    const result = db.prepare(`
      INSERT INTO rooms (room_number, monthly_rent)
      VALUES (?, ?)
    `).run(room_number.trim(), monthly_rent);

    res.json({ success: true, id: result.lastInsertRowid });
  } catch (error) {
    res.status(400).json({ error: "Room number already exists." });
  }
});

// Update room
app.put("/api/rooms/:id", (req, res) => {
  const roomId = Number(req.params.id);
  const { room_number, monthly_rent, status } = req.body;

  if (!Number.isInteger(roomId) || !room_number || !Number.isFinite(monthly_rent) || monthly_rent < 0) {
    return res.status(400).json({ error: "Invalid room information." });
  }

  try {
    db.prepare(`
      UPDATE rooms SET room_number = ?, monthly_rent = ?, status = ? WHERE id = ?
    `).run(room_number.trim(), monthly_rent, status || 'Vacant', roomId);
    res.json({ success: true });
  } catch (error) {
    res.status(400).json({ error: "Room number already exists or invalid update." });
  }
});

// Delete room
app.delete("/api/rooms/:id", (req, res) => {
  const roomId = Number(req.params.id);
  const room = db.prepare("SELECT * FROM rooms WHERE id = ?").get(roomId);

  if (!room) return res.status(404).json({ error: "Room not found." });
  if (room.status === "Occupied") {
    return res.status(400).json({ error: "Cannot delete an occupied room. Remove the tenant first." });
  }

  db.prepare("DELETE FROM rooms WHERE id = ?").run(roomId);
  deleteDocumentsForOwner("room", roomId);
  res.json({ success: true });
});

// Get tenants
app.get("/api/tenants", (req, res) => {
  res.json(db.prepare(`
    SELECT t.*, r.room_number
    FROM tenants t
    LEFT JOIN rooms r ON r.id = t.room_id
    ORDER BY t.id DESC
  `).all());
});

// Add tenant
app.post("/api/tenants", (req, res) => {
  const {
    name, phone, room_id, monthly_rent,
    advance_amount, joining_date
  } = req.body;

  if (
    !name ||
    !Number.isInteger(Number(room_id)) ||
    !Number.isFinite(monthly_rent) ||
    monthly_rent < 0 ||
    !Number.isFinite(advance_amount) ||
    advance_amount < 0
  ) {
    return res.status(400).json({ error: "Invalid tenant information." });
  }

  const room = db.prepare(`
    SELECT * FROM rooms WHERE id = ? AND status = 'Vacant'
  `).get(room_id);

  if (!room) {
    return res.status(400).json({ error: "Room is not available." });
  }

  const transaction = db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO tenants
      (name, phone, room_id, monthly_rent, advance_amount, joining_date)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      name.trim(),
      phone || "",
      room_id,
      monthly_rent,
      advance_amount,
      joining_date || null
    );

    db.prepare(`
      UPDATE rooms SET status = 'Occupied' WHERE id = ?
    `).run(room_id);

    return result.lastInsertRowid;
  });

  try {
    const id = transaction();
    res.json({ success: true, id });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// Update tenant
app.put("/api/tenants/:id", (req, res) => {
  const tenantId = Number(req.params.id);
  const { name, phone, room_id, monthly_rent, advance_amount, joining_date, status } = req.body;

  if (!Number.isInteger(tenantId) || !name || !Number.isInteger(Number(room_id))) {
    return res.status(400).json({ error: "Invalid tenant information." });
  }

  const existing = db.prepare("SELECT * FROM tenants WHERE id = ?").get(tenantId);
  if (!existing) return res.status(404).json({ error: "Tenant not found." });

  const newRoomId = Number(room_id);
  const transaction = db.transaction(() => {
    db.prepare(`
      UPDATE tenants SET name = ?, phone = ?, room_id = ?, monthly_rent = ?, 
      advance_amount = ?, joining_date = ?, status = ? WHERE id = ?
    `).run(name.trim(), phone || "", newRoomId, monthly_rent, advance_amount, joining_date, status || 'Active', tenantId);

    if (newRoomId !== existing.room_id) {
      if (existing.room_id) db.prepare("UPDATE rooms SET status = 'Vacant' WHERE id = ?").run(existing.room_id);
      db.prepare("UPDATE rooms SET status = 'Occupied' WHERE id = ?").run(newRoomId);
    }
  });

  try {
    transaction();
    res.json({ success: true });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// Delete tenant
app.delete("/api/tenants/:id", (req, res) => {
  const tenantId = Number(req.params.id);
  const tenant = db.prepare("SELECT * FROM tenants WHERE id = ?").get(tenantId);
  if (!tenant) return res.status(404).json({ error: "Tenant not found." });

  const transaction = db.transaction(() => {
    db.prepare("DELETE FROM payments WHERE tenant_id = ?").run(tenantId);
    db.prepare("DELETE FROM monthly_dues WHERE tenant_id = ?").run(tenantId);
    db.prepare("DELETE FROM meter_readings WHERE tenant_id = ?").run(tenantId);
    db.prepare("DELETE FROM notification_logs WHERE tenant_id = ?").run(tenantId);
    deleteDocumentsForOwner("tenant", tenantId);
    db.prepare("DELETE FROM tenants WHERE id = ?").run(tenantId);
    if (tenant.room_id) db.prepare("UPDATE rooms SET status = 'Vacant' WHERE id = ?").run(tenant.room_id);
  });

  try {
    transaction();
    res.json({ success: true });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// Get meter readings
app.get("/api/meter-readings", (req, res) => {
  res.json(db.prepare(`
    SELECT m.*, t.name, r.room_number
    FROM meter_readings m
    JOIN tenants t ON t.id = m.tenant_id
    LEFT JOIN rooms r ON r.id = t.room_id
    ORDER BY m.reading_month DESC, m.id DESC
  `).all());
});

// Add meter reading
app.post("/api/meter-readings", (req, res) => {
  const { tenant_id, reading_month, current_reading, rate_per_unit } = req.body;

  if (!tenant_id || !reading_month || !current_reading || !rate_per_unit) {
    return res.status(400).json({ error: "Missing required fields" });
  }

  // Get previous reading
  const lastReading = db.prepare(`
    SELECT current_reading FROM meter_readings 
    WHERE tenant_id = ? ORDER BY reading_month DESC LIMIT 1
  `).get(tenant_id);

  const previous_reading = lastReading ? lastReading.current_reading : 0;
  const units_consumed = Math.max(0, current_reading - previous_reading);
  const bill_amount = units_consumed * rate_per_unit;

  try {
    const result = db.prepare(`
      INSERT INTO meter_readings 
      (tenant_id, reading_month, previous_reading, current_reading, units_consumed, rate_per_unit, bill_amount, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tenant_id, reading_month, previous_reading, current_reading, units_consumed, rate_per_unit, bill_amount, new Date().toISOString());

    res.json({ success: true, id: result.lastInsertRowid, bill_amount });
  } catch (error) {
    res.status(400).json({ error: "Reading for this month already exists or invalid data." });
  }
});

// Update meter reading
app.put("/api/meter-readings/:id", (req, res) => {
  const readingId = Number(req.params.id);
  const { tenant_id, reading_month, current_reading, rate_per_unit } = req.body;

  if (!Number.isInteger(readingId) || !tenant_id || !reading_month || !current_reading || !rate_per_unit) {
    return res.status(400).json({ error: "Invalid reading information." });
  }

  // Get previous reading (simplified - just use the one stored in the row or recalculate if needed)
  const existing = db.prepare("SELECT * FROM meter_readings WHERE id = ?").get(readingId);
  if (!existing) return res.status(404).json({ error: "Reading not found." });

  const units_consumed = Math.max(0, current_reading - existing.previous_reading);
  const bill_amount = units_consumed * rate_per_unit;

  try {
    db.prepare(`
      UPDATE meter_readings 
      SET tenant_id = ?, reading_month = ?, current_reading = ?, units_consumed = ?, rate_per_unit = ?, bill_amount = ?
      WHERE id = ?
    `).run(tenant_id, reading_month, current_reading, units_consumed, rate_per_unit, bill_amount, readingId);
    res.json({ success: true, bill_amount });
  } catch (error) {
    res.status(400).json({ error: "Update failed. Reading for this month might already exist." });
  }
});

// Delete meter reading
app.delete("/api/meter-readings/:id", (req, res) => {
  const readingId = Number(req.params.id);
  if (!Number.isInteger(readingId)) return res.status(400).json({ error: "Invalid ID." });

  try {
    const result = db.prepare("DELETE FROM meter_readings WHERE id = ?").run(readingId);
    if (result.changes === 0) return res.status(404).json({ error: "Reading not found." });
    res.json({ success: true });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// Send WhatsApp Bill
app.post("/api/notifications/bill/:readingId", async (req, res) => {
  const reading = db.prepare(`
    SELECT m.*, t.name, t.phone, r.room_number
    FROM meter_readings m
    JOIN tenants t ON t.id = m.tenant_id
    LEFT JOIN rooms r ON r.id = t.room_id
    WHERE m.id = ?
  `).get(req.params.readingId);

  if (!reading || !reading.phone) return res.status(404).json({ error: "Reading or tenant phone not found" });

  const message = `Hello ${reading.name}, your electricity bill for ${reading.reading_month} is ₹${reading.bill_amount.toFixed(2)}. Units consumed: ${reading.units_consumed}.`;

  const components = [
    {
      type: "body",
      parameters: [
        { type: "text", text: reading.name },
        { type: "text", text: reading.reading_month },
        { type: "text", text: reading.units_consumed.toString() },
        { type: "text", text: reading.bill_amount.toFixed(2) }
      ]
    }
  ];

  const result = await sendWhatsApp(reading.phone, "electricity_bill", components);
  if (result.code === "CONFIG_MISSING") {
    return res.status(200).json({ ...result, phone: reading.phone, message });
  }
  res.json(result);
});

// Record a manual payment
app.post("/api/payments", async (req, res) => {
  const {
    tenant_id, payment_type, amount,
    payment_date, payment_month, note,
    send_whatsapp // New optional flag
  } = req.body;

  const isMonthRequired = payment_type !== "Advance";

  if (
    !Number.isInteger(Number(tenant_id)) ||
    !["Rent", "Electricity", "Advance", "Combined"].includes(payment_type) ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    (isMonthRequired && !/^\d{4}-\d{2}$/.test(payment_month || "")) ||
    !payment_date
  ) {
    return res.status(400).json({ error: "Invalid payment information." });
  }

  const tenant = db.prepare(`
    SELECT t.*, r.room_number
    FROM tenants t
    LEFT JOIN rooms r ON r.id = t.room_id
    WHERE t.id = ? AND t.status = 'Active'
  `).get(tenant_id);

  if (!tenant) {
    return res.status(404).json({ error: "Active tenant not found." });
  }

  const result = db.prepare(`
    INSERT INTO payments
    (tenant_id, payment_type, amount, payment_date, payment_month, note)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    tenant_id,
    payment_type,
    amount,
    payment_date,
    payment_month || "",
    note || ""
  );

  // Email the owner that a payment (incl. advance) was received
  const paymentEmail = buildPaymentEmail(tenant, { payment_type, amount, payment_date, payment_month, note });
  sendOwnerEmail(paymentEmail.subject, paymentEmail.html).catch(() => {});

  if (send_whatsapp && tenant.phone) {
    let message;
    let templateComponents;

    if (payment_type === "Advance") {
      message = `Hi ${tenant.name}, we have received your Advance payment of ₹${amount.toFixed(2)} on ${payment_date}. Thank you!`;
      templateComponents = [
        {
          type: "body",
          parameters: [
            { type: "text", text: tenant.name },
            { type: "text", text: "Advance" },
            { type: "text", text: amount.toFixed(2) },
            { type: "text", text: payment_date }
          ]
        }
      ];
    } else {
      message = `Hi ${tenant.name}, we have received your ${payment_type} payment of ₹${amount.toFixed(2)} for ${payment_month}. Thank you!`;
      templateComponents = [
        {
          type: "body",
          parameters: [
            { type: "text", text: tenant.name },
            { type: "text", text: payment_type },
            { type: "text", text: amount.toFixed(2) },
            { type: "text", text: payment_month }
          ]
        }
      ];
    }

    const waResult = await sendWhatsApp(tenant.phone, process.env.WHATSAPP_PAYMENT_TEMPLATE || "payment_received", templateComponents);
    if (waResult.code === "CONFIG_MISSING") {
      return res.json({ success: true, id: result.lastInsertRowid, whatsapp_fallback: { phone: tenant.phone, message } });
    }
  }

  res.json({ success: true, id: result.lastInsertRowid });
});

// Send WhatsApp Due Reminder
app.post("/api/notifications/reminder/:tenantId", async (req, res) => {
  const tenant = db.prepare(`
    SELECT t.*, r.room_number 
    FROM tenants t 
    LEFT JOIN rooms r ON r.id = t.room_id 
    WHERE t.id = ?
  `).get(req.params.tenantId);

  if (!tenant) return res.status(404).json({ error: "Tenant phone not found" });

  const message = `Hi ${tenant.name}, this is a friendly reminder that your rent of ₹${tenant.monthly_rent.toFixed(2)} for Room ${tenant.room_number || ''} is due. Please settle it at your earliest convenience.`;

  // Email the owner that this tenant's rent is due
  const emailResult = await sendOwnerEmail(
    `Rent due — ${tenant.name}${tenant.room_number ? ` (Room ${tenant.room_number})` : ""}`,
    emailWrapper(
      "Rent due reminder",
      `<p><b>${escapeEmail(tenant.name)}</b>${tenant.room_number ? ` (Room ${escapeEmail(tenant.room_number)})` : ""} has an outstanding rent of <b>₹${Number(tenant.monthly_rent).toFixed(2)}</b>.</p>
       <p>A reminder was sent to the tenant${tenant.phone ? ` on WhatsApp (${escapeEmail(tenant.phone)})` : ""}. Please follow up if needed.</p>`
    )
  );

  if (!tenant.phone) {
    return res.json({ success: false, code: "NO_PHONE", error: "Tenant has no phone number.", email_sent: emailResult.success });
  }

  const components = [
    {
      type: "body",
      parameters: [
        { type: "text", text: tenant.name },
        { type: "text", text: tenant.monthly_rent.toFixed(2) }
      ]
    }
  ];

  const result = await sendWhatsApp(tenant.phone, process.env.WHATSAPP_REMINDER_TEMPLATE || "rent_due_reminder", components);
  if (result.code === "CONFIG_MISSING") {
    return res.status(200).json({ ...result, phone: tenant.phone, message, email_sent: emailResult.success });
  }
  res.json({ ...result, email_sent: emailResult.success });
});

// Payment history
app.get("/api/payments", (req, res) => {
  res.json(db.prepare(`
    SELECT p.*, t.name, r.room_number
    FROM payments p
    JOIN tenants t ON t.id = p.tenant_id
    LEFT JOIN rooms r ON r.id = t.room_id
    ORDER BY p.payment_date DESC, p.id DESC
  `).all());
});

// Delete payment
app.delete("/api/payments/:id", (req, res) => {
  const paymentId = Number(req.params.id);
  if (!Number.isInteger(paymentId)) {
    return res.status(400).json({ error: "Invalid payment ID." });
  }

  try {
    const result = db.prepare("DELETE FROM payments WHERE id = ?").run(paymentId);
    if (result.changes === 0) {
      return res.status(404).json({ error: "Payment not found." });
    }
    res.json({ success: true });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// Payment history report (room-wise PDF)
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const PAYMENT_TYPES = ["Rent", "Electricity", "Combined", "Advance"];

function formatRupees(value) {
  return "Rs. " + Number(value || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatMonthLabel(value) {
  const match = /^(\d{4})-(\d{2})$/.exec(value || "");
  if (!match) return value || "—";
  return `${MONTH_NAMES[Number(match[2]) - 1]} ${match[1]}`;
}

function buildReportColumns(filterType) {
  if (filterType) {
    return [
      { key: "month", label: "Month", width: 257, align: "left" },
      { key: filterType.toLowerCase(), label: filterType === "Combined" ? "Rent + Electricity" : filterType, width: 129, align: "right" },
      { key: "total", label: "Total", width: 129, align: "right" },
    ];
  }
  return [
    { key: "month", label: "Month", width: 110, align: "left" },
    { key: "rent", label: "Rent", width: 81, align: "right" },
    { key: "electricity", label: "Electricity", width: 81, align: "right" },
    { key: "combined", label: "Rent + Elec", width: 81, align: "right" },
    { key: "advance", label: "Advance", width: 81, align: "right" },
    { key: "total", label: "Total", width: 81, align: "right" },
  ];
}

function cellValue(column, value) {
  if (column.key === "month") return String(value ?? "");
  return formatRupees(value);
}

function drawReportTable(doc, columns, rows, startY, emptyMessage) {
  const startX = doc.page.margins.left;
  const bottomLimit = doc.page.height - doc.page.margins.bottom;
  const headerHeight = 22;
  const rowHeight = 20;
  const tableWidth = columns.reduce((sum, column) => sum + column.width, 0);
  let y = startY;

  const drawHeader = () => {
    doc.rect(startX, y, tableWidth, headerHeight).fill("#4338ca");
    doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9);
    let x = startX;
    columns.forEach((column) => {
      doc.text(column.label, x + 6, y + 7, { width: column.width - 12, align: column.align });
      x += column.width;
    });
    y += headerHeight;
    doc.fillColor("#0f172a");
  };

  if (!rows.length) {
    doc.font("Helvetica-Oblique").fontSize(10).fillColor("#64748b");
    doc.text(emptyMessage, startX + 6, y + 6, { width: tableWidth });
    doc.fillColor("#0f172a");
    return y + 24;
  }

  if (y + headerHeight + rowHeight > bottomLimit) {
    doc.addPage();
    y = doc.page.margins.top;
  }
  drawHeader();

  rows.forEach((row, index) => {
    if (y + rowHeight > bottomLimit) {
      doc.addPage();
      y = doc.page.margins.top;
      drawHeader();
    }

    if (index % 2 === 1) {
      doc.rect(startX, y, tableWidth, rowHeight).fill("#f4f6fb");
    }

    const isTotal = row.__total === true;
    doc.font(isTotal ? "Helvetica-Bold" : "Helvetica").fontSize(9).fillColor("#0f172a");

    let x = startX;
    columns.forEach((column) => {
      doc.text(cellValue(column, row[column.key]), x + 6, y + 6, {
        width: column.width - 12,
        align: column.align,
      });
      x += column.width;
    });

    y += rowHeight;
  });

  return y + 12;
}

app.get("/api/reports/payments.pdf", (req, res) => {
  const requestedType = String(req.query.type || "All");

  if (requestedType !== "All" && !PAYMENT_TYPES.includes(requestedType)) {
    return res.status(400).json({ error: "Invalid payment type." });
  }

  const filterType = requestedType === "All" ? null : requestedType;

  const payments = filterType
    ? db.prepare(`
        SELECT p.payment_month, p.payment_type, p.amount, p.payment_date,
               t.name, t.phone, r.room_number
        FROM payments p
        JOIN tenants t ON t.id = p.tenant_id
        LEFT JOIN rooms r ON r.id = t.room_id
        WHERE p.payment_type = ?
        ORDER BY p.payment_month
      `).all(filterType)
    : db.prepare(`
        SELECT p.payment_month, p.payment_type, p.amount, p.payment_date,
               t.name, t.phone, r.room_number
        FROM payments p
        JOIN tenants t ON t.id = p.tenant_id
        LEFT JOIN rooms r ON r.id = t.room_id
        ORDER BY p.payment_month
      `).all();

  // Group payments by room
  const roomGroups = new Map();

  payments.forEach((payment) => {
    const roomKey = payment.room_number || "Unassigned";
    if (!roomGroups.has(roomKey)) {
      roomGroups.set(roomKey, { roomNumber: roomKey, tenants: new Set(), payments: [] });
    }
    const group = roomGroups.get(roomKey);
    if (payment.name) group.tenants.add(payment.name);
    group.payments.push(payment);
  });

  const sortedRooms = [...roomGroups.values()].sort((a, b) =>
    String(a.roomNumber).localeCompare(String(b.roomNumber), undefined, { numeric: true })
  );

  const columns = buildReportColumns(filterType);

  const doc = new PDFDocument({ size: "A4", margin: 40 });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="payment-history-${requestedType.toLowerCase()}.pdf"`
  );
  doc.pipe(res);

  const contentWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;

  doc.font("Helvetica-Bold").fontSize(20).fillColor("#0f172a")
    .text("RentManager — Payment History", { width: contentWidth });

  doc.moveDown(0.2);
  doc.font("Helvetica").fontSize(10).fillColor("#64748b");
  doc.text(
    `Filter: ${requestedType === "All" ? "All payment types" : requestedType}  •  Generated on ${new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}`,
    { width: contentWidth }
  );
  doc.moveDown(0.6);

  if (!sortedRooms.length) {
    doc.font("Helvetica-Oblique").fontSize(11).fillColor("#64748b")
      .text("No payments have been recorded yet.", { width: contentWidth });
    doc.fillColor("#0f172a");
    doc.end();
    return;
  }

  let grandTotal = 0;

  sortedRooms.forEach((room) => {
    const buckets = new Map();

    room.payments.forEach((payment) => {
      const monthKey = /^\d{4}-\d{2}$/.test(payment.payment_month || "")
        ? payment.payment_month
        : "advance";

      if (!buckets.has(monthKey)) {
        buckets.set(monthKey, { month: monthKey, rent: 0, electricity: 0, combined: 0, advance: 0, total: 0 });
      }

      const bucket = buckets.get(monthKey);
      const amount = Number(payment.amount) || 0;
      const typeKey = payment.payment_type.toLowerCase();
      if (typeKey in bucket) bucket[typeKey] += amount;
      bucket.total += amount;
      grandTotal += amount;
    });

    const orderedKeys = [...buckets.keys()].sort((a, b) => {
      if (a === "advance") return 1;
      if (b === "advance") return -1;
      return a.localeCompare(b);
    });

    const rows = orderedKeys.map((key) => {
      const bucket = buckets.get(key);
      return {
        month: key === "advance" ? "Advance (no month)" : formatMonthLabel(key),
        rent: bucket.rent,
        electricity: bucket.electricity,
        combined: bucket.combined,
        advance: bucket.advance,
        total: bucket.total,
      };
    });

    const totals = { month: "Total", rent: 0, electricity: 0, combined: 0, advance: 0, total: 0, __total: true };
    rows.forEach((row) => {
      totals.rent += row.rent;
      totals.electricity += row.electricity;
      totals.combined += row.combined;
      totals.advance += row.advance;
      totals.total += row.total;
    });
    rows.push(totals);

    // Keep the room heading and table header together where possible
    if (doc.y + 60 > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
    }

    const tenantLabel = [...room.tenants].join(", ") || "No tenant";

    doc.font("Helvetica-Bold").fontSize(12).fillColor("#4338ca")
      .text(`Room ${room.roomNumber}`, { width: contentWidth, continued: false });
    doc.font("Helvetica").fontSize(9.5).fillColor("#64748b")
      .text(`Tenant: ${tenantLabel}`, { width: contentWidth });
    doc.moveDown(0.4);

    const newY = drawReportTable(doc, columns, rows, doc.y, "No payments recorded for this room.");
    doc.y = newY;
    doc.moveDown(0.4);
  });

  doc.moveDown(0.4);
  doc.font("Helvetica-Bold").fontSize(12).fillColor("#0f172a")
    .text(`Grand Total: ${formatRupees(grandTotal)}`, { width: contentWidth, align: "right" });

  doc.end();
});

// ---------- Documents (folders + uploaded files) ----------

const DOCUMENT_ROOT = path.join(DATA_DIR, "documents");
const ALLOWED_DOC_EXT = [".pdf", ".jpg", ".jpeg", ".png"];
const MAX_DOC_BYTES = 20 * 1024 * 1024; // 20 MB per file

function isValidOwnerType(type) {
  return type === "tenant" || type === "room";
}

function sanitizeDocName(name) {
  return path.basename(String(name || "").replace(/\\/g, "/")).trim().slice(0, 180);
}

function docExt(name) {
  return path.extname(String(name || "")).toLowerCase();
}

function mimeForExt(ext) {
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".png") return "image/png";
  return "image/jpeg";
}

function ownerDir(type, id) {
  return path.join(DOCUMENT_ROOT, `${type}_${id}`);
}

function folderDir(type, id, folderId) {
  return path.join(ownerDir(type, id), String(folderId));
}

function decodeBase64Payload(data) {
  const match = /^data:([^;]+);base64,(.*)$/s.exec(String(data || ""));
  if (match) return { mime: match[1], buffer: Buffer.from(match[2], "base64") };
  return { mime: null, buffer: Buffer.from(String(data || ""), "base64") };
}

function deleteDocumentsForOwner(type, id) {
  db.prepare("DELETE FROM documents WHERE owner_type = ? AND owner_id = ?").run(type, id);
  db.prepare("DELETE FROM document_folders WHERE owner_type = ? AND owner_id = ?").run(type, id);
  fs.rmSync(ownerDir(type, id), { recursive: true, force: true });
}

// Folder tree (folders with their files) for a tenant or room
app.get("/api/documents/tree", (req, res) => {
  const ownerType = String(req.query.owner_type || "");
  const ownerId = Number(req.query.owner_id);

  if (!isValidOwnerType(ownerType) || !Number.isInteger(ownerId)) {
    return res.status(400).json({ error: "Invalid document owner." });
  }

  const folders = db.prepare(`
    SELECT * FROM document_folders
    WHERE owner_type = ? AND owner_id = ?
    ORDER BY name COLLATE NOCASE
  `).all(ownerType, ownerId);

  const files = db.prepare(`
    SELECT id, folder_id, name, mime_type, file_size, created_at
    FROM documents
    WHERE owner_type = ? AND owner_id = ?
    ORDER BY created_at DESC, id DESC
  `).all(ownerType, ownerId);

  res.json({
    owner_type: ownerType,
    owner_id: ownerId,
    folders: folders.map((folder) => ({
      ...folder,
      files: files.filter((file) => file.folder_id === folder.id),
    })),
  });
});

// Create a folder
app.post("/api/folders", (req, res) => {
  const ownerType = String(req.body.owner_type || "");
  const ownerId = Number(req.body.owner_id);
  const name = sanitizeDocName(req.body.name);

  if (!isValidOwnerType(ownerType) || !Number.isInteger(ownerId) || !name) {
    return res.status(400).json({ error: "Invalid folder information." });
  }

  try {
    const result = db.prepare(`
      INSERT INTO document_folders (owner_type, owner_id, name, created_at)
      VALUES (?, ?, ?, ?)
    `).run(ownerType, ownerId, name, new Date().toISOString());

    fs.mkdirSync(folderDir(ownerType, ownerId, result.lastInsertRowid), { recursive: true });
    res.json({ success: true, id: result.lastInsertRowid });
  } catch (error) {
    res.status(400).json({ error: "A folder with this name already exists." });
  }
});

// Rename a folder
app.put("/api/folders/:id", (req, res) => {
  const folderId = Number(req.params.id);
  const name = sanitizeDocName(req.body.name);
  const folder = db.prepare("SELECT * FROM document_folders WHERE id = ?").get(folderId);

  if (!folder) return res.status(404).json({ error: "Folder not found." });
  if (!name) return res.status(400).json({ error: "Folder name is required." });

  try {
    db.prepare("UPDATE document_folders SET name = ? WHERE id = ?").run(name, folderId);
    res.json({ success: true });
  } catch (error) {
    res.status(400).json({ error: "A folder with this name already exists." });
  }
});

// Delete a folder together with its files
app.delete("/api/folders/:id", (req, res) => {
  const folderId = Number(req.params.id);
  const folder = db.prepare("SELECT * FROM document_folders WHERE id = ?").get(folderId);

  if (!folder) return res.status(404).json({ error: "Folder not found." });

  db.transaction(() => {
    db.prepare("DELETE FROM documents WHERE folder_id = ?").run(folderId);
    db.prepare("DELETE FROM document_folders WHERE id = ?").run(folderId);
  })();

  fs.rmSync(folderDir(folder.owner_type, folder.owner_id, folderId), { recursive: true, force: true });
  res.json({ success: true });
});

// Upload a file into a folder
app.post("/api/documents", (req, res) => {
  const folderId = Number(req.body.folder_id);
  const name = sanitizeDocName(req.body.name);
  const ext = docExt(name);
  const folder = db.prepare("SELECT * FROM document_folders WHERE id = ?").get(folderId);

  if (!folder) return res.status(404).json({ error: "Folder not found." });
  if (!name || !ALLOWED_DOC_EXT.includes(ext)) {
    return res.status(400).json({ error: "Only PDF, JPG, JPEG and PNG files are allowed." });
  }

  const { mime, buffer } = decodeBase64Payload(req.body.data);
  if (!buffer.length) return res.status(400).json({ error: "The uploaded file is empty." });
  if (buffer.length > MAX_DOC_BYTES) {
    return res.status(400).json({ error: "File exceeds the 20 MB size limit." });
  }

  const storedName = `${Date.now()}_${crypto.randomBytes(6).toString("hex")}${ext}`;
  const dir = folderDir(folder.owner_type, folder.owner_id, folderId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, storedName), buffer);

  const result = db.prepare(`
    INSERT INTO documents
    (folder_id, owner_type, owner_id, name, stored_name, mime_type, file_size, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    folderId,
    folder.owner_type,
    folder.owner_id,
    name,
    storedName,
    mime || mimeForExt(ext),
    buffer.length,
    new Date().toISOString()
  );

  res.json({ success: true, id: result.lastInsertRowid });
});

// Rename a file (keeps the original extension)
app.put("/api/documents/:id/rename", (req, res) => {
  const docId = Number(req.params.id);
  const doc = db.prepare("SELECT * FROM documents WHERE id = ?").get(docId);
  if (!doc) return res.status(404).json({ error: "File not found." });

  const ext = docExt(doc.name);
  const base = sanitizeDocName(req.body.name).replace(/\.[^./\\]+$/, "").trim();
  if (!base) return res.status(400).json({ error: "File name is required." });

  db.prepare("UPDATE documents SET name = ? WHERE id = ?").run(`${base}${ext}`, docId);
  res.json({ success: true });
});

// Replace a file's content
app.put("/api/documents/:id/replace", (req, res) => {
  const docId = Number(req.params.id);
  const doc = db.prepare("SELECT * FROM documents WHERE id = ?").get(docId);
  if (!doc) return res.status(404).json({ error: "File not found." });

  const { mime, buffer } = decodeBase64Payload(req.body.data);
  if (!buffer.length) return res.status(400).json({ error: "The uploaded file is empty." });
  if (buffer.length > MAX_DOC_BYTES) {
    return res.status(400).json({ error: "File exceeds the 20 MB size limit." });
  }

  const dir = folderDir(doc.owner_type, doc.owner_id, doc.folder_id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, doc.stored_name), buffer);

  db.prepare(`
    UPDATE documents SET mime_type = ?, file_size = ?, created_at = ? WHERE id = ?
  `).run(mime || doc.mime_type, buffer.length, new Date().toISOString(), docId);

  res.json({ success: true });
});

// Delete a file
app.delete("/api/documents/:id", (req, res) => {
  const docId = Number(req.params.id);
  const doc = db.prepare("SELECT * FROM documents WHERE id = ?").get(docId);
  if (!doc) return res.status(404).json({ error: "File not found." });

  fs.rmSync(path.join(folderDir(doc.owner_type, doc.owner_id, doc.folder_id), doc.stored_name), { force: true });
  db.prepare("DELETE FROM documents WHERE id = ?").run(docId);
  res.json({ success: true });
});

// Serve a file inline (for preview) or as a download
function sendDocumentFile(req, res, disposition) {
  const doc = db.prepare("SELECT * FROM documents WHERE id = ?").get(Number(req.params.id));
  if (!doc) return res.status(404).json({ error: "File not found." });

  const filePath = path.join(folderDir(doc.owner_type, doc.owner_id, doc.folder_id), doc.stored_name);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: "File is missing on the server." });

  res.setHeader("Content-Type", doc.mime_type);
  res.setHeader(
    "Content-Disposition",
    `${disposition}; filename*=UTF-8''${encodeURIComponent(doc.name)}`
  );
  fs.createReadStream(filePath).pipe(res);
}

app.get("/api/documents/:id/view", (req, res) => sendDocumentFile(req, res, "inline"));
app.get("/api/documents/:id/download", (req, res) => sendDocumentFile(req, res, "attachment"));

/* ---------- Email notifications (owner alerts) ---------- */

function isPlaceholderValue(value) {
  return !value || String(value).includes("your_") || String(value).trim() === "";
}

function isEmailConfigured() {
  // Recipient is the saved main account email (falls back to .env NOTIFY_EMAIL).
  const recipient = getMainEmail() || process.env.NOTIFY_EMAIL;
  return (
    !isPlaceholderValue(process.env.EMAIL_USER) &&
    !isPlaceholderValue(process.env.EMAIL_PASS) &&
    !isPlaceholderValue(recipient)
  );
}

let mailTransport = null;
function getMailTransport() {
  if (!mailTransport) {
    mailTransport = nodemailer.createTransport({
      host: process.env.EMAIL_HOST || "smtp.gmail.com",
      port: Number(process.env.EMAIL_PORT || 465),
      secure: String(process.env.EMAIL_SECURE ?? "true") !== "false",
      auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
    });
  }
  return mailTransport;
}

async function sendOwnerEmail(subject, html) {
  if (!isEmailConfigured()) {
    console.log("[email] skipped - email not configured in backend/.env");
    return { success: false, code: "CONFIG_MISSING" };
  }
  try {
    await getMailTransport().sendMail({
      from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
      to: getMainEmail() || process.env.NOTIFY_EMAIL,
      subject,
      html,
    });
    return { success: true };
  } catch (error) {
    console.error("[email] send failed:", error.message);
    return { success: false, error: error.message };
  }
}

function escapeEmail(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function money(value) {
  return "\u20b9" + Number(value || 0).toFixed(2);
}

function emailRow(label, value) {
  return `<tr>
    <td style="padding:6px 0;color:#6b7280;width:40%;">${escapeEmail(label)}</td>
    <td style="padding:6px 0;font-weight:600;">${escapeEmail(value)}</td>
  </tr>`;
}

function emailWrapper(title, bodyHtml) {
  return `
  <div style="font-family:Segoe UI,Arial,sans-serif;background:#f4f5fb;padding:24px;">
    <div style="max-width:620px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e5e7f0;">
      <div style="background:linear-gradient(135deg,#4f46e5,#7c3aed);padding:20px 24px;color:#ffffff;">
        <h2 style="margin:0;font-size:18px;">${escapeEmail(title)}</h2>
      </div>
      <div style="padding:24px;color:#1f2437;font-size:14px;line-height:1.6;">${bodyHtml}</div>
      <div style="padding:16px 24px;background:#f8f9ff;color:#6b7280;font-size:12px;">
        Automated message from your Tenant Management system.
      </div>
    </div>
  </div>`;
}

function buildPaymentEmail(tenant, payment) {
  const isAdvance = payment.payment_type === "Advance";
  const title = isAdvance ? "Advance payment received" : "Payment received";
  const subject = `${title} \u2014 ${tenant.name} (${money(payment.amount)})`;
  const body = `
    <p>A payment has been recorded in your system.</p>
    <table style="width:100%;border-collapse:collapse;margin:12px 0;">
      ${emailRow("Tenant", tenant.name)}
      ${emailRow("Room", tenant.room_number || "-")}
      ${emailRow("Type", payment.payment_type)}
      ${emailRow("Amount", money(payment.amount))}
      ${emailRow("Date", payment.payment_date)}
      ${isAdvance ? "" : emailRow("Month", payment.payment_month || "-")}
      ${emailRow("Note", payment.note || "-")}
    </table>`;
  return { subject, html: emailWrapper(title, body) };
}

function currentMonthKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function buildDuesData() {
  const month = currentMonthKey();
  const tenants = db.prepare(`
    SELECT t.*, r.room_number
    FROM tenants t
    LEFT JOIN rooms r ON r.id = t.room_id
    WHERE t.status = 'Active'
    ORDER BY r.room_number
  `).all();

  return tenants.map((tenant) => {
    const paid = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM payments
      WHERE tenant_id = ? AND payment_month = ? AND payment_type IN ('Rent', 'Combined')
    `).get(tenant.id, month).total;
    return { tenant, paid, isDue: paid <= 0 };
  });
}

async function sendWeeklyDigest() {
  const month = currentMonthKey();
  const rows = buildDuesData();
  const dueRows = rows.filter((row) => row.isDue);
  const paidRows = rows.filter((row) => !row.isDue);

  const list = (items, render) =>
    items.length
      ? items.map((row) => `<p style="margin:4px 0;">&bull; ${render(row)}</p>`).join("")
      : "<p style=\"margin:4px 0;color:#6b7280;\">None</p>";

  const body = `
    <p>Here is your weekly rent summary for <b>${escapeEmail(month)}</b>.</p>
    <h3 style="margin:18px 0 6px;color:#b91c1c;">Due (${dueRows.length})</h3>
    ${list(dueRows, (row) => `${escapeEmail(row.tenant.name)}${row.tenant.room_number ? ` (Room ${escapeEmail(row.tenant.room_number)})` : ""} &mdash; ${money(row.tenant.monthly_rent)}`)}
    <h3 style="margin:18px 0 6px;color:#047857;">Paid (${paidRows.length})</h3>
    ${list(paidRows, (row) => `${escapeEmail(row.tenant.name)}${row.tenant.room_number ? ` (Room ${escapeEmail(row.tenant.room_number)})` : ""} &mdash; ${money(row.paid)}`)}
  `;

  return sendOwnerEmail(`Weekly rent summary \u2014 ${month}`, emailWrapper("Weekly rent summary", body));
}

function timezoneOffsetMinutes(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour12: false,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(date).reduce((acc, part) => {
      acc[part.type] = part.value;
      return acc;
    }, {});
    const asUTC = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    return (asUTC - date.getTime()) / 60000;
  } catch (error) {
    return 0;
  }
}

function nextSundayNineAM() {
  const timeZone = process.env.TIMEZONE || "Asia/Kolkata";
  const now = new Date();
  const offset = timezoneOffsetMinutes(now, timeZone);
  const local = new Date(now.getTime() + offset * 60000);

  let daysUntilSunday = (7 - local.getUTCDay()) % 7;
  if (daysUntilSunday === 0 && local.getUTCHours() >= 9) daysUntilSunday = 7;

  const targetLocal = Date.UTC(
    local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + daysUntilSunday, 9, 0, 0
  );
  return new Date(targetLocal - offset * 60000);
}

let weeklyDigestTimer = null;
function scheduleWeeklyDigest() {
  const next = nextSundayNineAM();
  const delay = Math.max(0, next.getTime() - Date.now());
  console.log(`[email] weekly digest scheduled for ${next.toISOString()}`);
  weeklyDigestTimer = setTimeout(async () => {
    await sendWeeklyDigest();
    scheduleWeeklyDigest();
  }, delay);
}

// Send a test email to verify configuration
app.post("/api/notifications/test-email", async (req, res) => {
  const result = await sendOwnerEmail(
    "Test email from your Tenant Management system",
    emailWrapper("Test email", "<p>Your email notifications are configured correctly. You will receive payment and due alerts here.</p>")
  );

  if (result.code === "CONFIG_MISSING") {
    return res.status(400).json({ error: "Email is not configured. Add EMAIL_USER and EMAIL_PASS to backend/.env." });
  }
  if (!result.success) {
    return res.status(500).json({ error: result.error || "Could not send email." });
  }
  res.json({ success: true, to: getMainEmail() || process.env.NOTIFY_EMAIL });
});

/* ---------- Owner account (single login + main email) ---------- */

// The one main email where rent info goes (.env NOTIFY_EMAIL),
// falling back to the saved login account email if not set.
function getMainEmail() {
  if (process.env.NOTIFY_EMAIL && !isPlaceholderValue(process.env.NOTIFY_EMAIL)) {
    return process.env.NOTIFY_EMAIL;
  }
  const row = db.prepare("SELECT email FROM owner_account WHERE id = 1").get();
  return row && row.email ? row.email : "";
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

app.get("/api/auth/status", (req, res) => {
  const row = db.prepare("SELECT email FROM owner_account WHERE id = 1").get();
  res.json({
    configured: !!row,
    email: row ? row.email : null,
    main_email: getMainEmail() || null,
    email_delivery_ready: isEmailConfigured(),
  });
});

// Create the single login account.
app.post("/api/auth/register", (req, res) => {
  const email = String((req.body && req.body.email) || "").trim().toLowerCase();
  const password = String((req.body && req.body.password) || "");

  if (!email) {
    return res.status(400).json({ error: "Please enter your email id." });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Please enter a valid email id." });
  }
  if (password.length < 4) {
    return res.status(400).json({ error: "Please set a password of at least 4 characters." });
  }
  if (db.prepare("SELECT id FROM owner_account WHERE id = 1").get()) {
    return res.status(409).json({ error: "An account already exists. Please sign in instead." });
  }

  const salt = crypto.randomBytes(16).toString("hex");
  db.prepare(
    "INSERT INTO owner_account (id, email, password_hash, password_salt, created_at) VALUES (1, ?, ?, ?, ?)"
  ).run(email, hashPassword(password, salt), salt, new Date().toISOString());

  res.json({ success: true, email, created: true });
});

// Sign in with the existing account.
app.post("/api/auth/login", (req, res) => {
  const email = String((req.body && req.body.email) || "").trim().toLowerCase();
  const password = String((req.body && req.body.password) || "");

  if (!email) {
    return res.status(400).json({ error: "Please enter your email id." });
  }
  if (!password) {
    return res.status(400).json({ error: "Please enter your password." });
  }

  const account = db.prepare("SELECT * FROM owner_account WHERE id = 1").get();
  if (!account) {
    return res.status(404).json({ error: "No account exists yet. Please create one first." });
  }

  const expected = Buffer.from(account.password_hash, "hex");
  const actual = Buffer.from(hashPassword(password, account.password_salt), "hex");
  const emailMatches = account.email === email;
  const passwordMatches =
    expected.length === actual.length && crypto.timingSafeEqual(expected, actual);

  if (!emailMatches || !passwordMatches) {
    return res.status(401).json({ error: "Incorrect email or password." });
  }

  res.json({ success: true, email, created: false });
});

// Start server
app.listen(PORT, () => {
  console.log(`Rental system running at http://localhost:${PORT}`);
  scheduleWeeklyDigest();
});
