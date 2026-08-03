/**
 * Weekly Budget — Apps Script backend
 * Bound to: Fall_Budget_Aug-Dec_2026
 *   (1PLCYpu2VK7ujWvQBetvLXJfmSvkYo9GlxpqQqo7h4C8)
 *
 * doGet  -> reads   (?action=bootstrap&secret=...)
 * doPost -> writes  (JSON body: {secret, action, payload})
 *
 * Deployment: Deploy > New deployment > Web app
 *   Execute as:      Me
 *   Who has access:  Anyone
 *
 * POSTs from the browser are sent as Content-Type: text/plain so they stay
 * "simple requests" and never trigger a CORS preflight — Apps Script cannot
 * answer an OPTIONS preflight, so this matters.
 */

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/** Replace with the generated secret, then redeploy. */
var SHARED_SECRET = 'PASTE_YOUR_SECRET_HERE';

var LOG_SHEET = 'Log';
var CONFIG_SHEET = 'AppConfig';

/** Week 1 = Monday 2026-08-03. Weeks run Monday–Sunday. */
var SEMESTER_START = '2026-08-03';
var SEMESTER_WEEKS = 22; // through end of December 2026

/** monthly -> weekly uses 12/52, i.e. monthly / (52/12). */
var WEEKS_PER_MONTH = 52 / 12;

/** Seeded into AppConfig on first run only; afterwards the sheet is truth. */
var DEFAULT_CONFIG = [
  ['Gas / Fuel',              200, 'tracked'],
  ['Groceries',               150, 'tracked'],
  ['Fast Food / Restaurants', 120, 'tracked'],
  ['Bars / Nightlife',        120, 'tracked'],
  ['Personal Care / Health',   30, 'tracked'],
  ['Coffee / Cafe',            23, 'tracked'],
  ['Misc',                     40, 'tracked'],
  ['Rent',                    800, 'fixed'],
  ['Fraternity Dues',         625, 'fixed']
];

// Log column order: Date, Merchant, Category, Amount, Source, Note, ID
var COL_DATE = 0, COL_MERCHANT = 1, COL_CATEGORY = 2,
    COL_AMOUNT = 3, COL_SOURCE = 4, COL_NOTE = 5, COL_ID = 6;
var LOG_WIDTH = 7;

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    requireSecret(p.secret);
    switch (p.action) {
      case 'ping':      return json({ ok: true, pong: true });
      case 'bootstrap': return json({ ok: true, data: bootstrap() });
      default:          return json({ ok: false, error: 'Unknown action: ' + p.action });
    }
  } catch (err) {
    return json({ ok: false, error: String(err && err.message || err) });
  }
}

function doPost(e) {
  try {
    var body = {};
    if (e && e.postData && e.postData.contents) {
      body = JSON.parse(e.postData.contents);
    }
    requireSecret(body.secret);
    var payload = body.payload || {};

    switch (body.action) {
      case 'add':         return json({ ok: true, data: addRow(payload) });
      case 'update':      return json({ ok: true, data: updateRow(payload) });
      case 'delete':      return json({ ok: true, data: deleteRow(payload) });
      case 'saveBudget':  return json({ ok: true, data: saveBudget(payload) });
      default:            return json({ ok: false, error: 'Unknown action: ' + body.action });
    }
  } catch (err) {
    return json({ ok: false, error: String(err && err.message || err) });
  }
}

function requireSecret(given) {
  if (!given || String(given) !== SHARED_SECRET) {
    throw new Error('Unauthorized');
  }
}

function json(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ---------------------------------------------------------------------------
// Sheet helpers
// ---------------------------------------------------------------------------

function ss() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function tz() {
  return ss().getSpreadsheetTimeZone();
}

var LOG_HEADERS = ['Date', 'Merchant', 'Category', 'Amount', 'Source', 'Note', 'ID'];

/**
 * Log sheet. Created with headers if absent, so a brand-new blank spreadsheet
 * bootstraps itself. Guarantees the ID column (G) header on existing sheets.
 */
function logSheet() {
  var book = ss();
  var sh = book.getSheetByName(LOG_SHEET);

  if (!sh) {
    sh = book.insertSheet(LOG_SHEET);
    sh.getRange(1, 1, 1, LOG_HEADERS.length).setValues([LOG_HEADERS]);
    sh.getRange(1, 1, 1, LOG_HEADERS.length).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('A2:A').setNumberFormat('yyyy-mm-dd');
    sh.getRange('D2:D').setNumberFormat('$#,##0.00');
    sh.autoResizeColumns(1, LOG_HEADERS.length);
    removeDefaultSheet(book);
  } else if (String(sh.getRange(1, COL_ID + 1).getValue()).trim() !== 'ID') {
    sh.getRange(1, COL_ID + 1).setValue('ID');
  }
  return sh;
}

/** Drop Google's empty starter tab, but only if it is genuinely untouched. */
function removeDefaultSheet(book) {
  var sheets = book.getSheets();
  if (sheets.length < 2) return;
  for (var i = 0; i < sheets.length; i++) {
    var s = sheets[i];
    if (/^Sheet1$/i.test(s.getName()) &&
        s.getLastRow() === 0 && s.getLastColumn() === 0) {
      book.deleteSheet(s);
      return;
    }
  }
}

/** AppConfig sheet, created and seeded from DEFAULT_CONFIG if absent. */
function configSheet() {
  var book = ss();
  var sh = book.getSheetByName(CONFIG_SHEET);
  if (!sh) {
    sh = book.insertSheet(CONFIG_SHEET);
    sh.getRange(1, 1, 1, 3).setValues([['Category', 'Monthly', 'Type']]);
    sh.getRange(2, 1, DEFAULT_CONFIG.length, 3).setValues(DEFAULT_CONFIG);
    sh.getRange(1, 1, 1, 3).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange(2, 2, DEFAULT_CONFIG.length, 1).setNumberFormat('$#,##0.00');
    sh.autoResizeColumns(1, 3);
  }
  return sh;
}

/** 'yyyy-MM-dd' from a Date or an already-formatted string. */
function toYMD(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, tz(), 'yyyy-MM-dd');
  }
  var s = String(value || '').trim();
  if (!s) return '';
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  var d = new Date(s);
  return isNaN(d.getTime()) ? s : Utilities.formatDate(d, tz(), 'yyyy-MM-dd');
}

/**
 * Date to write into the sheet. Noon local keeps the calendar day stable
 * regardless of how the sheet's timezone shifts the stored instant.
 */
function fromYMD(ymd) {
  var m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error('Bad date (expected YYYY-MM-DD): ' + ymd);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
}

function newId() {
  return 'tx_' + Date.now().toString(36) + '_' +
         Math.floor(Math.random() * 1e6).toString(36);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

function bootstrap() {
  return {
    semesterStart: SEMESTER_START,
    semesterWeeks: SEMESTER_WEEKS,
    weeksPerMonth: WEEKS_PER_MONTH,
    timezone: tz(),
    today: Utilities.formatDate(new Date(), tz(), 'yyyy-MM-dd'),
    categories: readConfig(),
    log: readLog()
  };
}

function readConfig() {
  var sh = configSheet();
  var last = sh.getLastRow();
  if (last < 2) return [];
  var values = sh.getRange(2, 1, last - 1, 3).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var name = String(values[i][0] || '').trim();
    if (!name) continue;
    var monthly = Number(values[i][1]) || 0;
    var type = String(values[i][2] || 'tracked').trim().toLowerCase();
    out.push({
      name: name,
      monthly: monthly,
      weekly: monthly / WEEKS_PER_MONTH,
      type: type === 'fixed' ? 'fixed' : 'tracked'
    });
  }
  return out;
}

function readLog() {
  var sh = logSheet();
  var last = sh.getLastRow();
  if (last < 2) return [];

  var values = sh.getRange(2, 1, last - 1, LOG_WIDTH).getValues();
  var out = [];
  var backfill = [];   // rows that predate the ID column

  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    var hasContent = String(r[COL_DATE] || '').trim() !== '' ||
                     String(r[COL_MERCHANT] || '').trim() !== '' ||
                     String(r[COL_AMOUNT] || '').trim() !== '';
    if (!hasContent) continue;

    var id = String(r[COL_ID] || '').trim();
    if (!id) {
      id = newId();
      backfill.push({ row: i + 2, id: id });
    }
    out.push({
      id: id,
      date: toYMD(r[COL_DATE]),
      merchant: String(r[COL_MERCHANT] || ''),
      category: String(r[COL_CATEGORY] || ''),
      amount: Number(r[COL_AMOUNT]) || 0,
      source: String(r[COL_SOURCE] || ''),
      note: String(r[COL_NOTE] || '')
    });
  }

  for (var j = 0; j < backfill.length; j++) {
    sh.getRange(backfill[j].row, COL_ID + 1).setValue(backfill[j].id);
  }
  return out;
}

/** Row number for an ID, or -1. */
function findRowById(sh, id) {
  var last = sh.getLastRow();
  if (last < 2) return -1;
  var ids = sh.getRange(2, COL_ID + 1, last - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]).trim() === String(id).trim()) return i + 2;
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

function addRow(p) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = logSheet();
    var amount = Number(p.amount);
    if (!isFinite(amount)) throw new Error('Amount must be a number');
    if (!p.category) throw new Error('Category is required');

    var id = newId();
    sh.appendRow([
      fromYMD(p.date),
      p.merchant || '',
      p.category,
      amount,
      p.source || 'app',
      p.note || '',
      id
    ]);
    // appendRow can land past the formatted range; normalise the date cell.
    sh.getRange(sh.getLastRow(), COL_DATE + 1).setNumberFormat('yyyy-mm-dd');
    return { id: id };
  } finally {
    lock.releaseLock();
  }
}

function updateRow(p) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = logSheet();
    var row = findRowById(sh, p.id);
    if (row < 0) throw new Error('No transaction with id ' + p.id);

    var amount = Number(p.amount);
    if (!isFinite(amount)) throw new Error('Amount must be a number');

    sh.getRange(row, 1, 1, LOG_WIDTH).setValues([[
      fromYMD(p.date),
      p.merchant || '',
      p.category,
      amount,
      p.source || 'app',
      p.note || '',
      p.id
    ]]);
    return { id: p.id };
  } finally {
    lock.releaseLock();
  }
}

function deleteRow(p) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = logSheet();
    var row = findRowById(sh, p.id);
    if (row < 0) throw new Error('No transaction with id ' + p.id);
    sh.deleteRow(row);
    return { id: p.id, deleted: true };
  } finally {
    lock.releaseLock();
  }
}

/** payload.categories = [{name, monthly}] — monthly amounts only. */
function saveBudget(p) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = configSheet();
    var incoming = p.categories || [];
    var byName = {};
    for (var i = 0; i < incoming.length; i++) {
      byName[String(incoming[i].name).trim()] = Number(incoming[i].monthly);
    }

    var last = sh.getLastRow();
    if (last >= 2) {
      var names = sh.getRange(2, 1, last - 1, 1).getValues();
      for (var r = 0; r < names.length; r++) {
        var name = String(names[r][0] || '').trim();
        if (name && byName.hasOwnProperty(name) && isFinite(byName[name])) {
          sh.getRange(r + 2, 2).setValue(byName[name]);
        }
      }
    }
    return { categories: readConfig() };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Run this FIRST. Copy the string it prints into SHARED_SECRET above.
// ---------------------------------------------------------------------------
function generateSecret() {
  var alphabet = 'abcdefghijklmnopqrstuvwxyz' +
                 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  var out = '';
  for (var i = 0; i < 40; i++) {
    out += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
  }
  var secret = 'wb_' + out;
  Logger.log('Your shared secret (paste into SHARED_SECRET at the top):');
  Logger.log(secret);
  return secret;
}

// ---------------------------------------------------------------------------
// Run this second, to create the tabs and trigger the OAuth consent prompt.
// ---------------------------------------------------------------------------
function setupAndSelfTest() {
  logSheet();
  configSheet();
  var b = bootstrap();
  Logger.log('Timezone: %s', b.timezone);
  Logger.log('Categories: %s', b.categories.length);
  Logger.log('Log rows: %s', b.log.length);
  Logger.log(JSON.stringify(b.categories, null, 2));
  return b;
}
