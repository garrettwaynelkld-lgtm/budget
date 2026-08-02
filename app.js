/* Weekly Budget — front end.
   Talks to a Google Apps Script web app; the Google Sheet is the only store. */

(function () {
'use strict';

// ── Connection config ───────────────────────────────────────────────────────
// Baked-in defaults; overridable in Settings (persisted to localStorage).
var DEFAULTS = {
  url: '__SCRIPT_URL__',
  secret: '__SHARED_SECRET__'
};

var cfg = {
  url: localStorage.getItem('wb.url') || DEFAULTS.url,
  secret: localStorage.getItem('wb.secret') || DEFAULTS.secret
};

function configured() {
  return /^https?:\/\//.test(cfg.url) && cfg.secret && cfg.secret.indexOf('__') !== 0;
}

// ── State ───────────────────────────────────────────────────────────────────
var state = {
  categories: [],
  log: [],
  semesterStart: '2026-08-03',
  semesterWeeks: 22,
  weeksPerMonth: 52 / 12,
  today: todayLocalYMD(),
  weekIndex: 0,       // 0-based; week 1 == index 0
  addCategory: null,
  editingId: null
};

// ── Date helpers (all week math is Monday-anchored, UTC-noon safe) ──────────
function parseYMD(s) {
  var m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12));
}
function fmtYMD(d) {
  return d.getUTCFullYear() + '-' +
         String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
         String(d.getUTCDate()).padStart(2, '0');
}
function todayLocalYMD() {
  var d = new Date();
  return d.getFullYear() + '-' +
         String(d.getMonth() + 1).padStart(2, '0') + '-' +
         String(d.getDate()).padStart(2, '0');
}
function addDays(d, n) {
  return new Date(d.getTime() + n * 86400000);
}
/** 0-based week index of a YYYY-MM-DD relative to semesterStart. May be < 0. */
function weekIndexOf(ymd) {
  var a = parseYMD(state.semesterStart), b = parseYMD(ymd);
  if (!a || !b) return null;
  return Math.floor(Math.round((b - a) / 86400000) / 7);
}
function weekRange(idx) {
  var start = addDays(parseYMD(state.semesterStart), idx * 7);
  return { start: start, end: addDays(start, 6) };
}
function fmtRange(idx) {
  var r = weekRange(idx);
  var opt = { month: 'short', day: 'numeric', timeZone: 'UTC' };
  return r.start.toLocaleDateString('en-US', opt) + ' – ' +
         r.end.toLocaleDateString('en-US', opt);
}
function money(n) {
  return (n < 0 ? '-$' : '$') + Math.abs(n).toFixed(2);
}

// ── API ─────────────────────────────────────────────────────────────────────
function apiGet(action) {
  var u = cfg.url + '?action=' + encodeURIComponent(action) +
          '&secret=' + encodeURIComponent(cfg.secret);
  return fetch(u, { method: 'GET', redirect: 'follow' })
    .then(function (r) { return r.json(); })
    .then(unwrap);
}
function apiPost(action, payload) {
  // text/plain keeps this a CORS "simple request" — Apps Script cannot
  // answer a preflight OPTIONS, so any other content type would fail.
  return fetch(cfg.url, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ secret: cfg.secret, action: action, payload: payload })
  })
    .then(function (r) { return r.json(); })
    .then(unwrap);
}
function unwrap(res) {
  if (!res || !res.ok) throw new Error((res && res.error) || 'Request failed');
  return res.data;
}

// ── DOM helpers ─────────────────────────────────────────────────────────────
var $ = function (id) { return document.getElementById(id); };
function el(tag, cls, text) {
  var n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
var toastTimer;
function toast(msg, isErr) {
  var t = $('toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { t.hidden = true; }, 2600);
}
function msg(node, text, kind) {
  node.textContent = text;
  node.className = 'form-msg' + (kind ? ' ' + kind : '');
}

// ── Derived data ────────────────────────────────────────────────────────────
function tracked() {
  return state.categories.filter(function (c) { return c.type !== 'fixed'; });
}
function fixed() {
  return state.categories.filter(function (c) { return c.type === 'fixed'; });
}
function spentByCategory(weekIdx) {
  var out = {};
  state.log.forEach(function (tx) {
    if (weekIndexOf(tx.date) !== weekIdx) return;
    out[tx.category] = (out[tx.category] || 0) + tx.amount;
  });
  return out;
}

// ── Render: This Week ───────────────────────────────────────────────────────
function renderWeek() {
  var idx = state.weekIndex;
  $('week-title').textContent =
    (idx === weekIndexOf(state.today) ? 'This Week · ' : '') + 'Week ' + (idx + 1);
  $('week-range').textContent = fmtRange(idx);
  $('week-prev').disabled = idx <= 0;
  $('week-next').disabled = idx >= state.semesterWeeks - 1;

  var spent = spentByCategory(idx);
  var cats = tracked();
  var totalBudget = 0, totalSpent = 0;
  cats.forEach(function (c) {
    totalBudget += c.weekly;
    totalSpent += spent[c.name] || 0;
  });

  var sum = $('week-summary');
  sum.innerHTML = '';
  sum.className = 'summary-card' + (totalSpent > totalBudget ? ' over' : '');
  var r1 = el('div', 'summary-row');
  r1.appendChild(el('span', 'summary-big', money(totalSpent)));
  r1.appendChild(el('span', 'summary-label', 'of ' + money(totalBudget) + ' budgeted'));
  var r2 = el('div', 'summary-row');
  var left = totalBudget - totalSpent;
  r2.appendChild(el('span', 'summary-label',
    left >= 0 ? 'Remaining this week' : 'Over budget by'));
  r2.appendChild(el('span', 'summary-label', money(Math.abs(left))));
  sum.appendChild(r1);
  sum.appendChild(r2);

  var wrap = $('week-cats');
  wrap.innerHTML = '';
  if (!cats.length) {
    wrap.appendChild(el('p', 'empty', 'No categories configured.'));
  }
  cats.forEach(function (c) {
    var s = spent[c.name] || 0;
    var pct = c.weekly > 0 ? (s / c.weekly) * 100 : (s > 0 ? 100 : 0);
    var over = s > c.weekly;
    var near = !over && pct >= 80;

    var card = el('div', 'cat' + (over ? ' over' : near ? ' near' : ''));
    var head = el('div', 'cat-head');
    head.appendChild(el('span', 'cat-name', c.name));
    var nums = el('span', 'cat-nums');
    nums.innerHTML = '<b>' + money(s) + '</b> / ' + money(c.weekly);
    head.appendChild(nums);
    card.appendChild(head);

    var bar = el('div', 'bar');
    var fill = el('i');
    fill.style.width = Math.min(100, Math.max(0, pct)) + '%';
    bar.appendChild(fill);
    card.appendChild(bar);

    card.appendChild(el('span', 'cat-remaining',
      over ? money(s - c.weekly) + ' over budget'
           : money(c.weekly - s) + ' remaining'));
    wrap.appendChild(card);
  });

  var fx = $('fixed-costs');
  fx.innerHTML = '';
  var fixedCats = fixed();
  if (fixedCats.length) {
    fx.appendChild(el('h3', null, 'Fixed monthly costs'));
    fixedCats.forEach(function (c) {
      var row = el('div', 'fixed-row');
      row.appendChild(el('span', null, c.name));
      row.appendChild(el('span', null, money(c.monthly) + ' / mo'));
      fx.appendChild(row);
    });
  }
}

// ── Render: Add ─────────────────────────────────────────────────────────────
function renderAddChips() {
  var wrap = $('f-category-chips');
  wrap.innerHTML = '';
  tracked().forEach(function (c) {
    var b = el('button', 'chip' + (state.addCategory === c.name ? ' on' : ''), c.name);
    b.type = 'button';
    b.addEventListener('click', function () {
      state.addCategory = c.name;
      renderAddChips();
    });
    wrap.appendChild(b);
  });
}

// ── Render: History ─────────────────────────────────────────────────────────
function renderHistoryFilters() {
  var wsel = $('h-week');
  var prevW = wsel.value;
  wsel.innerHTML = '';
  wsel.appendChild(new Option('All weeks', 'all'));
  for (var i = 0; i < state.semesterWeeks; i++) {
    wsel.appendChild(new Option('Week ' + (i + 1) + ' · ' + fmtRange(i), String(i)));
  }
  wsel.value = prevW || String(state.weekIndex);
  if (!wsel.value) wsel.value = 'all';

  var csel = $('h-category');
  var prevC = csel.value;
  csel.innerHTML = '';
  csel.appendChild(new Option('All categories', 'all'));
  state.categories.forEach(function (c) {
    csel.appendChild(new Option(c.name, c.name));
  });
  csel.value = prevC || 'all';
}

function filteredLog() {
  var w = $('h-week').value;
  var c = $('h-category').value;
  return state.log.filter(function (tx) {
    if (w !== 'all' && weekIndexOf(tx.date) !== Number(w)) return false;
    if (c !== 'all' && tx.category !== c) return false;
    return true;
  }).sort(function (a, b) {
    return a.date === b.date ? 0 : (a.date < b.date ? 1 : -1);
  });
}

function renderHistory() {
  var rows = filteredLog();
  var total = rows.reduce(function (s, t) { return s + t.amount; }, 0);
  $('h-total').textContent = rows.length + ' transaction' +
    (rows.length === 1 ? '' : 's') + ' · ' + money(total);

  var list = $('history-list');
  list.innerHTML = '';
  if (!rows.length) {
    list.appendChild(el('p', 'empty', 'Nothing logged for this filter yet.'));
    return;
  }
  rows.forEach(function (tx) {
    var b = el('button', 'tx');
    b.type = 'button';
    var main = el('div', 'tx-main');
    main.appendChild(el('div', 'tx-merchant', tx.merchant || tx.category));
    var wi = weekIndexOf(tx.date);
    var meta = tx.date + ' · ' + tx.category +
      (wi >= 0 && wi < state.semesterWeeks ? ' · Wk ' + (wi + 1) : '') +
      (tx.note ? ' · ' + tx.note : '');
    main.appendChild(el('div', 'tx-meta', meta));
    b.appendChild(main);
    b.appendChild(el('div', 'tx-amount', money(tx.amount)));
    b.addEventListener('click', function () { openEdit(tx); });
    list.appendChild(b);
  });
}

// ── Render: Settings ────────────────────────────────────────────────────────
function renderSettings() {
  var wrap = $('settings-cats');
  wrap.innerHTML = '';
  state.categories.forEach(function (c) {
    var row = el('div', 'budget-row');
    var l = el('div', 'bl');
    var nm = el('div', 'bname');
    nm.textContent = c.name;
    if (c.type === 'fixed') {
      var tag = el('span', 'btag', 'fixed');
      nm.appendChild(tag);
    }
    l.appendChild(nm);
    l.appendChild(el('div', 'bweek', c.type === 'fixed'
      ? 'not tracked weekly'
      : money(c.monthly / state.weeksPerMonth) + ' / week'));
    row.appendChild(l);

    var inp = document.createElement('input');
    inp.type = 'text';
    inp.inputMode = 'decimal';
    inp.value = String(c.monthly);
    inp.dataset.cat = c.name;
    inp.addEventListener('input', function () {
      var v = parseFloat(inp.value);
      l.lastChild.textContent = c.type === 'fixed'
        ? 'not tracked weekly'
        : (isFinite(v) ? money(v / state.weeksPerMonth) + ' / week' : '—');
    });
    row.appendChild(inp);
    wrap.appendChild(row);
  });

  $('s-url').value = cfg.url.indexOf('__') === 0 ? '' : cfg.url;
  $('s-secret').value = cfg.secret.indexOf('__') === 0 ? '' : cfg.secret;
}

// ── Edit modal ──────────────────────────────────────────────────────────────
function openEdit(tx) {
  state.editingId = tx.id;
  var sel = $('e-category');
  sel.innerHTML = '';
  state.categories.forEach(function (c) { sel.appendChild(new Option(c.name, c.name)); });
  if (state.categories.every(function (c) { return c.name !== tx.category; })) {
    sel.appendChild(new Option(tx.category, tx.category));
  }
  sel.value = tx.category;
  $('e-amount').value = String(tx.amount);
  $('e-merchant').value = tx.merchant || '';
  $('e-date').value = tx.date;
  $('e-note').value = tx.note || '';
  msg($('edit-msg'), '');
  $('edit-modal').hidden = false;
}
function closeEdit() {
  $('edit-modal').hidden = true;
  state.editingId = null;
}

// ── Navigation ──────────────────────────────────────────────────────────────
var VIEWS = ['week', 'add', 'history', 'settings'];
function show(view) {
  VIEWS.forEach(function (v) { $('view-' + v).hidden = (v !== view); });
  Array.prototype.forEach.call(document.querySelectorAll('.tabbar button'),
    function (b) { b.classList.toggle('active', b.dataset.view === view); });
  if (view === 'week') renderWeek();
  if (view === 'add') renderAddChips();
  if (view === 'history') { renderHistoryFilters(); renderHistory(); }
  if (view === 'settings') renderSettings();
}

// ── Load ────────────────────────────────────────────────────────────────────
function refresh() {
  return apiGet('bootstrap').then(function (d) {
    state.categories = d.categories || [];
    state.log = d.log || [];
    state.semesterStart = d.semesterStart || state.semesterStart;
    state.semesterWeeks = d.semesterWeeks || state.semesterWeeks;
    state.weeksPerMonth = d.weeksPerMonth || state.weeksPerMonth;
    // "Today" is the device's calendar day, not the spreadsheet timezone's.
    // The sheet is set to America/Los_Angeles; deriving today from it would
    // date a 1am Central entry to the previous day.
    state.today = todayLocalYMD();
    if (state.addCategory === null && tracked().length) {
      state.addCategory = tracked()[0].name;
    }
    return d;
  });
}

function initWeekIndex() {
  var i = weekIndexOf(state.today);
  if (i === null || i < 0) i = 0;                                   // before Aug 3
  if (i > state.semesterWeeks - 1) i = state.semesterWeeks - 1;     // after December
  state.weekIndex = i;
}

// ── Wire up ─────────────────────────────────────────────────────────────────
function bind() {
  Array.prototype.forEach.call(document.querySelectorAll('.tabbar button'),
    function (b) { b.addEventListener('click', function () { show(b.dataset.view); }); });

  $('week-prev').addEventListener('click', function () {
    if (state.weekIndex > 0) { state.weekIndex--; renderWeek(); }
  });
  $('week-next').addEventListener('click', function () {
    if (state.weekIndex < state.semesterWeeks - 1) { state.weekIndex++; renderWeek(); }
  });

  // Add
  $('f-date').value = state.today;
  $('add-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var amount = parseFloat(String($('f-amount').value).replace(/[^0-9.\-]/g, ''));
    if (!isFinite(amount) || amount === 0) {
      return msg($('add-msg'), 'Enter an amount.', 'err');
    }
    if (!state.addCategory) return msg($('add-msg'), 'Pick a category.', 'err');

    var btn = $('add-submit');
    btn.disabled = true;
    msg($('add-msg'), 'Saving…');
    apiPost('add', {
      date: $('f-date').value,
      merchant: $('f-merchant').value.trim(),
      category: state.addCategory,
      amount: amount,
      source: 'app',
      note: $('f-note').value.trim()
    })
      .then(function () { return refresh(); })
      .then(function () {
        $('f-amount').value = '';
        $('f-merchant').value = '';
        $('f-note').value = '';
        $('f-date').value = state.today;
        msg($('add-msg'), '');
        toast('Saved ' + money(amount));
        var wi = weekIndexOf($('f-date').value);
        if (wi !== null && wi >= 0 && wi < state.semesterWeeks) state.weekIndex = wi;
        show('week');
      })
      .catch(function (e) { msg($('add-msg'), e.message, 'err'); })
      .then(function () { btn.disabled = false; });
  });

  // History
  $('h-week').addEventListener('change', renderHistory);
  $('h-category').addEventListener('change', renderHistory);

  // Edit modal
  $('edit-cancel').addEventListener('click', closeEdit);
  $('edit-modal').addEventListener('click', function (ev) {
    if (ev.target === $('edit-modal')) closeEdit();
  });
  $('edit-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var amount = parseFloat(String($('e-amount').value).replace(/[^0-9.\-]/g, ''));
    if (!isFinite(amount)) return msg($('edit-msg'), 'Enter an amount.', 'err');
    msg($('edit-msg'), 'Saving…');
    apiPost('update', {
      id: state.editingId,
      date: $('e-date').value,
      merchant: $('e-merchant').value.trim(),
      category: $('e-category').value,
      amount: amount,
      source: 'app',
      note: $('e-note').value.trim()
    })
      .then(refresh)
      .then(function () {
        closeEdit(); renderWeek(); renderHistory(); toast('Updated');
      })
      .catch(function (e) { msg($('edit-msg'), e.message, 'err'); });
  });
  $('edit-delete').addEventListener('click', function () {
    if (!confirm('Delete this transaction?')) return;
    msg($('edit-msg'), 'Deleting…');
    apiPost('delete', { id: state.editingId })
      .then(refresh)
      .then(function () {
        closeEdit(); renderWeek(); renderHistory(); toast('Deleted');
      })
      .catch(function (e) { msg($('edit-msg'), e.message, 'err'); });
  });

  // Settings
  $('save-budget').addEventListener('click', function () {
    var inputs = document.querySelectorAll('#settings-cats input');
    var cats = [];
    for (var i = 0; i < inputs.length; i++) {
      var v = parseFloat(String(inputs[i].value).replace(/[^0-9.\-]/g, ''));
      if (!isFinite(v) || v < 0) {
        return msg($('settings-msg'), 'Check the value for ' + inputs[i].dataset.cat, 'err');
      }
      cats.push({ name: inputs[i].dataset.cat, monthly: v });
    }
    msg($('settings-msg'), 'Saving…');
    apiPost('saveBudget', { categories: cats })
      .then(refresh)
      .then(function () {
        renderSettings(); renderWeek();
        msg($('settings-msg'), 'Saved.', 'ok');
        toast('Budgets updated');
      })
      .catch(function (e) { msg($('settings-msg'), e.message, 'err'); });
  });

  $('save-conn').addEventListener('click', function () {
    cfg.url = $('s-url').value.trim();
    cfg.secret = $('s-secret').value.trim();
    localStorage.setItem('wb.url', cfg.url);
    localStorage.setItem('wb.secret', cfg.secret);
    msg($('conn-msg'), 'Saved. Reloading…', 'ok');
    setTimeout(function () { location.reload(); }, 600);
  });
  $('test-conn').addEventListener('click', function () {
    var saved = { url: cfg.url, secret: cfg.secret };
    cfg.url = $('s-url').value.trim();
    cfg.secret = $('s-secret').value.trim();
    msg($('conn-msg'), 'Testing…');
    apiGet('ping')
      .then(function () { msg($('conn-msg'), 'Connected.', 'ok'); })
      .catch(function (e) {
        msg($('conn-msg'), 'Failed: ' + e.message, 'err');
        cfg.url = saved.url; cfg.secret = saved.secret;
      });
  });
}

// ── Boot ────────────────────────────────────────────────────────────────────
function boot() {
  bind();
  if (!configured()) {
    show('settings');
    renderSettings();
    msg($('conn-msg'), 'Enter your Apps Script URL and secret to get started.', 'err');
    return;
  }
  refresh()
    .then(function () {
      initWeekIndex();
      show('week');
      renderAddChips();
      $('f-date').value = state.today;
    })
    .catch(function (e) {
      show('settings');
      renderSettings();
      msg($('conn-msg'), 'Could not reach the sheet: ' + e.message, 'err');
    });
}

document.addEventListener('DOMContentLoaded', boot);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('./sw.js').catch(function () { /* offline shell is optional */ });
  });
}

})();
