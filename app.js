/* Study Lock: block timer, daily log, calendar and schedule editor. Data lives in Supabase behind an email and password sign-in. */
(function () {
  'use strict';

  var CFG = window.STUDY_LOCK_CONFIG || {};
  var IS_LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  // Installing as a phone app: Android and desktop Chrome offer a prompt; iOS has only Share > Add to Home Screen.
  var STANDALONE = !!((window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true);
  var IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var installEvt = null;
  var PASS_MIN = 8;
  var auth = { mode: 'in', email: '', password: '', busy: false, notice: null }; // sign-in form; kept out of S so the password never enters the render signature
  var BUCKET = 'study-resources', MAX_FILE = 50 * 1024 * 1024;
  var MIN_NOTE = 15, MIN_REASON = 10, MIN_RECALL = 30;
  var LS_LOCAL = 'studylock.local', LS_DRAFT = 'studylock.draft', LS_CHIME = 'studylock.chime', LS_UNSAVED = 'studylock.unsaved';
  // Subjects belong to the schedule. A schedule saved before subjects existed uses this list, so its blocks keep their names and colours.
  var LEGACY_SUBJECTS = [{ id: 'dsa', name: 'DSA', color: 1 }, { id: 'infra', name: 'Inference', color: 2 }, { id: 'design', name: 'System design', color: 3 }, { id: 'ops', name: 'Kubernetes', color: 4 }, { id: 'review', name: 'Review', color: 5 }];
  var COLORS = 6, MAX_SUBJECTS = 8;
  var MARKS = { off: 'Off day', interview: 'Interview', exam: 'Exam or contest', class: 'Class', deadline: 'Deadline', other: 'Marked' };
  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var VIEWS = { today: 'Today', calendar: 'Calendar', schedule: 'Schedule', log: 'Log', resources: 'Resources' };

  // ---------- Small helpers ----------
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function dateStr(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parseDate(s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(s, n) { var d = parseDate(s); d.setDate(d.getDate() + n); return dateStr(d); }
  function dayDiff(a, b) { return Math.round((parseDate(a) - parseDate(b)) / 86400000); }
  function fmtDate(s, long) { return parseDate(s).toLocaleDateString(undefined, long ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'short' }); }
  function fmtTime(ts) { return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  function fmtDur(min) { min = Math.round(min); var hh = Math.floor(min / 60), m = min % 60; return hh ? (hh + 'h ' + pad(m) + 'm') : (m + 'm'); }
  function fmtClock(ms) { var s = Math.max(0, Math.ceil(ms / 1000)); var hh = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return (hh ? hh + ':' + pad(m) : m) + ':' + pad(x); }
  function fmtOffset(min) { return Math.floor(min / 60) + ':' + pad(min % 60); }
  function fmtSize(n) { return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function newId() { return 'b' + Math.random().toString(36).slice(2, 9); }
  function now() { return Date.now(); }
  function todayStr() { return dateStr(new Date()); }
  function $(id) { return document.getElementById(id); }

  // Text is always added as text, never as markup.
  function h(tag, props) {
    var e = document.createElement(tag), k, val;
    for (k in (props || {})) {
      var v = props[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else if (k === 'value') val = v;
      else if (k === 'checked') e.checked = !!v;
      else if (k === 'style') e.style.cssText = v;
      else if (v === true) e.setAttribute(k, '');
      else e.setAttribute(k, v);
    }
    for (var i = 2; i < arguments.length; i++) add(e, arguments[i]);
    if (val != null) e.value = val;
    return e;
  }
  function add(e, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(e, x); }); return; }
    e.appendChild(c.nodeType ? c : document.createTextNode(String(c)));
  }
  function linkList(links) {
    var safe = (links || []).filter(function (l) { return /^https:\/\//.test(l[1]); });
    if (!safe.length) return null;
    return h('div', { class: 'links' }, safe.map(function (l) { return h('a', { href: l[1], target: '_blank', rel: 'noopener' }, l[0]); }));
  }
  function subjects() { return (S.schedule && S.schedule.subjects) || LEGACY_SUBJECTS; }
  function subjOf(id, list) {
    var l = list || subjects(), i;
    for (i = 0; i < l.length; i++) if (l[i].id === id) return l[i];
    for (i = 0; i < LEGACY_SUBJECTS.length; i++) if (LEGACY_SUBJECTS[i].id === id) return LEGACY_SUBJECTS[i];
    return null;
  }
  function nextColor(subs) { var order = [1, 2, 3, 4, 6, 5], i; for (i = 0; i < order.length; i++) if (!subs.some(function (x) { return x.color === order[i]; })) return order[i]; return subs.length % COLORS + 1; }
  // fallback: the subject name stored with a log entry, used if that subject was later removed
  function chip(track, fallback) { var x = subjOf(track); return h('span', { class: 'chip c-' + (x ? x.color : 5) }, x ? x.name : (fallback || (track === 'rest' ? 'Break' : 'Study'))); }
  function markChip(m) { return h('span', { class: 'chip m-' + m.type }, MARKS[m.type] || 'Marked'); }
  function btn(label, cls, onclick, disabled) { return h('button', { class: 'btn ' + (cls || ''), type: 'button', onclick: onclick, disabled: !!disabled }, label); }

  // ---------- Default schedule (a neutral template; your own plan is imported or edited in the Schedule view) ----------
  function sb_(title, track, minutes, task) { return { id: newId(), kind: 'study', track: track, title: title, minutes: minutes, task: task || '', links: [] }; }
  function bk_(minutes) { return { id: newId(), kind: 'break', track: 'rest', title: 'Break', minutes: minutes, task: 'Away from the screen.', links: [] }; }
  function defaultSchedule() {
    var week = {};
    for (var d = 1; d <= 5; d++) week[d] = [
      sb_('DSA practice', 'dsa', 90, 'Class notes first, then assignments, then practice problems.'), bk_(10),
      sb_('Inference and AI infrastructure', 'infra', 60, '45 minutes to learn, 15 to write notes from memory.'),
      sb_('System design', 'design', 60, 'One lesson or one problem breakdown, in course order.'), bk_(5),
      sb_('Recall', 'review', 15, 'Re-solve one problem from three days ago without looking.')];
    week[6] = [sb_('Class notes and assignments', 'dsa', 120, 'Rewrite the class notes, then solve every assignment.'),
      sb_('Timed system design', 'design', 60, '45 minutes drawing it yourself, 15 comparing with the reference.'),
      sb_('Hands-on lab', 'ops', 60, 'One hands-on lesson.')];
    week[0] = [sb_('Weekly contest', 'dsa', 90, 'Solve in order. No editorials during the contest.'),
      sb_('Upsolve', 'dsa', 45, 'Finish the first problem you could not solve.'),
      sb_('ML system design', 'design', 60, 'One lesson.'),
      sb_('Weekly review', 'review', 45, 'Make up a missed block, or re-solve three problems you got wrong this week.')];
    return { v: 2, subjects: clone(LEGACY_SUBJECTS), week: week };
  }
  function cleanSubjects(raw) {
    if (!Array.isArray(raw)) return clone(LEGACY_SUBJECTS);
    var seen = {}, out = [];
    raw.slice(0, MAX_SUBJECTS).forEach(function (x) {
      if (!x || typeof x !== 'object') return;
      var id = typeof x.id === 'string' && /^[A-Za-z0-9_-]{1,24}$/.test(x.id) && x.id !== 'rest' ? x.id : newId(); if (seen[id]) id = newId(); seen[id] = 1;
      var c = Math.round(+x.color); out.push({ id: id, name: String(x.name || '').trim().slice(0, 30) || 'Subject', color: c >= 1 && c <= COLORS ? c : out.length % COLORS + 1 });
    });
    return out.length ? out : clone(LEGACY_SUBJECTS);
  }
  var ID_RE = /^[A-Za-z0-9_-]{1,24}$/, MAX_DEPTH = 4;
  function cleanLibrary(raw) {
    var folders = [], links = [], ids = {};
    ((raw && Array.isArray(raw.folders)) ? raw.folders : []).slice(0, 300).forEach(function (f) {
      if (!f || typeof f.id !== 'string' || !ID_RE.test(f.id) || ids[f.id]) return;
      ids[f.id] = 1; folders.push({ id: f.id, name: String(f.name || '').trim().slice(0, 60) || 'Untitled', parent: typeof f.parent === 'string' ? f.parent : null });
    });
    folders.forEach(function (f) { if (f.parent && (!ids[f.parent] || f.parent === f.id)) f.parent = null; });
    folders.forEach(function (f) { var seen = {}, x = f; while (x && x.parent) { if (seen[x.id]) { f.parent = null; break; } seen[x.id] = 1; x = folders.filter(function (y) { return y.id === x.parent; })[0]; } }); // no loops
    ((raw && Array.isArray(raw.links)) ? raw.links : []).slice(0, 2000).forEach(function (l) {
      if (!l || !/^https?:\/\/\S+$/.test(String(l.url))) return;
      links.push({ id: typeof l.id === 'string' && ID_RE.test(l.id) ? l.id : newId(), folder: typeof l.folder === 'string' && ids[l.folder] ? l.folder : null, title: String(l.title || '').trim().slice(0, 140) || String(l.url).slice(0, 140), url: String(l.url).slice(0, 2000) });
    });
    return { folders: folders, links: links };
  }
  function cleanBlock(b, subs) {
    if (!Array.isArray(subs)) subs = subjects(); // also true when called from Array.map, which passes an index here
    var kind = b && b.kind === 'break' ? 'break' : 'study';
    var mins = Math.round(+(b && b.minutes)); if (!(mins >= 1)) mins = 30; if (mins > 600) mins = 600;
    var links = Array.isArray(b && b.links) ? b.links.filter(function (l) { return Array.isArray(l) && /^https:\/\//.test(String(l[1])); }).slice(0, 12)
      .map(function (l) { return [String(l[0] || l[1]).slice(0, 80), String(l[1]).slice(0, 500)]; }) : [];
    return { id: (b && typeof b.id === 'string' && b.id) || newId(), kind: kind, track: kind === 'break' ? 'rest' : (subs.some(function (x) { return x.id === b.track; }) ? b.track : subs[0].id),
      title: String((b && b.title) || (kind === 'break' ? 'Break' : 'Untitled block')).slice(0, 120), minutes: mins, task: String((b && b.task) || '').slice(0, 600), links: links };
  }
  function cleanSchedule(raw) {
    if (!raw || typeof raw !== 'object' || !raw.week) return null;
    var week = {}, seen = {}, subs = cleanSubjects(raw.subjects);
    for (var d = 0; d < 7; d++) {
      var list = raw.week[d]; if (!Array.isArray(list)) list = [];
      week[d] = list.slice(0, 40).map(function (b) { return cleanBlock(b, subs); }).map(function (b) { if (seen[b.id]) b.id = newId(); seen[b.id] = 1; return b; });
    }
    var out = { v: 2, subjects: subs, week: week };
    if (typeof raw.since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.since)) out.since = raw.since; // first day the plan counts from
    return out;
  }

  // ---------- State ----------
  var S = { screen: 'loading', user: null, mode: null, schedule: null, days: {}, library: { folders: [], links: [] }, fresh: false, saveError: null, authError: null, files: null, fileError: null, fileBusy: false };
  var ui = { view: 'today', breaking: false, showAll: false, open: {}, calMonth: null, calSel: null, mark: null, dayEdit: null, week: null, subs: null, setup: null, weekDirty: false, dow: new Date().getDay(), confirmDel: null, importMsg: null, lib: { folder: null, form: null, a: '', b: '', msg: null, err: null } };
  var drafts = { note: '', reason: '', recall: '' };
  var sb = null, writeChain = Promise.resolve(), pending = 0, audio = null, chimeAt = 0, lastSig = '', lastPhase = '', lastWd = '', lastToday = '';

  function isStudy(b) { return b.kind === 'study'; }
  function hasEntries(d) { return !!(d && d.entries && Object.keys(d.entries).length); }
  function tmpl(date) { var w = S.schedule && S.schedule.week; return (w && w[parseDate(date).getDay()]) || []; }
  function planOf(date) { var d = S.days[date]; return (d && d.plan) || tmpl(date); }
  function getDay(date) { var d = S.days[date] || {}; return { plan: d.plan || null, entries: d.entries || {}, active: d.active || null, recall: d.recall || null, mark: d.mark || null }; }
  function targetOf(date) { return planOf(date).filter(isStudy).reduce(function (a, b) { return a + b.minutes; }, 0); }
  function studiedMin(d) { var m = 0, k; for (k in (d.entries || {})) { var e = d.entries[k]; if (e.kind !== 'study') continue; m += e.status === 'done' ? e.minutes : (e.spentMin || 0); } return m; }
  function doneCount(d) { var n = 0, k; for (k in (d.entries || {})) if (d.entries[k].kind === 'study' && d.entries[k].status === 'done') n++; return n; }
  function hasNotes(d) { var k; for (k in (d.entries || {})) if (d.entries[k].learnt) return true; return false; }
  // The day being worked on: today, unless a block locked on an earlier day was never closed.
  // That block is finished first (its note is written), so no locked time is ever dropped.
  function workDate() {
    var t = todayStr(), td = S.days[t], open = null, k;
    if (td && (td.active || hasEntries(td))) return t;
    for (k in S.days) if (k < t && S.days[k].active && (!open || k > open)) open = k;
    return open || t;
  }
  function prevDate(before) {
    return Object.keys(S.days).filter(function (k) { if (k >= before) return false; var d = S.days[k], e; for (e in (d.entries || {})) if (d.entries[e].kind === 'study') return true; return false; }).sort().pop() || null;
  }
  function streak(wd) {
    var n = 0, d = wd, i;
    if (!(S.days[d] && doneCount(S.days[d]))) d = addDays(d, -1);
    for (i = 0; i < 400; i++) {
      var day = S.days[d];
      if (day && doneCount(day)) n++;
      else if (!(day && day.mark && day.mark.type === 'off')) break; // an off day does not break the streak
      d = addDays(d, -1);
    }
    return n;
  }
  // Missed blocks. A finished day counts from the day the plan started; an "Off day" mark excuses it.
  function sinceDate() {
    if (S.schedule && S.schedule.since) return S.schedule.since;
    var k, first = null; for (k in S.days) if ((hasEntries(S.days[k]) || S.days[k].active) && (!first || k < first)) first = k;
    return first || todayStr();
  }
  function missedOf(date, wd) { // study blocks planned for a past day that were never locked
    if (date >= wd || date >= todayStr() || date < sinceDate()) return [];
    var d = S.days[date] || {};
    if (d.mark && d.mark.type === 'off') return [];
    return planOf(date).filter(function (b) { return b.kind === 'study' && !(d.entries && d.entries[b.id]) && !(d.active && d.active.id === b.id); });
  }
  function missedLabel(date, miss) { return studiedMin(S.days[date] || {}) > 0 || doneCount(S.days[date] || {}) > 0 ? miss.length + ' missed' : 'Missed'; }
  function phaseOf(d) { return !d.active ? 'idle' : (now() < d.active.endsAt ? 'running' : 'ended'); }

  // ---------- Storage back ends ----------
  var Cloud = {
    loadAll: async function () {
      var a = await sb.from('study_schedule').select('data').eq('user_id', S.user.id).maybeSingle();
      if (a.error) throw a.error;
      var b = await sb.from('study_days').select('day,data').eq('user_id', S.user.id).order('day', { ascending: false }).limit(1000);
      if (b.error) throw b.error;
      var days = {}; (b.data || []).forEach(function (r) { days[r.day] = r.data || {}; });
      return { schedule: a.data ? a.data.data : null, days: days };
    },
    saveDay: async function (date, data) { var r = await sb.from('study_days').upsert({ user_id: S.user.id, day: date, data: data, updated_at: new Date().toISOString() }); if (r.error) throw r.error; },
    saveSchedule: async function (data) { var r = await sb.from('study_schedule').upsert({ user_id: S.user.id, data: data, updated_at: new Date().toISOString() }); if (r.error) throw r.error; },
    path: function (name, folder) { return S.user.id + '/' + (folder ? folder + '/' : '') + name; },
    listFiles: async function (folder) {
      var r = await sb.storage.from(BUCKET).list(S.user.id + (folder ? '/' + folder : ''), { limit: 1000, sortBy: { column: 'name', order: 'asc' } }); if (r.error) throw r.error;
      return (r.data || []).filter(function (f) { return f.id && f.name.charAt(0) !== '.'; }).map(function (f) { return { name: f.name, size: (f.metadata && f.metadata.size) || 0, at: f.updated_at || f.created_at }; });
    },
    upload: async function (file, name, folder) { var r = await sb.storage.from(BUCKET).upload(Cloud.path(name, folder), file, { upsert: true, contentType: file.type || 'application/octet-stream' }); if (r.error) throw r.error; },
    fileUrl: async function (name, folder) { var r = await sb.storage.from(BUCKET).createSignedUrl(Cloud.path(name, folder), 3600); if (r.error) throw r.error; return r.data.signedUrl; },
    removeFile: async function (name, folder) { var r = await sb.storage.from(BUCKET).remove([Cloud.path(name, folder)]); if (r.error) throw r.error; }
  };
  var Local = { // only used when the page is opened from localhost with no Supabase settings
    read: function () { try { return JSON.parse(localStorage.getItem(LS_LOCAL) || '{}') || {}; } catch (e) { return {}; } },
    write: function (o) { localStorage.setItem(LS_LOCAL, JSON.stringify(o)); },
    loadAll: async function () { var o = Local.read(); return { schedule: o.schedule || null, days: o.days || {} }; },
    saveDay: async function (date, data) { var o = Local.read(); o.days = o.days || {}; o.days[date] = data; Local.write(o); },
    saveSchedule: async function (data) { var o = Local.read(); o.schedule = data; Local.write(o); }
  };
  function store() { return S.mode === 'cloud' ? Cloud : Local; }
  function queue(fn) {
    pending++;
    writeChain = writeChain.then(fn).then(function () { S.saveError = null; }, function (e) { S.saveError = (e && (e.message || e.code)) || 'unknown error'; })
      .then(function () { pending--; render(true); });
  }
  // Days changed on this device that the account has not confirmed yet. They survive a reload and are sent again.
  function unsaved() { try { var o = JSON.parse(localStorage.getItem(LS_UNSAVED) || 'null'); return o && S.user && o.uid === S.user.id && o.days ? o.days : {}; } catch (e) { return {}; } }
  function setUnsaved(date, data) {
    if (S.mode !== 'cloud') return;
    try { var d = unsaved(); if (data) d[date] = data; else delete d[date];
      if (Object.keys(d).length) localStorage.setItem(LS_UNSAVED, JSON.stringify({ uid: S.user.id, days: d })); else localStorage.removeItem(LS_UNSAVED); } catch (e) {}
  }
  function saveDay(date) { // always sends the newest copy of that day
    queue(function () { var data = S.days[date]; return store().saveDay(date, data).then(function () { if (S.days[date] === data) setUnsaved(date, null); }); });
  }
  function resend() { var u = unsaved(), k; for (k in u) saveDay(k); }
  // The schedule row also carries the resource library (folders and saved links), so no extra table is needed.
  function settingsDoc() { var o = clone(S.schedule); o.library = S.library; return o; }
  function saveSettings() { queue(function () { return store().saveSchedule(settingsDoc()); }); }
  function mutateDay(date, fn) {
    var d = clone(getDay(date)); fn(d);
    if (!d.plan && (hasEntries(d) || d.active)) d.plan = clone(tmpl(date)); // freeze the plan once the day has started
    var out = {}; ['plan', 'active', 'recall', 'mark'].forEach(function (k) { if (d[k]) out[k] = d[k]; });
    if (hasEntries(d)) out.entries = d.entries;
    out.target = (d.plan || tmpl(date)).filter(isStudy).reduce(function (a, b) { return a + b.minutes; }, 0);
    S.days[date] = out; setUnsaved(date, out);
    saveDay(date);
    render(true);
  }
  async function reload() {
    var all = await store().loadAll(), u = S.mode === 'cloud' ? unsaved() : {}, k;
    S.days = all.days;
    for (k in u) { S.days[k] = u[k]; saveDay(k); } // this device's unsent changes win and are sent again
    S.schedule = cleanSchedule(all.schedule);
    S.fresh = !S.schedule; // no plan saved yet: the app opens on the plan setup
    S.library = cleanLibrary(all.schedule && all.schedule.library);
    if (!S.schedule) { S.schedule = defaultSchedule(); }
  }
  function loadDraft(key) { try { var d = JSON.parse(localStorage.getItem(LS_DRAFT) || 'null'); return d && d.key === key ? d.text : ''; } catch (e) { return ''; } }
  function storeDraft(key, text) { try { localStorage.setItem(LS_DRAFT, JSON.stringify({ key: key, text: text })); } catch (e) {} }

  // ---------- Block actions ----------
  function startBlock(block) {
    var wd = workDate(); if (getDay(wd).active) return;
    drafts.note = ''; drafts.reason = ''; ui.breaking = false; scheduleChime(block.minutes * 60);
    mutateDay(wd, function (d) { var t = now(); d.active = { id: block.id, startedAt: t, endsAt: t + block.minutes * 60000 }; });
  }
  function skipBreak(block) { mutateDay(workDate(), function (d) { d.entries[block.id] = { kind: 'break', track: 'rest', title: block.title, minutes: block.minutes, status: 'skipped', endedAt: now() }; }); }
  function closeBlock(block, text) {
    var wd = workDate(), a = getDay(wd).active; if (!a || a.id !== block.id) return;
    drafts.note = ''; storeDraft('', ''); stopChime();
    mutateDay(wd, function (d) {
      var t = now(), e = { kind: block.kind, track: block.track, title: block.title, minutes: block.minutes, status: 'done', startedAt: a.startedAt, endedAt: Math.min(t, a.endsAt) };
      if (block.kind === 'study' && subjOf(block.track)) e.subject = subjOf(block.track).name;
      if (block.kind === 'study') e.learnt = text.trim(); else if (t < a.endsAt) e.spentMin = Math.round((t - a.startedAt) / 60000);
      d.entries[block.id] = e; d.active = null;
    });
  }
  function breakLock(block, reason, text) {
    var wd = workDate(), a = getDay(wd).active; if (!a || a.id !== block.id) return;
    var note = (text || '').trim(); drafts.note = ''; drafts.reason = ''; ui.breaking = false; storeDraft('', ''); stopChime();
    mutateDay(wd, function (d) {
      var t = now();
      d.entries[block.id] = { kind: block.kind, track: block.track, title: block.title, minutes: block.minutes, status: 'broken', startedAt: a.startedAt, endedAt: t,
        spentMin: Math.max(0, Math.round((Math.min(t, a.endsAt) - a.startedAt) / 60000)), reason: reason.trim(), learnt: note };
      if (block.kind === 'study' && subjOf(block.track)) d.entries[block.id].subject = subjOf(block.track).name;
      d.active = null;
    });
  }
  function saveRecall(text, about) { drafts.recall = ''; mutateDay(workDate(), function (d) { d.recall = { text: text.trim(), about: about, at: now() }; }); }

  // ---------- Chime (started only from the Lock click) ----------
  function chimeOn() { try { return localStorage.getItem(LS_CHIME) !== '0'; } catch (e) { return true; } }
  function scheduleChime(seconds) {
    stopChime(); if (!chimeOn()) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; audio = new AC(); chimeAt = audio.currentTime + seconds;
      [0, 0.45, 0.9].forEach(function (off) {
        var o = audio.createOscillator(), g = audio.createGain(), t0 = audio.currentTime + seconds + off;
        o.type = 'sine'; o.frequency.value = 880;
        g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.25, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.35);
        o.connect(g); g.connect(audio.destination); o.start(t0); o.stop(t0 + 0.4);
      });
    } catch (e) { audio = null; }
  }
  function stopChime() { try { if (audio) audio.close(); } catch (e) {} audio = null; }
  // Called when the clock reaches zero. If the chime booked at the Lock click is gone (page reloaded) or its
  // audio clock was paused in the background, ring now. Browsers may still refuse sound without a tap on the page.
  function ringIfSilent() {
    if (!chimeOn()) return;
    if (audio && audio.state === 'running' && audio.currentTime >= chimeAt - 1) return;
    scheduleChime(0); try { if (audio && audio.state === 'suspended') audio.resume(); } catch (e) {}
  }

  // ---------- Render ----------
  function go(view) { ui.view = view; ui.setup = null; try { history.replaceState(null, '', '#' + view); } catch (e) {} if (view === 'resources') loadFiles(); render(true); window.scrollTo(0, 0); }

  function render(force) {
    var wd = S.screen === 'app' ? workDate() : '', phase = S.screen === 'app' ? phaseOf(getDay(wd)) : '';
    var sig = JSON.stringify([S, ui, wd, phase, pending]);
    if (!force && sig === lastSig) return;
    lastSig = sig; lastPhase = phase; lastWd = wd; lastToday = todayStr();
    var root = $('root'), act = document.activeElement, focusId = act && act.id, selS = null, selE = null;
    if (focusId && (act.tagName === 'TEXTAREA' || (act.tagName === 'INPUT' && act.type === 'text'))) { try { selS = act.selectionStart; selE = act.selectionEnd; } catch (e) {} }
    root.textContent = '';
    if (S.screen !== 'app') { add(root, gateView()); return; }
    add(root, [barView(), h('main', { class: 'wrap' }, alertView(),
      S.fresh || ui.setup ? setupView() : ui.view === 'calendar' ? calendarView(wd) : ui.view === 'schedule' ? scheduleView() : ui.view === 'log' ? logView(wd) : ui.view === 'resources' ? resourcesView() : todayView(wd), footView())]);
    if (focusId) { var el = $(focusId); if (el && el !== document.activeElement) { el.focus(); if (selS != null && el.setSelectionRange) { try { el.setSelectionRange(selS, selE); } catch (e) {} } } }
    tick();
  }

  function gateView() {
    var card = h('div', { class: 'card' }, h('h1', null, 'Study Lock'));
    if (S.screen === 'loading') add(card, h('p', { class: 'muted' }, 'Loading…'));
    else if (S.screen === 'setup') add(card, [
      h('p', null, 'This site is not connected to its database yet.'),
      h('ol', null, h('li', null, 'Create a Supabase project and run setup.sql in its SQL Editor.'), h('li', null, 'Keep the Email sign-in provider switched on for the project.'),
        h('li', null, 'Put the project URL and publishable key in config.js, then push.')),
      h('p', { class: 'muted' }, 'The full steps are in SETUP.md next to the site folder on your Mac.')]);
    else if (S.screen === 'signin') add(card, authForm());
    else if (S.screen === 'newpass') add(card, newPassForm());
    else if (S.screen === 'denied') add(card, [
      h('p', null, 'This account is not on the allowed list for this site.'),
      h('p', { class: 'muted' }, 'Signed in as ' + ((S.user && S.user.email) || 'an unknown account') + '. If this is your account, add its address to the study_allowed table in Supabase.'),
      btn('Sign out', 'quiet', signOut)]);
    else if (S.screen === 'broken' && navigator.onLine === false) add(card, [
      h('p', null, 'You are offline.'),
      h('p', { class: 'muted' }, 'Study Lock needs a connection to load and save your log. It will reload by itself when the connection is back.'),
      h('div', { class: 'row' }, btn('Try again', '', function () { location.reload(); }))]);
    else if (S.screen === 'broken') add(card, [
      h('p', null, 'You are signed in, but the database did not answer as expected.'),
      h('p', { class: 'alert' }, S.authError || 'Unknown error'),
      h('p', { class: 'muted' }, 'This usually means setup.sql has not been run in the Supabase SQL Editor yet.'),
      h('div', { class: 'row' }, btn('Try again', '', function () { location.reload(); }), btn('Sign out', 'quiet', signOut))]);
    return h('div', { class: 'gate' }, card);
  }
  function authForm() {
    var up = auth.mode === 'up', forgot = auth.mode === 'forgot', hint = installView();
    var to = function (mode) { return function () { auth.mode = mode; auth.notice = null; S.authError = null; render(true); }; };
    var link = function (label, mode) { return h('button', { class: 'linkbtn', type: 'button', disabled: auth.busy, onclick: to(mode) }, label); };
    return h('form', { class: 'authform', novalidate: true, onsubmit: submitAuth },
      h('p', { class: 'muted' }, forgot ? 'Enter your account email to get a link for setting a new password.' : up ? 'Create an account with your email and a password.' : 'Sign in with your email and password.'),
      h('div', { class: 'field' }, h('label', { for: 'auth-email' }, 'Email'),
        h('input', { id: 'auth-email', type: 'email', name: 'email', autocomplete: 'username', inputmode: 'email', autocapitalize: 'none', spellcheck: 'false', value: auth.email, oninput: function (ev) { auth.email = ev.target.value; } })),
      forgot ? null : h('div', { class: 'field' }, h('label', { for: 'auth-pass' }, 'Password'),
        h('input', { id: 'auth-pass', type: 'password', name: 'password', autocomplete: up ? 'new-password' : 'current-password', value: auth.password, oninput: function (ev) { auth.password = ev.target.value; } }),
        up ? h('span', { class: 'hint' }, 'At least ' + PASS_MIN + ' characters.') : h('span', null, link('Forgot password?', 'forgot'))),
      S.authError ? h('p', { class: 'alert', role: 'alert' }, S.authError) : null,
      auth.notice ? h('p', { class: 'note', role: 'status' }, auth.notice) : null,
      h('button', { class: 'btn', type: 'submit', disabled: auth.busy }, auth.busy ? 'Please wait…' : forgot ? 'Send reset link' : up ? 'Create account' : 'Sign in'),
      h('p', { class: 'muted' }, forgot ? 'Remembered it? ' : up ? 'Already have an account? ' : 'New here? ', forgot || up ? link('Sign in', 'in') : link('Create an account', 'up')),
      hint ? h('p', { class: 'muted' }, hint) : null);
  }
  // Shown after opening the link from a password-reset email.
  function newPassForm() {
    return h('form', { class: 'authform', novalidate: true, onsubmit: submitNewPass },
      h('p', { class: 'muted' }, 'Choose a new password for ' + ((S.user && S.user.email) || 'your account') + '.'),
      h('div', { class: 'field' }, h('label', { for: 'new-pass' }, 'New password'),
        h('input', { id: 'new-pass', type: 'password', name: 'new-password', autocomplete: 'new-password', value: auth.password, oninput: function (ev) { auth.password = ev.target.value; } }),
        h('span', { class: 'hint' }, 'At least ' + PASS_MIN + ' characters.')),
      S.authError ? h('p', { class: 'alert', role: 'alert' }, S.authError) : null,
      h('button', { class: 'btn', type: 'submit', disabled: auth.busy }, auth.busy ? 'Please wait…' : 'Save password and continue'));
  }
  function submitNewPass(ev) {
    ev.preventDefault();
    if (auth.busy) return;
    var pw = auth.password; S.authError = null;
    if (pw.length < PASS_MIN) { S.authError = 'Choose a password of at least ' + PASS_MIN + ' characters.'; render(true); return; }
    auth.busy = true; render(true);
    sb.auth.updateUser({ password: pw }).then(function (r) {
      auth.busy = false;
      if (r.error) { S.authError = authMessage(r.error); render(true); return; }
      auth.password = ''; S.screen = 'loading'; render(true); enter();
    }, function (e) { auth.busy = false; S.authError = navigator.onLine === false ? 'You are offline. Connect and try again.' : ((e && e.message) || 'Could not reach the server.'); render(true); });
  }
  function authMessage(err) {
    var m = (err && err.message) || '';
    if (/invalid login credentials/i.test(m)) return 'Wrong email or password.';
    if (/email not confirmed/i.test(m)) return 'Confirm your email first: open the link in the confirmation email, then sign in.';
    if (/already registered/i.test(m)) return 'This email already has an account. Sign in instead.';
    if ((err && err.status === 429) || /rate limit/i.test(m)) return 'Too many attempts. Wait a few minutes and try again.';
    if (/not authorized/i.test(m)) return 'This site cannot send email to that address yet.';
    if (/signups? (are )?(not allowed|disabled)/i.test(m)) return 'Creating accounts is switched off for this site.';
    return m || 'Something went wrong. Try again.';
  }
  function submitAuth(ev) {
    ev.preventDefault();
    if (auth.busy) return;
    var up = auth.mode === 'up', forgot = auth.mode === 'forgot', email = auth.email.trim(), pw = auth.password;
    S.authError = null; auth.notice = null;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) S.authError = 'Enter a valid email address.';
    else if (forgot) { /* email only */ }
    else if (!pw) S.authError = 'Enter your password.';
    else if (up && pw.length < PASS_MIN) S.authError = 'Choose a password of at least ' + PASS_MIN + ' characters.';
    if (S.authError) { render(true); return; }
    auth.busy = true; render(true);
    if (forgot) {
      sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }).then(function (r) {
        auth.busy = false;
        if (r.error) S.authError = authMessage(r.error);
        else { auth.mode = 'in'; auth.notice = 'If ' + email + ' has an account, a link to set a new password is on its way. Open the link, then choose your new password.'; }
        render(true);
      }, function (e) { auth.busy = false; S.authError = navigator.onLine === false ? 'You are offline. Connect and try again.' : ((e && e.message) || 'Could not reach the server.'); render(true); });
      return;
    }
    var call = up ? sb.auth.signUp({ email: email, password: pw, options: { emailRedirectTo: location.origin + location.pathname } })
                  : sb.auth.signInWithPassword({ email: email, password: pw });
    call.then(function (r) {
      if (r.error) { auth.busy = false; S.authError = authMessage(r.error); render(true); return; }
      auth.password = '';
      if (r.data && r.data.session) return; // signed in: the auth listener in start() loads the app
      auth.busy = false; auth.mode = 'in';
      var u = r.data && r.data.user;
      if (u && u.identities && u.identities.length === 0) S.authError = 'This email already has an account. Sign in instead.';
      else auth.notice = 'Account created. Open the confirmation email sent to ' + email + ', then come back here and sign in.';
      render(true);
    }, function (e) {
      auth.busy = false; S.authError = navigator.onLine === false ? 'You are offline. Connect and try again.' : ((e && e.message) || 'Could not reach the server.'); render(true);
    });
  }
  function barView() {
    return h('header', { class: 'bar' }, h('span', { class: 'brand' }, 'Study Lock'),
      S.fresh ? h('span', { style: 'flex:1' }) : h('nav', { 'aria-label': 'Views' }, Object.keys(VIEWS).map(function (v) {
        return h('button', { class: 'tab', type: 'button', 'aria-current': ui.view === v ? 'page' : null, onclick: function () { go(v); } }, VIEWS[v]); })),
      h('span', { class: 'who' }, S.mode === 'cloud' ? S.user.email : 'Local preview'),
      S.mode === 'cloud' ? h('button', { class: 'out', type: 'button', onclick: signOut }, 'Sign out') : null);
  }
  function alertView() {
    if (S.saveError) return h('p', { class: 'alert' }, 'The last change has not reached your account yet (' + S.saveError + '). Changes to your day are kept on this device and sent again when the connection is back. A weekly schedule change needs saving again.');
    if (S.mode === 'local') return h('p', { class: 'note' }, 'Local preview: nothing is sent to a database, and data stays in this browser.');
    return null;
  }
  function footView() {
    var c = h('input', { type: 'checkbox', id: 'chime', checked: chimeOn(), onchange: function (ev) { try { localStorage.setItem(LS_CHIME, ev.target.checked ? '1' : '0'); } catch (e) {} } });
    return h('footer', { class: 'foot' }, h('span', null, pending ? 'Saving…' : (S.mode === 'cloud' ? 'All changes are saved to your account.' : 'Saved in this browser only.')),
      installView(), h('label', { for: 'chime' }, c, ' Chime when a block ends'));
  }
  function installView() {
    if (STANDALONE) return null;
    if (installEvt) return h('button', { class: 'btn quiet small', type: 'button', onclick: function () { var e = installEvt; installEvt = null; e.prompt(); render(true); } }, 'Install as an app');
    if (IS_IOS) return h('span', null, 'To install on this phone: tap Share, then Add to Home Screen.');
    return null;
  }
  function counter(len, min) { return h('span', { class: 'count' }, len >= min ? 'Ready to save' : (min - len) + ' more characters needed'); }
  function setCount(el, len, min) { el.textContent = len >= min ? 'Ready to save' : (min - len) + ' more characters needed'; }
  function noteField(id, labelText, placeholder, value, oninput) { return h('div', { class: 'field' }, h('label', { for: id }, labelText), h('textarea', { id: id, placeholder: placeholder, value: value, oninput: oninput })); }

  // ----- Today -----
  function todayView(wd) {
    var day = getDay(wd), plan = planOf(wd), pd = prevDate(wd), prev = pd ? getDay(pd) : null;
    var stat = function (l, v) { return h('div', null, h('dt', null, l), h('dd', null, v)); }, n = streak(wd);
    var top = h('div', { class: 'top' },
      h('div', null, h('h1', null, fmtDate(wd, true)), h('p', { class: 'dateline' }, day.mark ? [markChip(day.mark), day.mark.note ? ' ' + day.mark.note : null] : (wd !== todayStr() ? (phaseOf(day) === 'running' ? 'Continuing a block locked before midnight' : 'A block locked on this day is still open. Close it to move on to today.') : (targetOf(wd) ? fmtDur(targetOf(wd)) + ' planned, in order.' : 'Nothing planned today.')))),
      h('dl', { class: 'stats' }, stat('Studied today', fmtDur(studiedMin(day)) + ' of ' + fmtDur(targetOf(wd))), stat('Blocks closed', doneCount(day) + ' of ' + plan.filter(isStudy).length), stat('Streak', n + (n === 1 ? ' day' : ' days'))));
    return [top, missedNote(wd), nowPanel(day, plan, wd, pd, prev), h('div', { class: 'cols' }, todayPanel(day, plan, wd), h('div', { style: 'display:flex;flex-direction:column;gap:22px;min-width:0' }, prevPanel(day, pd, prev, wd), upcomingPanel(wd)))];
  }

  function nowPanel(day, plan, wd, pd, prev) {
    var n = h('section', { class: 'panel now' }), phase = phaseOf(day);
    var block = day.active && plan.filter(function (b) { return b.id === day.active.id; })[0];
    if (day.active && !block) block = { id: day.active.id, kind: 'study', track: 'review', title: 'Locked block', minutes: Math.round((day.active.endsAt - day.active.startedAt) / 60000), task: '', links: [] };

    if (phase === 'running') {
      n.className = 'panel now locked';
      var key = wd + '/' + block.id; if (!drafts.note) drafts.note = loadDraft(key);
      add(n, [h('p', { class: 'eyebrow' }, 'Locked', chip(block.track)), h('h3', null, block.title),
        h('div', { class: 'clock', id: 'clock', role: 'timer' }, fmtClock(day.active.endsAt - now())), h('div', { class: 'pbar' }, h('i', { id: 'barfill' })),
        h('p', { class: 'sub' }, 'Started ' + fmtTime(day.active.startedAt) + '. Unlocks at ' + fmtTime(day.active.endsAt) + '. No other block can start until then.'),
        block.task ? h('p', { class: 'task' }, block.task) : null, linkList(block.links)]);
      if (block.kind === 'break') { add(n, h('div', { class: 'row' }, btn('End break now', 'quiet', function () { closeBlock(block, ''); }))); return n; }
      add(n, noteField('note', 'Notes as you go', 'Jot points here. They become your “what I learnt” entry when the block ends.', drafts.note, function (ev) { drafts.note = ev.target.value; storeDraft(key, drafts.note); }));
      if (!ui.breaking) add(n, h('div', { class: 'row' }, btn('Break the lock…', 'quiet', function () { ui.breaking = true; render(true); })));
      else {
        var rc = counter(drafts.reason.trim().length, MIN_REASON), bb = btn('Break lock and record it', 'danger', function () { breakLock(block, drafts.reason, drafts.note); }, drafts.reason.trim().length < MIN_REASON);
        add(n, [noteField('reason', 'Why are you stopping early? This is saved in your log as a broken block.', 'For example: urgent call from work', drafts.reason,
          function (ev) { drafts.reason = ev.target.value; var l = drafts.reason.trim().length; bb.disabled = l < MIN_REASON; setCount(rc, l, MIN_REASON); }),
          h('div', { class: 'row' }, bb, btn('Keep studying', 'quiet', function () { ui.breaking = false; drafts.reason = ''; render(true); }), rc)]);
      }
      return n;
    }
    if (phase === 'ended') {
      if (block.kind === 'break') { add(n, [h('p', { class: 'eyebrow' }, 'Break over'), h('h3', null, 'Back to work'), h('div', { class: 'row' }, btn('Continue to the next block', '', function () { closeBlock(block, ''); }))]); return n; }
      var key2 = wd + '/' + block.id; if (!drafts.note) drafts.note = loadDraft(key2);
      var c = counter(drafts.note.trim().length, MIN_NOTE), sbtn = btn('Save and close block', '', function () { closeBlock(block, drafts.note); }, drafts.note.trim().length < MIN_NOTE);
      add(n, [h('p', { class: 'eyebrow' }, 'Time is up', chip(block.track)), h('h3', null, block.title + ': what did you learn?'),
        h('p', { class: 'sub' }, fmtDur(block.minutes) + ' locked, ' + fmtTime(day.active.startedAt) + ' to ' + fmtTime(day.active.endsAt) + '. The next block stays closed until this is written.'),
        noteField('note', 'What I learnt', 'Problems solved, the idea behind each, and one thing you got wrong.', drafts.note,
          function (ev) { drafts.note = ev.target.value; storeDraft(key2, drafts.note); var l = drafts.note.trim().length; sbtn.disabled = l < MIN_NOTE; setCount(c, l, MIN_NOTE); }),
        h('div', { class: 'row' }, sbtn, c)]);
      return n;
    }
    var next = plan.filter(function (b) { return !day.entries[b.id]; })[0];
    if (!plan.length) { add(n, [h('p', { class: 'eyebrow' }, 'Now'), h('h3', null, 'No blocks are planned for today'), h('div', { class: 'row' }, btn('Change today’s schedule', '', function () { editDay(wd); }))]); return n; }
    if (!next) { add(n, [h('p', { class: 'eyebrow' }, 'Now'), h('h3', null, 'Today is closed'), h('p', { class: 'sub' }, fmtDur(studiedMin(day)) + ' studied across ' + doneCount(day) + ' closed blocks. Tomorrow starts with recalling what you wrote today.')]); return n; }
    if (next.kind === 'study' && prev && hasNotes(prev) && !day.recall) {
      var c2 = counter(drafts.recall.trim().length, MIN_RECALL), rb = btn('Save recall and show my notes', '', function () { saveRecall(drafts.recall, pd); }, drafts.recall.trim().length < MIN_RECALL);
      add(n, [h('p', { class: 'eyebrow' }, 'Before you start'), h('h3', null, 'What did you learn on ' + fmtDate(pd) + '?'),
        h('p', { class: 'sub' }, 'Write it from memory. Your notes from that day stay hidden until you save this, then you can compare the two.'),
        noteField('recall', 'From memory', 'Topics, the key idea of each, anything you remember getting wrong.', drafts.recall,
          function (ev) { drafts.recall = ev.target.value; var l = drafts.recall.trim().length; rb.disabled = l < MIN_RECALL; setCount(c2, l, MIN_RECALL); }),
        h('div', { class: 'row' }, rb, c2)]);
      return n;
    }
    if (next.kind === 'break') {
      add(n, [h('p', { class: 'eyebrow' }, 'Next'), h('h3', null, fmtDur(next.minutes) + ' break'), h('p', { class: 'task' }, next.task),
        h('div', { class: 'row' }, btn('Start ' + next.minutes + ' minute break', '', function () { startBlock(next); }), btn('Skip break', 'quiet', function () { skipBreak(next); }))]);
      return n;
    }
    add(n, [h('p', { class: 'eyebrow' }, 'Next', chip(next.track)), h('h3', null, next.title), next.task ? h('p', { class: 'task' }, next.task) : null, linkList(next.links),
      h('div', { class: 'row' }, btn('Lock ' + fmtDur(next.minutes), '', function () { startBlock(next); }), h('span', { class: 'count' }, 'Once locked, the timer cannot be paused and blocks cannot be reordered.'))]);
    return n;
  }

  function blockRows(day, plan, showState) {
    var ul = h('ul', { class: 'blocks' }), off = 0, nextId = null;
    plan.forEach(function (b) { if (!nextId && !day.entries[b.id] && !(day.active && day.active.id === b.id)) nextId = b.id; });
    plan.forEach(function (b) {
      var e = day.entries[b.id], live = day.active && day.active.id === b.id, pill = null;
      if (showState) {
        if (live) pill = h('span', { class: 'pill live' }, now() < day.active.endsAt ? 'Locked now' : 'Needs a note');
        else if (e && e.status === 'done') pill = h('span', { class: 'pill done' }, b.kind === 'break' ? 'Taken' : 'Closed');
        else if (e && e.status === 'broken') pill = h('span', { class: 'pill broken' }, 'Broken at ' + (e.spentMin || 0) + ' min');
        else if (e && e.status === 'skipped') pill = h('span', { class: 'pill' }, 'Skipped');
        else if (b.id === nextId && !day.active) pill = h('span', { class: 'pill next' }, 'Next');
        else pill = h('span', { class: 'pill' }, 'Waiting');
      } else pill = h('span', { class: 'when' }, fmtDur(b.minutes));
      var li = h('li', { class: b.kind === 'break' ? 'break' : '' }, h('span', { class: 'when' }, fmtOffset(off) + '–' + fmtOffset(off + b.minutes)),
        h('span', null, h('span', { class: 'name' }, b.title), b.kind === 'study' ? [' ', chip(b.track)] : null), pill);
      if (showState && e && e.learnt) add(li, h('p', { class: 'note' }, e.learnt));
      if (showState && e && e.status === 'broken' && e.reason) add(li, h('p', { class: 'note' }, 'Reason: ' + e.reason));
      add(ul, li); off += b.minutes;
    });
    return ul;
  }
  function missedNote(wd) {
    var days = [], i; for (i = 1; i <= 7; i++) { var ds = addDays(wd, -i); if (missedOf(ds, wd).length) days.push(ds); }
    if (!days.length) return null;
    return h('p', { class: 'alert' }, days.length === 1 ? 'Missed blocks on ' + fmtDate(days[0]) + '. ' : 'Missed blocks on ' + days.length + ' of the last 7 days, most recently ' + fmtDate(days[0]) + '. ',
      'They are marked in the Calendar and the Log. If a day was a planned day off, mark it as Off day in the Calendar.');
  }
  function todayPanel(day, plan, wd) {
    return h('section', { class: 'panel' }, h('div', { class: 'calhead' }, h('h2', null, 'Today’s blocks'), btn('Change today’s schedule', 'quiet small', function () { editDay(wd); }, !!day.active)),
      plan.length ? blockRows(day, plan, true) : h('p', { class: 'muted' }, 'Nothing planned.'));
  }
  function entryList(d, hideNotes) {
    var keys = Object.keys(d.entries || {}).filter(function (k) { return d.entries[k].kind === 'study'; }).sort(function (a, b) { return (d.entries[a].startedAt || 0) - (d.entries[b].startedAt || 0); });
    var out = keys.map(function (k) {
      var e = d.entries[k];
      var pill = e.status === 'done' ? h('span', { class: 'pill done' }, 'Closed · ' + fmtDur(e.minutes)) : h('span', { class: 'pill broken' }, 'Broken at ' + (e.spentMin || 0) + ' of ' + e.minutes + ' min');
      return h('div', { class: 'entry' }, h('div', { class: 'head' }, chip(e.track, e.subject), h('span', { class: 'title' }, e.title), pill),
        hideNotes ? h('p', { class: 'text empty' }, 'Hidden until you write today’s recall.') : (e.learnt ? h('p', { class: 'text' }, e.learnt) : h('p', { class: 'text empty' }, 'No note written.')),
        (!hideNotes && e.status === 'broken' && e.reason) ? h('p', { class: 'text empty' }, 'Reason for stopping: ' + e.reason) : null);
    });
    return out;
  }
  function prevPanel(day, pd, prev, wd) {
    var p = h('section', { class: 'panel' });
    if (!prev) { add(p, [h('h2', null, 'Previous day'), h('p', { class: 'muted' }, 'Nothing logged before today. From tomorrow this panel shows what you wrote the day before, and asks you to recall it first.')]); return p; }
    var gap = dayDiff(wd, pd);
    add(p, [h('h2', null, gap === 1 ? 'Yesterday' : 'Last study day'), h('p', { class: 'muted' }, fmtDate(pd) + (gap > 1 ? ', ' + gap + ' days ago' : '') + ' · ' + fmtDur(studiedMin(prev)) + ' studied')]);
    if (day.recall) add(p, h('div', { class: 'recallbox' }, h('span', { class: 'eyebrow' }, 'What you recalled today'), h('p', { class: 'text' }, day.recall.text)));
    add(p, h('div', null, entryList(prev, hasNotes(prev) && !day.recall)));
    return p;
  }
  function upcomingPanel(wd) {
    var keys = Object.keys(S.days).filter(function (k) { return k > wd && S.days[k].mark; }).sort().slice(0, 4);
    if (!keys.length) return null;
    return h('section', { class: 'panel' }, h('h2', null, 'Coming up'), h('ul', { class: 'upcoming' }, keys.map(function (k) {
      var m = S.days[k].mark, n = dayDiff(k, wd);
      return h('li', null, markChip(m), ' ', fmtDate(k), ' · in ' + n + (n === 1 ? ' day' : ' days'), m.note ? [h('br'), h('span', { class: 'muted' }, m.note)] : null);
    })));
  }

  // ----- Log -----
  function logView(wd) {
    var s = h('section', { class: 'panel' }, h('h2', null, 'Last 14 days'));
    var strip = h('div', { class: 'strip', role: 'img', 'aria-label': 'Minutes studied on each of the last 14 days' });
    for (var i = 13; i >= 0; i--) {
      var ds = addDays(wd, -i), d = S.days[ds], m = d ? studiedMin(d) : 0, target = (d && d.target) || targetOf(ds) || 240, frac = Math.min(1, m / target);
      var missN = missedOf(ds, wd).length;
      add(strip, h('div', { class: 'day' + (i === 0 ? ' today' : ''), title: fmtDate(ds) + ': ' + fmtDur(m) + ' of ' + fmtDur(target) + (missN ? ', ' + missN + ' missed' : '') },
        h('div', { class: 'col' }, h('i', { class: m <= 0 ? (missN ? 'miss' : 'none') : (frac >= 1 ? 'full' : ''), style: 'height:' + Math.round(frac * 100) + '%' })),
        h('span', { class: 'lab' }, parseDate(ds).toLocaleDateString(undefined, { weekday: 'narrow' }) + ' ' + parseDate(ds).getDate())));
    }
    add(s, [strip, h('p', { class: 'legend' }, h('span', { style: '--k: var(--good)' }, 'Full day'), h('span', { style: '--k: var(--accent)' }, 'Part of the day'), h('span', { style: '--k: var(--bad)' }, 'Missed'), h('span', { style: '--k: var(--line)' }, 'Nothing planned'))]);
    var list = h('section', { class: 'panel' }, h('h2', null, 'Daily log'));
    var keys = Object.keys(S.days).filter(function (k) { return hasEntries(S.days[k]) || S.days[k].recall; }), inList = {}, j;
    keys.forEach(function (k) { inList[k] = 1; });
    for (j = 1; j <= 90; j++) { var md = addDays(wd, -j); if (!inList[md] && missedOf(md, wd).length) keys.push(md); } // days with nothing locked at all
    keys.sort().reverse();
    if (!keys.length) add(list, h('p', { class: 'muted' }, 'No blocks closed yet. Each closed block and its note is listed here by day.'));
    (ui.showAll ? keys : keys.slice(0, 10)).forEach(function (k, idx) {
      var d = getDay(k), open = ui.open[k] != null ? ui.open[k] : idx === 0;
      var broken = Object.keys(d.entries).filter(function (x) { return d.entries[x].status === 'broken'; }).length, miss = missedOf(k, wd);
      add(list, h('details', { class: 'dayrow', open: open, ontoggle: function (ev) { ui.open[k] = ev.target.open; } },
        h('summary', null, h('span', { class: 'dname' }, fmtDate(k)), h('span', { class: 'dmins' }, fmtDur(studiedMin(d)) + ' of ' + fmtDur((S.days[k] && S.days[k].target) || targetOf(k) || 240)),
          hasEntries(d) ? h('span', { class: 'pill done' }, doneCount(d) + ' closed') : null, broken ? h('span', { class: 'pill broken' }, broken + ' broken') : null,
          miss.length ? h('span', { class: 'pill broken' }, missedLabel(k, miss)) : null, d.mark ? markChip(d.mark) : null),
        h('div', { class: 'body' }, d.recall ? h('div', { class: 'entry' }, h('div', { class: 'head' }, h('span', { class: 'title' }, 'Recall of ' + (d.recall.about ? fmtDate(d.recall.about) : 'the day before'))), h('p', { class: 'text' }, d.recall.text)) : null, entryList(d, false),
          miss.map(function (b) { return h('div', { class: 'entry' }, h('div', { class: 'head' }, chip(b.track), h('span', { class: 'title' }, b.title), h('span', { class: 'pill broken' }, 'Missed · ' + fmtDur(b.minutes))), h('p', { class: 'text empty' }, 'Not locked that day.')); }))));
    });
    if (keys.length > 10) add(list, h('div', { class: 'row' }, btn(ui.showAll ? 'Show the last 10 days only' : 'Show all ' + keys.length + ' days', 'quiet', function () { ui.showAll = !ui.showAll; render(true); })));
    return [s, list];
  }

  // ----- Calendar -----
  function selectDay(date) { ui.calSel = date; var m = getDay(date).mark; ui.mark = { type: m ? m.type : '', note: m ? (m.note || '') : '' }; ui.dayEdit = null; }
  function editDay(date) {
    ui.view = 'calendar'; ui.calMonth = date.slice(0, 7); selectDay(date);
    var d = getDay(date); ui.dayEdit = { date: date, blocks: clone(planOf(date).filter(function (b) { return !d.entries[b.id] && !(d.active && d.active.id === b.id); })) };
    try { history.replaceState(null, '', '#calendar'); } catch (e) {} render(true);
  }
  function calendarView(wd) {
    if (!ui.calMonth) ui.calMonth = wd.slice(0, 7);
    if (!ui.calSel) selectDay(wd);
    var y = +ui.calMonth.slice(0, 4), mo = +ui.calMonth.slice(5, 7) - 1, first = new Date(y, mo, 1), start = new Date(y, mo, 1 - ((first.getDay() + 6) % 7));
    var shift = function (n) { var d = new Date(y, mo + n, 1); ui.calMonth = d.getFullYear() + '-' + pad(d.getMonth() + 1); render(true); };
    var grid = h('div', { class: 'grid' }, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(function (x) { return h('div', { class: 'dow' }, x); }));
    for (var i = 0; i < 42; i++) {
      (function (cd) {
        var ds = dateStr(cd), raw = S.days[ds], d = getDay(ds), m = studiedMin(d), target = (raw && raw.target) || targetOf(ds) || 240, frac = Math.min(1, m / target);
        var changed = d.plan && !hasEntries(d) && !d.active, miss = missedOf(ds, wd);
        add(grid, h('button', { class: 'cell' + (cd.getMonth() !== mo ? ' out' : '') + (ds === wd ? ' today' : ''), type: 'button', 'aria-pressed': ds === ui.calSel ? 'true' : 'false',
          'aria-label': fmtDate(ds, true) + (d.mark ? ', ' + MARKS[d.mark.type] : '') + (m ? ', ' + fmtDur(m) + ' studied' : '') + (miss.length ? ', ' + miss.length + (miss.length === 1 ? ' block missed' : ' blocks missed') : ''), onclick: function () { selectDay(ds); render(true); } },
          h('span', { class: 'num' }, cd.getDate()),
          d.mark ? h('span', { class: 'mk m-' + d.mark.type }, MARKS[d.mark.type] || 'Marked') : null,
          miss.length ? h('span', { class: 'mk m-missed' }, missedLabel(ds, miss)) : null,
          changed ? h('span', { class: 'chg' }, 'Schedule changed') : null,
          m > 0 ? h('span', { class: 'fill' }, h('i', { class: frac >= 1 ? 'full' : '', style: 'width:' + Math.round(frac * 100) + '%' })) : null));
      })(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
    }
    var cal = h('section', { class: 'panel' },
      h('div', { class: 'calhead' }, h('span', { class: 'month' }, first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })),
        h('div', { class: 'row' }, btn('← Earlier', 'quiet small', function () { shift(-1); }), btn('This month', 'quiet small', function () { ui.calMonth = wd.slice(0, 7); selectDay(wd); render(true); }), btn('Later →', 'quiet small', function () { shift(1); }))),
      grid, h('p', { class: 'legend' }, h('span', { style: '--k: var(--good)' }, 'Full day studied'), h('span', { style: '--k: var(--accent)' }, 'Part studied')));
    return h('div', { class: 'cols' }, cal, dayPanel(ui.calSel, wd));
  }
  function dayPanel(date, wd) {
    var d = getDay(date), plan = planOf(date), past = date < wd, miss = missedOf(date, wd), p = h('section', { class: 'panel' }, h('h2', null, fmtDate(date, true)));
    var missId = {}; miss.forEach(function (b) { missId[b.id] = 1; });
    // Mark
    var sel = h('select', { id: 'mark-type', 'aria-label': 'Mark this day as', value: ui.mark.type, onchange: function (ev) { ui.mark.type = ev.target.value; } },
      h('option', { value: '' }, 'No mark'), Object.keys(MARKS).map(function (k) { return h('option', { value: k }, MARKS[k]); }));
    var note = h('input', { type: 'text', id: 'mark-note', class: 'grow', maxlength: '140', placeholder: 'Note, for example: KTS interview at 3 PM', 'aria-label': 'Note for this day', value: ui.mark.note, oninput: function (ev) { ui.mark.note = ev.target.value; } });
    add(p, [h('div', { class: 'field' }, h('label', { for: 'mark-type' }, 'Mark this day'), h('div', { class: 'formrow' }, sel, note,
      btn('Save mark', 'small', function () { var t = ui.mark.type, n = ui.mark.note.trim(); if (!t && n) t = 'other'; mutateDay(date, function (x) { x.mark = t ? { type: t, note: n } : null; }); selectDay(date); render(true); }))),
      d.mark && d.mark.type === 'off' ? h('p', { class: 'hint' }, 'An off day does not break your streak. You can still lock blocks on it.') : null]);
    // Schedule for the day
    if (ui.dayEdit && ui.dayEdit.date === date) {
      var started = plan.filter(function (b) { return d.entries[b.id] || (d.active && d.active.id === b.id); });
      add(p, [h('h2', null, 'Schedule for this day'), started.length ? h('p', { class: 'hint' }, started.length + ' block(s) already started today are kept as they are.') : null,
        blockEditor(ui.dayEdit.blocks, 'd', null, subjects()),
        h('div', { class: 'row' }, btn('Save this day’s schedule', '', function () {
          var blocks = ui.dayEdit.blocks.map(cleanBlock); ui.dayEdit = null; mutateDay(date, function (x) { x.plan = started.concat(blocks); });
        }), btn('Cancel', 'quiet', function () { ui.dayEdit = null; render(true); }))]);
    } else {
      var custom = !!d.plan && !hasEntries(d) && !d.active;
      add(p, [h('div', { class: 'calhead' }, h('h2', null, 'Schedule for this day'), custom ? h('span', { class: 'pill open' }, 'Changed for this day') : null),
        plan.length ? h('ul', { class: 'plain' }, plan.map(function (b) { return h('li', null, h('span', null, b.title, b.kind === 'study' ? [' ', chip(b.track)] : null), h('span', { class: 'mins' }, missId[b.id] ? [h('span', { class: 'pill broken' }, 'Missed'), ' '] : (past && d.entries[b.id] && b.kind === 'study' ? [h('span', { class: 'pill ' + (d.entries[b.id].status === 'done' ? 'done' : 'broken') }, d.entries[b.id].status === 'done' ? 'Closed' : 'Broken'), ' '] : null), fmtDur(b.minutes))); })) : h('p', { class: 'muted' }, 'Nothing planned.'),
        miss.length ? h('p', { class: 'hint' }, 'Missed blocks break your streak. If this was a planned day off, choose Off day above and save the mark.') : null,
        h('p', { class: 'hint' }, fmtDur(plan.filter(isStudy).reduce(function (a, b) { return a + b.minutes; }, 0)) + ' of study' + (past ? '' : ', ' + DOW[parseDate(date).getDay()] + ' schedule' + (custom ? ' with changes' : ''))),
        past ? null : h('div', { class: 'row' }, btn('Change this day’s schedule', 'quiet small', function () { editDay(date); }, !!d.active),
          custom ? btn('Use the weekly schedule again', 'quiet small', function () { mutateDay(date, function (x) { x.plan = null; }); }) : null)]);
    }
    if (hasEntries(d) || d.recall) add(p, [h('h2', null, 'Log'), d.recall ? h('div', { class: 'recallbox' }, h('span', { class: 'eyebrow' }, 'Recall written that day'), h('p', { class: 'text' }, d.recall.text)) : null, h('div', null, entryList(d, false))]);
    return p;
  }

  // ----- Block editor (used for a single day and for the weekly schedule) -----
  function linksText(links) { return (links || []).map(function (l) { return l[0] + ' | ' + l[1]; }).join('\n'); }
  function parseLinks(text) {
    return text.split('\n').map(function (line) {
      var i = line.lastIndexOf('|'), label = i >= 0 ? line.slice(0, i).trim() : '', url = (i >= 0 ? line.slice(i + 1) : line).trim();
      if (!/^https:\/\/\S+$/.test(url)) return null;
      if (!label) { try { label = new URL(url).hostname.replace(/^www\./, ''); } catch (e) { label = url; } }
      return [label, url];
    }).filter(Boolean);
  }
  function blockEditor(blocks, prefix, onchange, subs) {
    subs = subs || subjects();
    var touch = function () { if (onchange) onchange(); };
    var box = h('div', { class: 'editor' });
    var totals = h('p', { class: 'hint' });
    var setTotals = function () { totals.textContent = fmtDur(blocks.filter(isStudy).reduce(function (a, b) { return a + (+b.minutes || 0); }, 0)) + ' of study, ' + fmtDur(blocks.reduce(function (a, b) { return a + (+b.minutes || 0); }, 0)) + ' including breaks'; };
    blocks.forEach(function (b, i) {
      var id = prefix + '-' + b.id;
      var move = function (n) { var j = i + n; if (j < 0 || j >= blocks.length) return; blocks.splice(j, 0, blocks.splice(i, 1)[0]); touch(); render(true); };
      var study = b.kind === 'study';
      add(box, h('div', { class: 'erow ' + (study ? 'c-' + ((subjOf(b.track, subs) || {}).color || 5) : 'isbreak') },
        h('div', { class: 'emove' }, h('button', { class: 'btn quiet small', type: 'button', 'aria-label': 'Move ' + b.title + ' up', disabled: i === 0, onclick: function () { move(-1); } }, '↑'),
          h('button', { class: 'btn quiet small', type: 'button', 'aria-label': 'Move ' + b.title + ' down', disabled: i === blocks.length - 1, onclick: function () { move(1); } }, '↓')),
        h('div', { class: 'efields' },
          h('div', { class: 'eline' },
            h('input', { type: 'text', id: id + '-title', class: 'w-title', maxlength: '120', 'aria-label': 'Block title', value: b.title, oninput: function (ev) { b.title = ev.target.value; touch(); } }),
            study ? h('select', { id: id + '-track', 'aria-label': 'Track', value: b.track, onchange: function (ev) { b.track = ev.target.value; touch(); render(true); } },
              subs.map(function (x) { return h('option', { value: x.id }, x.name); })) : null,
            h('input', { type: 'number', id: id + '-min', class: 'w-min', min: '1', max: '600', step: '5', 'aria-label': 'Minutes', value: b.minutes, oninput: function (ev) { b.minutes = Math.max(0, Math.round(+ev.target.value || 0)); setTotals(); touch(); } }),
            h('span', { class: 'hint', style: 'align-self:center' }, 'min')),
          study ? h('div', { class: 'eline' }, h('input', { type: 'text', id: id + '-task', class: 'w-full', maxlength: '600', placeholder: 'What exactly to do in this block', 'aria-label': 'What to do', value: b.task, oninput: function (ev) { b.task = ev.target.value; touch(); } })) : null,
          study ? h('textarea', { id: id + '-links', placeholder: 'Links, one per line:  Label | https://…', 'aria-label': 'Links, one per line', value: linksText(b.links), oninput: function (ev) { b.links = parseLinks(ev.target.value); touch(); } }) : null),
        h('button', { class: 'btn danger small', type: 'button', 'aria-label': 'Remove ' + b.title, onclick: function () { blocks.splice(i, 1); touch(); render(true); } }, 'Remove')));
    });
    if (!blocks.length) add(box, h('p', { class: 'muted' }, 'No blocks. Add one below.'));
    setTotals();
    add(box, [h('div', { class: 'row' }, btn('Add study block', 'quiet small', function () { blocks.push(sb_('New block', subs[0].id, 60, '')); touch(); render(true); }),
      btn('Add break', 'quiet small', function () { blocks.push(bk_(10)); touch(); render(true); })), totals]);
    return box;
  }

  // ----- Weekly schedule -----
  function scheduleView() {
    if (!ui.week) { ui.week = clone(S.schedule.week); ui.subs = clone(S.schedule.subjects); ui.weekDirty = false; }
    var dirty = function () { ui.weekDirty = true; var sv = $('save-week'), ds = $('discard-week'); if (sv) sv.disabled = false; if (ds) ds.disabled = false; };
    var order = [1, 2, 3, 4, 5, 6, 0], dow = ui.dow, wd = workDate();
    var save = function () {
      var next = cleanSchedule({ subjects: ui.subs, week: ui.week, since: sinceDate() }); S.schedule = next; S.fresh = false; ui.week = clone(next.week); ui.subs = clone(next.subjects); ui.weekDirty = false; ui.importMsg = null;
      saveSettings(); render(true);
    };
    var file = h('input', { type: 'file', id: 'import-file', accept: '.json,application/json', hidden: true, onchange: function (ev) {
      var f = ev.target.files && ev.target.files[0]; if (!f) return;
      f.text().then(function (t) {
        var parsed = null; try { parsed = cleanSchedule(JSON.parse(t)); } catch (e) {}
        if (!parsed) ui.importMsg = 'That file is not a Study Lock schedule. Nothing was changed.';
        else { ui.week = parsed.week; ui.subs = parsed.subjects; ui.weekDirty = true; ui.importMsg = 'Imported. Check each day, then press Save schedule.'; }
        render(true);
      });
    } });
    var exportIt = function () {
      var blob = new Blob([JSON.stringify({ v: 2, subjects: ui.subs, week: ui.week }, null, 2)], { type: 'application/json' }), a = h('a', { href: URL.createObjectURL(blob), download: 'study-lock-schedule.json' });
      document.body.appendChild(a); a.click(); a.remove();
    };
    var started = hasEntries(S.days[wd]) || (S.days[wd] && S.days[wd].active);
    return [h('div', { class: 'top' }, h('div', null, h('h1', null, 'Weekly schedule'), h('p', { class: 'dateline' }, 'These blocks repeat every week. To change one date only, use the Calendar.')),
        h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', id: 'save-week', disabled: !ui.weekDirty, onclick: save }, 'Save schedule'),
          h('button', { class: 'btn quiet', type: 'button', id: 'discard-week', disabled: !ui.weekDirty, onclick: function () { ui.week = null; ui.subs = null; ui.importMsg = null; render(true); } }, 'Discard changes'))),
      ui.importMsg ? h('p', { class: 'note' }, ui.importMsg) : null,
      started && dow === parseDate(wd).getDay() ? h('p', { class: 'note' }, 'Today has already started, so changes to ' + DOW[dow] + ' apply from next week. To change the rest of today, use Change today’s schedule.') : null,
      h('section', { class: 'panel' },
        h('div', { class: 'daytabs', role: 'group', 'aria-label': 'Day of the week' }, order.map(function (d) {
          return h('button', { class: 'daytab', type: 'button', 'aria-pressed': d === dow ? 'true' : 'false', onclick: function () { ui.dow = d; render(true); } }, DOW[d]); })),
        blockEditor(ui.week[dow], 'w' + dow, dirty, ui.subs),
        h('div', { class: 'row' }, dow >= 1 && dow <= 5 ? btn('Copy ' + DOW[dow] + ' to the other weekdays', 'quiet small', function () {
          for (var d = 1; d <= 5; d++) if (d !== dow) ui.week[d] = ui.week[dow].map(function (b) { var c = clone(b); c.id = newId(); return c; });
          ui.weekDirty = true; ui.importMsg = DOW[dow] + ' copied to the other weekdays. Press Save schedule to keep it.'; render(true);
        }) : null, btn('Import from file…', 'quiet small', function () { file.click(); }), btn('Download a copy', 'quiet small', exportIt), file)),
      h('section', { class: 'panel' }, h('h2', null, 'Subjects'), h('p', { class: 'hint' }, 'Each study block belongs to one subject. Tap the colour square to change its colour.'), subjectEditor(ui.subs, ui.week, dirty)),
      h('section', { class: 'panel' }, h('h2', null, 'Start again'), h('p', { class: 'hint' }, 'Answer a few questions and get a new weekly schedule. It replaces the one above; days you have already studied keep their record.'),
        h('div', { class: 'row' }, btn('Build a new plan from questions…', 'quiet small', function () {
          ui.setup = newSetup(); var names = S.schedule.subjects.filter(function (x) { return x.name.toLowerCase() !== 'review'; }).map(function (x) { return x.name; }).slice(0, 6);
          if (names.length) ui.setup.subjects = names; render(true); window.scrollTo(0, 0); })))];
  }
  function subjectEditor(subs, week, dirty) {
    var box = h('div', { class: 'subjects' });
    subs.forEach(function (x, i) {
      add(box, h('div', { class: 'srow c-' + x.color },
        h('button', { class: 'swatch', type: 'button', 'aria-label': 'Change colour of ' + x.name, title: 'Change colour', onclick: function () { x.color = x.color % COLORS + 1; dirty(); render(true); } }),
        h('input', { type: 'text', id: 'subj-' + x.id, class: 'grow', maxlength: '30', 'aria-label': 'Subject name', value: x.name, oninput: function (ev) { x.name = ev.target.value; dirty(); }, onchange: function () { render(true); } }),
        h('button', { class: 'btn danger small', type: 'button', 'aria-label': 'Remove ' + x.name, disabled: subs.length < 2, onclick: function () {
          subs.splice(i, 1); for (var d = 0; d < 7; d++) week[d].forEach(function (b) { if (b.kind === 'study' && b.track === x.id) b.track = subs[0].id; });
          dirty(); render(true); } }, 'Remove')));
    });
    add(box, h('div', { class: 'row' }, btn('Add subject', 'quiet small', function () { subs.push({ id: newId(), name: 'New subject', color: nextColor(subs) }); dirty(); render(true); }, subs.length >= MAX_SUBJECTS),
      h('span', { class: 'hint' }, 'Blocks of a removed subject move to the first subject.')));
    return box;
  }

  // ----- Plan setup: shown to a new account, and reopened from the Schedule view -----
  function newSetup() { return { subjects: ['', '', ''], days: { 0: false, 1: true, 2: true, 3: true, 4: true, 5: true, 6: true }, hours: 2, block: 60, brk: 10, recall: true, error: null }; }
  function buildPlan(f) {
    var seen = {}, names = f.subjects.map(function (n) { return String(n).trim().slice(0, 30); }).filter(function (n) { var k = n.toLowerCase(); if (!n || seen[k]) return false; seen[k] = 1; return true; });
    if (!names.length) return { error: 'Add at least one subject.' };
    if (![0, 1, 2, 3, 4, 5, 6].some(function (d) { return f.days[d]; })) return { error: 'Pick at least one study day.' };
    var palette = [1, 2, 3, 4, 6], subs = names.map(function (n, i) { return { id: newId(), name: n, color: palette[i % palette.length] }; });
    var total = Math.round(f.hours * 60), recall = f.recall && total >= 60 ? 15 : 0, rest = total - recall, review = null;
    if (recall) { review = subs.filter(function (x) { return x.name.toLowerCase() === 'review'; })[0]; if (!review) { review = { id: 'review', name: 'Review', color: 5 }; subs.push(review); } }
    var main = subs.filter(function (x) { return x !== review; }); if (!main.length) main = subs;
    var n = Math.max(1, Math.round(rest / f.block)), base = Math.max(5, Math.round(rest / n / 5) * 5), k = 0, week = {};
    [1, 2, 3, 4, 5, 6, 0].forEach(function (d) {
      week[d] = []; if (!f.days[d]) return;
      for (var i = 0; i < n; i++) { // subjects take turns, carrying on from the day before
        var x = main[k++ % main.length], mins = i === n - 1 ? Math.max(5, rest - base * (n - 1)) : base;
        if (i > 0 && f.brk > 0) week[d].push(bk_(f.brk));
        week[d].push(sb_(x.name, x.id, mins, ''));
      }
      if (recall) week[d].push(sb_('Recall', review.id, recall, 'Without looking, write what you remember from the last three study days. Then check your notes.'));
    });
    return { schedule: cleanSchedule({ subjects: subs, week: week }) };
  }
  function applySchedule(next, msg) {
    next.since = sinceDate();
    S.schedule = next; S.fresh = false; ui.week = null; ui.subs = null; ui.weekDirty = false;
    saveSettings();
    go('schedule'); ui.importMsg = msg; render(true);
  }
  function setupView() {
    var f = ui.setup || (ui.setup = newSetup()), again = !S.fresh;
    var opt = function (list, cur, label) { return list.map(function (v) { return h('option', { value: String(v) }, label(v)); }); };
    var subj = h('div', { class: 'subjects' }, f.subjects.map(function (n, i) {
      return h('div', { class: 'srow' },
        h('input', { type: 'text', id: 'su-subj-' + i, class: 'grow', maxlength: '30', 'aria-label': 'Subject ' + (i + 1), placeholder: ['For example: Mathematics', 'Physics', 'Chemistry'][i] || 'Another subject', value: n, oninput: function (ev) { f.subjects[i] = ev.target.value; } }),
        f.subjects.length > 1 ? h('button', { class: 'btn quiet small', type: 'button', 'aria-label': 'Remove subject ' + (i + 1), onclick: function () { f.subjects.splice(i, 1); render(true); } }, 'Remove') : null);
    }), f.subjects.length < 6 ? h('div', { class: 'row' }, btn('Add another subject', 'quiet small', function () { f.subjects.push(''); render(true); })) : null);
    var file = h('input', { type: 'file', id: 'setup-file', accept: '.json,application/json', hidden: true, onchange: function (ev) {
      var fl = ev.target.files && ev.target.files[0]; if (!fl) return;
      fl.text().then(function (t) {
        var parsed = null; try { parsed = cleanSchedule(JSON.parse(t)); } catch (e) {}
        if (!parsed) { f.error = 'That file is not a Study Lock schedule.'; render(true); return; }
        S.fresh = false; go('schedule'); ui.week = parsed.week; ui.subs = parsed.subjects; ui.weekDirty = true; ui.importMsg = 'Imported. Check each day, then press Save schedule.'; render(true);
      });
    } });
    return [h('div', { class: 'top' }, h('div', null, h('h1', null, again ? 'Build a new plan' : 'Set up your study plan'),
        h('p', { class: 'dateline' }, again ? 'This replaces your weekly schedule. Days you have already studied keep their record.' : 'Answer four questions to get a weekly schedule. You can change every block afterwards.'))),
      h('section', { class: 'panel setup' },
        h('div', { class: 'field' }, h('h2', null, '1. What are you studying?'), h('p', { class: 'hint' }, 'One line per subject, up to six.'), subj),
        h('div', { class: 'field' }, h('h2', null, '2. Which days?'),
          h('div', { class: 'daytabs', role: 'group', 'aria-label': 'Study days' }, [1, 2, 3, 4, 5, 6, 0].map(function (d) {
            return h('button', { class: 'daytab', type: 'button', 'aria-pressed': f.days[d] ? 'true' : 'false', onclick: function () { f.days[d] = !f.days[d]; render(true); } }, DOW[d]); }))),
        h('div', { class: 'field' }, h('h2', null, '3. How long each day?'),
          h('div', { class: 'formrow' },
            h('div', { class: 'field' }, h('label', { for: 'su-hours' }, 'Study time a day'), h('select', { id: 'su-hours', value: String(f.hours), onchange: function (ev) { f.hours = +ev.target.value; } },
              opt([1, 1.5, 2, 3, 4, 5, 6], f.hours, function (v) { return fmtDur(v * 60); }))),
            h('div', { class: 'field' }, h('label', { for: 'su-block' }, 'Length of one block'), h('select', { id: 'su-block', value: String(f.block), onchange: function (ev) { f.block = +ev.target.value; } },
              opt([25, 45, 60, 90], f.block, function (v) { return fmtDur(v); }))),
            h('div', { class: 'field' }, h('label', { for: 'su-brk' }, 'Break between blocks'), h('select', { id: 'su-brk', value: String(f.brk), onchange: function (ev) { f.brk = +ev.target.value; } },
              opt([0, 5, 10, 15], f.brk, function (v) { return v ? fmtDur(v) : 'No break'; }))))),
        h('div', { class: 'field' }, h('h2', null, '4. End each day with recall?'),
          h('label', { class: 'check', for: 'su-recall' }, h('input', { type: 'checkbox', id: 'su-recall', checked: f.recall, onchange: function (ev) { f.recall = ev.target.checked; } }),
            ' Keep the last 15 minutes for writing what you remember from earlier days')),
        f.error ? h('p', { class: 'alert', role: 'alert' }, f.error) : null,
        h('div', { class: 'row' },
          btn('Create my plan', '', function () { var r = buildPlan(f); if (r.error) { f.error = r.error; render(true); return; } applySchedule(r.schedule, 'Your plan is ready. Adjust any day below, then start from Today.'); }),
          btn('Import a plan file…', 'quiet', function () { file.click(); }),
          again ? btn('Cancel', 'quiet', function () { ui.setup = null; render(true); })
                : btn('Use an example plan', 'quiet', function () { applySchedule(defaultSchedule(), 'This is an example plan. Change it to fit you, then start from Today.'); }), file))];
  }

  // ----- Resources -----
  function safeName(n) { return n.normalize('NFKD').replace(/[^A-Za-z0-9._() -]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file'; }
  function loadFiles() {
    if (S.mode !== 'cloud') return;
    var folder = ui.lib.folder;
    Cloud.listFiles(folder).then(function (f) { if (ui.lib.folder !== folder) return; S.files = f; S.fileError = null; }, function (e) { if (ui.lib.folder !== folder) return; S.files = []; S.fileError = (e && e.message) || 'Could not list files'; })
      .then(function () { render(true); });
  }
  function folderOf(id) { return S.library.folders.filter(function (f) { return f.id === id; })[0] || null; }
  function childFolders(id) { return S.library.folders.filter(function (f) { return (f.parent || null) === (id || null); }).sort(function (a, b) { return a.name.localeCompare(b.name, undefined, { numeric: true }); }); }
  function folderPath(id) { var out = [], f = folderOf(id), n = 0; while (f && n++ < 10) { out.unshift(f); f = folderOf(f.parent); } return out; }
  function linksIn(id) { return S.library.links.filter(function (l) { return (l.folder || null) === (id || null); }); }
  function openFolder(id) { ui.lib = { folder: id || null, form: null, a: '', b: '', msg: null, err: null }; ui.confirmDel = null; S.files = null; S.fileError = null; loadFiles(); render(true); }
  function addFolder(name, parent) { var f = { id: newId(), name: name.trim().slice(0, 60), parent: parent || null }; S.library.folders.push(f); return f; }
  // A links file is a tree: { folders: [{ name, links: [{ title, url }], folders: [...] }], links: [...] }. Importing adds to what is there.
  function importLinks(node, parent, depth, count) {
    (Array.isArray(node.links) ? node.links : []).forEach(function (l) {
      var url = String((l && l.url) || ''); if (!/^https?:\/\/\S+$/.test(url) || S.library.links.length >= 2000) return;
      if (linksIn(parent).some(function (x) { return x.url === url; })) return;
      S.library.links.push({ id: newId(), folder: parent || null, title: String(l.title || '').trim().slice(0, 140) || url.slice(0, 140), url: url.slice(0, 2000) }); count.links++;
    });
    if (depth >= MAX_DEPTH) return;
    (Array.isArray(node.folders) ? node.folders : []).forEach(function (f) {
      var name = String((f && f.name) || '').trim().slice(0, 60); if (!name) return;
      var hit = childFolders(parent).filter(function (x) { return x.name.toLowerCase() === name.toLowerCase(); })[0];
      if (!hit) { if (S.library.folders.length >= 300) return; hit = addFolder(name, parent); count.folders++; }
      importLinks(f, hit.id, depth + 1, count);
    });
  }
  function resourcesView() {
    var L = ui.lib, cur = L.folder && folderOf(L.folder) ? L.folder : null, path = folderPath(cur), depth = path.length, cloud = S.mode === 'cloud';
    var subs = childFolders(cur), links = linksIn(cur);
    var form = function (kind) { ui.lib.form = kind; ui.lib.err = null; ui.lib.msg = null; ui.lib.a = kind === 'rename' ? folderOf(cur).name : ''; ui.lib.b = ''; render(true); var el = $('lib-a'); if (el) el.focus(); };
    var closeForm = function () { ui.lib.form = null; ui.lib.err = null; ui.lib.a = ''; ui.lib.b = ''; };
    var submit = function (ev) {
      ev.preventDefault();
      var a = L.a.trim(), b = L.b.trim();
      if (L.form === 'folder' || L.form === 'rename') {
        if (!a) { L.err = 'Type a name.'; render(true); return; }
        var clash = childFolders(L.form === 'rename' ? folderOf(cur).parent : cur).some(function (x) { return x.name.toLowerCase() === a.toLowerCase() && x.id !== (L.form === 'rename' ? cur : ''); });
        if (clash) { L.err = 'There is already one with that name here.'; render(true); return; }
        if (L.form === 'rename') folderOf(cur).name = a.slice(0, 60); else addFolder(a, cur);
      } else if (L.form === 'link') {
        if (b && !/^https?:\/\//i.test(b)) b = 'https://' + b;
        if (!/^https?:\/\/\S+\.\S+$/.test(b)) { L.err = 'Paste a full web address, for example https://example.com/page'; render(true); return; }
        var host = b; try { host = new URL(b).hostname.replace(/^www\./, ''); } catch (e) {}
        S.library.links.push({ id: newId(), folder: cur, title: (a || host).slice(0, 140), url: b.slice(0, 2000) });
      }
      closeForm(); saveSettings(); render(true);
    };
    var upload = h('input', { type: 'file', id: 'upload', multiple: true, hidden: true, onchange: async function (ev) {
      var list = Array.prototype.slice.call(ev.target.files || []); if (!list.length) return;
      var big = list.filter(function (f) { return f.size > MAX_FILE; });
      S.fileError = big.length ? 'Too large (over 50 MB), not uploaded: ' + big.map(function (f) { return f.name; }).join(', ') : null;
      S.fileBusy = true; render(true);
      for (var i = 0; i < list.length; i++) { if (list[i].size > MAX_FILE) continue; try { await Cloud.upload(list[i], safeName(list[i].name), cur); } catch (e) { S.fileError = 'Could not upload ' + list[i].name + ': ' + ((e && e.message) || 'error'); } }
      S.fileBusy = false; loadFiles();
    } });
    var linkFile = h('input', { type: 'file', id: 'links-file', accept: '.json,application/json', hidden: true, onchange: function (ev) {
      var fl = ev.target.files && ev.target.files[0]; if (!fl) return;
      fl.text().then(function (t) {
        var doc = null; try { doc = JSON.parse(t); } catch (e) {}
        if (!doc || typeof doc !== 'object' || (!Array.isArray(doc.folders) && !Array.isArray(doc.links))) { ui.lib.err = 'That file is not a Study Lock links file. Nothing was changed.'; ui.lib.msg = null; render(true); return; }
        var count = { links: 0, folders: 0 }; importLinks(doc, cur, depth, count);
        ui.lib.err = null; ui.lib.msg = 'Imported ' + count.links + ' links and ' + count.folders + ' new folders. Links already here were skipped.';
        if (count.links || count.folders) saveSettings(); render(true);
      });
    } });

    // left: the notebook tree
    var tree = h('ul', { class: 'tree' }, h('li', null, h('button', { class: 'treebtn', type: 'button', 'aria-current': cur === null ? 'true' : null, onclick: function () { openFolder(null); } }, 'All resources')));
    (function walk(parent, d) {
      childFolders(parent).forEach(function (f) {
        add(tree, h('li', null, h('button', { class: 'treebtn', type: 'button', style: 'padding-left:' + (8 + d * 16) + 'px', 'aria-current': cur === f.id ? 'true' : null, onclick: function () { openFolder(f.id); } }, h('span', { class: 'fold' }), f.name)));
        if (d < MAX_DEPTH) walk(f.id, d + 1);
      });
    })(null, 1);
    var left = h('section', { class: 'panel' }, h('h2', null, 'Notebooks'), tree,
      S.library.folders.length ? null : h('p', { class: 'hint' }, 'A notebook holds sections; a section holds files and links. For example: Smart Interviews notes, then Lecture 1, then the PDF.'));

    // right: the open notebook or section
    var kind = depth === 0 ? 'notebook' : 'section';
    var crumbs = h('div', { class: 'crumbs' }, h('button', { class: 'linkbtn', type: 'button', onclick: function () { openFolder(null); } }, 'All resources'),
      path.map(function (f) { return [h('span', { 'aria-hidden': 'true' }, '›'), h('button', { class: 'linkbtn', type: 'button', onclick: function () { openFolder(f.id); } }, f.name)]; }));
    var empty = !subs.length && !links.length && (!cloud || (S.files && !S.files.length));
    var right = h('section', { class: 'panel' }, crumbs, h('h2', null, cur ? folderOf(cur).name : 'All resources'),
      h('div', { class: 'row' },
        depth < MAX_DEPTH ? btn('New ' + kind, '', function () { form('folder'); }) : null,
        cloud ? btn(S.fileBusy ? 'Uploading…' : 'Upload files…', 'quiet', function () { upload.click(); }, S.fileBusy) : null,
        btn('Add link', 'quiet', function () { form('link'); }),
        btn('Import links…', 'quiet', function () { linkFile.click(); }),
        cur ? btn('Rename', 'quiet', function () { form('rename'); }) : null,
        cur ? (ui.confirmDel === 'folder:' + cur
          ? [btn('Delete this ' + (depth === 1 ? 'notebook' : 'section'), 'danger', function () { var parent = folderOf(cur).parent; S.library.folders = S.library.folders.filter(function (f) { return f.id !== cur; }); saveSettings(); openFolder(parent); }), btn('Keep', 'quiet', function () { ui.confirmDel = null; render(true); })]
          : btn('Delete', 'quiet', function () { ui.confirmDel = 'folder:' + cur; render(true); }, !empty)) : null, upload, linkFile),
      cur && !empty ? h('p', { class: 'hint' }, 'To delete this ' + (depth === 1 ? 'notebook' : 'section') + ', empty it first.') : null,
      L.form ? h('form', { class: 'libform', novalidate: true, onsubmit: submit },
        L.form === 'link'
          ? [h('div', { class: 'field grow' }, h('label', { for: 'lib-b' }, 'Web address'), h('input', { type: 'text', id: 'lib-b', inputmode: 'url', autocapitalize: 'none', spellcheck: 'false', placeholder: 'https://', value: L.b, oninput: function (ev) { L.b = ev.target.value; } })),
             h('div', { class: 'field grow' }, h('label', { for: 'lib-a' }, 'Name (optional)'), h('input', { type: 'text', id: 'lib-a', maxlength: '140', value: L.a, oninput: function (ev) { L.a = ev.target.value; } }))]
          : h('div', { class: 'field grow' }, h('label', { for: 'lib-a' }, L.form === 'rename' ? 'New name' : 'Name of the new ' + kind), h('input', { type: 'text', id: 'lib-a', maxlength: '60', placeholder: depth === 0 ? 'For example: Smart Interviews notes' : 'For example: Lecture 1 - Arrays', value: L.a, oninput: function (ev) { L.a = ev.target.value; } })),
        h('div', { class: 'row' }, h('button', { class: 'btn', type: 'submit' }, L.form === 'link' ? 'Save link' : L.form === 'rename' ? 'Rename' : 'Create'), btn('Cancel', 'quiet', function () { closeForm(); render(true); }))) : null,
      L.err ? h('p', { class: 'alert', role: 'alert' }, L.err) : null, L.msg ? h('p', { class: 'note', role: 'status' }, L.msg) : null,
      S.fileError ? h('p', { class: 'alert' }, S.fileError) : null);

    if (subs.length) add(right, [h('h3', { class: 'sub3' }, depth === 0 ? 'Notebooks' : 'Sections'), h('ul', { class: 'files' }, subs.map(function (f) {
      var n = linksIn(f.id).length, c = childFolders(f.id).length;
      return h('li', null, h('button', { class: 'linkbtn fname', type: 'button', onclick: function () { openFolder(f.id); } }, h('span', { class: 'fold' }), f.name),
        h('span', { class: 'fmeta' }, [c ? c + (c === 1 ? ' section' : ' sections') : null, n ? n + (n === 1 ? ' link' : ' links') : null].filter(Boolean).join(', ')));
    }))]);

    add(right, h('h3', { class: 'sub3' }, 'Files'));
    if (!cloud) add(right, h('p', { class: 'muted' }, 'File upload is not available in the local preview.'));
    else if (!S.files) add(right, h('p', { class: 'muted' }, 'Loading…'));
    else if (!S.files.length) add(right, h('p', { class: 'muted' }, 'No files here yet. Upload PDFs, notes or anything else you study from. Up to 50 MB per file.'));
    else add(right, h('ul', { class: 'files' }, S.files.map(function (f) {
      return h('li', null, h('span', null, h('span', { class: 'fname' }, f.name), ' ', h('span', { class: 'fmeta' }, fmtSize(f.size))),
        h('span', { class: 'row' }, btn('Open', 'quiet small', function () {
          var w = window.open('about:blank', '_blank');
          Cloud.fileUrl(f.name, cur).then(function (u) { if (w) w.location = u; else location.href = u; }, function (e) { if (w) w.close(); S.fileError = 'Could not open ' + f.name + ': ' + ((e && e.message) || 'error'); render(true); });
        }), ui.confirmDel === 'file:' + f.name ? [btn('Delete permanently', 'danger small', function () { ui.confirmDel = null; Cloud.removeFile(f.name, cur).then(loadFiles, function (e) { S.fileError = (e && e.message) || 'Could not delete'; render(true); }); }), btn('Keep', 'quiet small', function () { ui.confirmDel = null; render(true); })]
          : btn('Delete', 'quiet small', function () { ui.confirmDel = 'file:' + f.name; render(true); })));
    })));

    add(right, h('h3', { class: 'sub3' }, 'Links'));
    if (!links.length) add(right, h('p', { class: 'muted' }, 'No links here yet. Save the websites you study from so they are one tap away.'));
    else add(right, h('ul', { class: 'files' }, links.map(function (l) {
      var host = ''; try { host = new URL(l.url).hostname.replace(/^www\./, ''); } catch (e) {}
      return h('li', null, h('span', null, h('a', { class: 'fname', href: l.url, target: '_blank', rel: 'noopener noreferrer' }, l.title), ' ', h('span', { class: 'fmeta' }, host)),
        h('span', { class: 'row' }, ui.confirmDel === 'link:' + l.id ? [btn('Remove link', 'danger small', function () { ui.confirmDel = null; S.library.links = S.library.links.filter(function (x) { return x.id !== l.id; }); saveSettings(); render(true); }), btn('Keep', 'quiet small', function () { ui.confirmDel = null; render(true); })]
          : btn('Remove', 'quiet small', function () { ui.confirmDel = 'link:' + l.id; render(true); })));
    })));
    return [h('div', { class: 'top' }, h('div', null, h('h1', null, 'Resources'), h('p', { class: 'dateline' }, 'Private to your account. Organise notes into notebooks and sections, and keep your study links with them.'))),
      h('div', { class: 'cols lib' }, left, right)];
  }

  // ---------- Timer tick ----------
  function tick() {
    if (S.screen !== 'app') return;
    var wd = workDate(), day = getDay(wd), phase = phaseOf(day);
    if (lastPhase === 'running' && phase === 'ended' && wd === lastWd) ringIfSilent();
    if (phase !== lastPhase || wd !== lastWd || todayStr() !== lastToday) { render(true); return; }
    if (phase === 'running') {
      var left = day.active.endsAt - now(), total = day.active.endsAt - day.active.startedAt, c = $('clock'), b = $('barfill');
      if (c) c.textContent = fmtClock(left);
      if (b) b.style.width = Math.min(100, Math.max(0, 100 * (1 - left / total))).toFixed(2) + '%';
      document.title = fmtClock(left) + ' · Study Lock';
    } else document.title = phase === 'ended' ? 'Time is up · Study Lock' : 'Study Lock';
  }

  // ---------- Sign-in and start-up ----------
  function signOut() { sb.auth.signOut().then(function () { location.reload(); }, function () { location.reload(); }); }

  async function enter() {
    try {
      if (S.mode === 'cloud') {
        var ok = await sb.rpc('study_is_allowed');
        if (ok.error) { S.authError = ok.error.message; S.screen = 'broken'; render(true); return; }
        if (!ok.data) { S.screen = 'denied'; render(true); return; }
      }
      await reload();
    } catch (e) { S.authError = (e && e.message) || 'Could not load your data'; S.screen = 'broken'; render(true); return; }
    var hash = location.hash.replace('#', ''); ui.view = VIEWS[hash] ? hash : 'today';
    S.screen = 'app'; if (ui.view === 'resources') loadFiles(); render(true);
  }

  async function start() {
    setInterval(tick, 1000);
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || IS_LOCAL)) navigator.serviceWorker.register('sw.js').catch(function () {});
    window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; render(true); });
    window.addEventListener('appinstalled', function () { installEvt = null; STANDALONE = true; render(true); });
    window.addEventListener('online', function () { if (S.screen === 'broken') location.reload(); else if (S.screen === 'app' && S.mode === 'cloud') resend(); });
    window.addEventListener('hashchange', function () { var v = location.hash.replace('#', ''); if (S.screen === 'app' && VIEWS[v] && v !== ui.view) go(v); });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden || S.screen !== 'app') return;
      var editing = ui.dayEdit || ui.weekDirty || /^(TEXTAREA|INPUT|SELECT)$/.test((document.activeElement || {}).tagName || '');
      if (pending || editing) { render(); return; }
      reload().then(function () { render(); }, function () {}); // pick up changes made on another device
    });

    if (!CFG.supabaseUrl || !CFG.supabaseKey) {
      if (IS_LOCAL) { S.mode = 'local'; S.user = { id: 'local', email: 'local preview' }; await enter(); }
      else { S.screen = 'setup'; render(true); }
      return;
    }
    if (!window.supabase || !window.supabase.createClient) { S.screen = 'broken'; S.authError = 'The Supabase library did not load. Check your connection and reload.'; render(true); return; }
    S.mode = 'cloud';
    var err = /[?#&]error_description=([^&]+)/.exec(location.href);
    if (err) S.authError = decodeURIComponent(err[1].replace(/\+/g, ' '));
    var recovering = /[#?&]type=recovery(&|$)/.test(location.href); // arrived from a password-reset email; read before the library clears the address
    sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey);
    var res = await sb.auth.getSession(), session = res.data && res.data.session;
    sb.auth.onAuthStateChange(function (event, sess) {
      // Do not call Supabase from inside this callback; defer the work.
      if (event === 'SIGNED_IN' && sess && !S.user) setTimeout(function () { S.user = { id: sess.user.id, email: sess.user.email }; enter(); }, 0);
      if (event === 'PASSWORD_RECOVERY' && sess) setTimeout(function () { S.user = S.user || { id: sess.user.id, email: sess.user.email }; if (S.screen !== 'newpass') { S.screen = 'newpass'; render(true); } }, 0);
      if (event === 'SIGNED_OUT' && S.user) setTimeout(function () { location.reload(); }, 0);
    });
    if (session) { S.user = { id: session.user.id, email: session.user.email }; if (recovering) { S.screen = 'newpass'; render(true); } else await enter(); }
    else { S.screen = 'signin'; render(true); }
  }
  start();
})();
