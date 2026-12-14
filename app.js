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
  var LS_LOCAL = 'studylock.local', LS_DRAFT = 'studylock.draft', LS_CHIME = 'studylock.chime', LS_UNSAVED = 'studylock.unsaved', LS_NOTES = 'studylock.notes', LS_NOSTART = 'studylock.nostart';
  var TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/, MAX_NOTES = 100, MAX_NOTE_LEN = 20000;
  // Subjects belong to the schedule. A schedule saved before subjects existed uses this list, so its blocks keep their names and colours.
  var LEGACY_SUBJECTS = [{ id: 'dsa', name: 'DSA', color: 1 }, { id: 'infra', name: 'Inference', color: 2 }, { id: 'design', name: 'System design', color: 3 }, { id: 'ops', name: 'Kubernetes', color: 4 }, { id: 'review', name: 'Review', color: 5 }];
  var COLORS = 6, MAX_SUBJECTS = 8;
  var MARKS = { off: 'Off day', interview: 'Interview', exam: 'Exam or contest', class: 'Class', deadline: 'Deadline', other: 'Marked' };
  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var VIEWS = { today: 'To-do', calendar: 'Calendar', schedule: 'Schedule', log: 'Dashboard', notes: 'Notepad', resources: 'Resources' };

  // ---------- Small helpers ----------
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function dateStr(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parseDate(s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(s, n) { var d = parseDate(s); d.setDate(d.getDate() + n); return dateStr(d); }
  function dayDiff(a, b) { return Math.round((parseDate(a) - parseDate(b)) / 86400000); }
  function fmtDate(s, long) { return parseDate(s).toLocaleDateString(undefined, long ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'short' }); }
  function fmtTime(ts) { return new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }); } // always with AM or PM
  function fmtRange(a, b) { var x = fmtTime(a), y = fmtTime(b); return (x.slice(-2) === y.slice(-2) ? x.slice(0, -3) : x) + '–' + y; }
  function hmMin(hm) { return +hm.slice(0, 2) * 60 + +hm.slice(3, 5); }
  function fmtHM(st) { var d = new Date(); d.setHours(+st.slice(0, 2), +st.slice(3, 5), 0, 0); return fmtTime(d.getTime()); }
  function short(t, n) { t = String(t); return t.length > n ? t.slice(0, n - 1).trim() + '…' : t; }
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
    var notes = [], nids = {};
    ((raw && Array.isArray(raw.notes)) ? raw.notes : []).slice(0, MAX_NOTES).forEach(function (x) {
      if (!x || typeof x !== 'object') return;
      var id = typeof x.id === 'string' && ID_RE.test(x.id) && !nids[x.id] ? x.id : newId(); nids[id] = 1;
      notes.push({ id: id, title: String(x.title || '').slice(0, 120), text: String(x.text || '').slice(0, MAX_NOTE_LEN), at: +x.at || 0 });
    });
    return { folders: folders, links: links, notes: notes };
  }
  function cleanBlock(b, subs) {
    if (!Array.isArray(subs)) subs = subjects(); // also true when called from Array.map, which passes an index here
    var kind = b && b.kind === 'break' ? 'break' : 'study';
    var mins = Math.round(+(b && b.minutes)); if (!(mins >= 1)) mins = 30; if (mins > 600) mins = 600;
    var links = Array.isArray(b && b.links) ? b.links.filter(function (l) { return Array.isArray(l) && /^https:\/\//.test(String(l[1])); }).slice(0, 12)
      .map(function (l) { return [String(l[0] || l[1]).slice(0, 80), String(l[1]).slice(0, 500)]; }) : [];
    var out = { id: (b && typeof b.id === 'string' && b.id) || newId(), kind: kind, track: kind === 'break' ? 'rest' : (subs.some(function (x) { return x.id === b.track; }) ? b.track : subs[0].id),
      title: String((b && b.title) || (kind === 'break' ? 'Break' : 'Untitled block')).slice(0, 120), minutes: mins, task: String((b && b.task) || '').slice(0, 600), links: links };
    if (b && TIME_RE.test(String(b.at))) out.at = b.at; // a block pushed to a later time on one day starts no earlier than this
    return out;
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
    if (raw.starts && typeof raw.starts === 'object') { // the clock time each weekday begins, 'HH:MM'
      var st = {}, any = false;
      for (d = 0; d < 7; d++) if (TIME_RE.test(String(raw.starts[d]))) { st[d] = String(raw.starts[d]); any = true; }
      if (any) out.starts = st;
    }
    var bz = raw.busy; // hours on set weekdays when study is not possible, such as office hours
    if (bz && typeof bz === 'object' && Array.isArray(bz.days) && TIME_RE.test(String(bz.from)) && TIME_RE.test(String(bz.to)) && bz.from < bz.to) {
      var bd = [0, 1, 2, 3, 4, 5, 6].filter(function (x) { return bz.days.indexOf(x) >= 0; });
      if (bd.length) out.busy = { days: bd, from: bz.from, to: bz.to, label: String(bz.label || '').trim().slice(0, 30) || 'Office' };
    }
    if (TIME_RE.test(String(raw.late))) out.late = raw.late; // do not plan study after this time
    if (raw.auto && typeof raw.auto === 'object') { // auto-plan: on or off, and the last date it has settled
      out.auto = { on: !!raw.auto.on }; if (typeof raw.auto.until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.auto.until)) out.auto.until = raw.auto.until;
    }
    return out;
  }

  // ---------- State ----------
  var S = { screen: 'loading', user: null, mode: null, schedule: null, days: {}, library: { folders: [], links: [], notes: [] }, fresh: false, saveError: null, authError: null, files: null, fileError: null, fileBusy: false };
  var ui = { view: 'today', breaking: false, showAll: false, open: {}, calMonth: null, calSel: null, mark: null, dayEdit: null, week: null, subs: null, starts: null, setup: null, weekDirty: false, startEdit: false, startNew: null, later: null, extra: null, extraDel: null, note: null, autoSkip: {}, autoReplan: false, autoMsg: null, busy: null, busyMsg: null, busyErr: null, dow: new Date().getDay(), confirmDel: null, importMsg: null, lib: { folder: null, form: null, a: '', b: '', msg: null, err: null } };
  var drafts = { note: '', reason: '', recall: '' };
  var sb = null, writeChain = Promise.resolve(), pending = 0, audio = null, chimeAt = 0, lastSig = '', lastPhase = '', lastWd = '', lastToday = '', lastTimes = '', shownErr = null, buildTag = null, newBuild = false, notesDirty = false, noteTimer = null;

  function isStudy(b) { return b.kind === 'study'; }
  function hasEntries(d) { return !!(d && d.entries && Object.keys(d.entries).length); }
  function tmpl(date) { var w = S.schedule && S.schedule.week; return (w && w[parseDate(date).getDay()]) || []; }
  function planOf(date) { var d = S.days[date]; return (d && d.plan) || tmpl(date); }
  function getDay(date) { var d = S.days[date] || {}; return { plan: d.plan || null, entries: d.entries || {}, active: d.active || null, recall: d.recall || null, mark: d.mark || null, start: d.start || null, auto: d.auto || null }; }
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
    return Object.keys(S.days).filter(function (k) { if (k >= before) return false; var d = S.days[k], e; for (e in (d.entries || {})) if (d.entries[e].kind === 'study' && (d.entries[e].status === 'done' || d.entries[e].status === 'broken')) return true; return false; }).sort().pop() || null;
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
  // Planned clock times. A day has them once a start time is set, for the weekday (Schedule) or for that one date.
  function startOf(date) {
    var d = S.days[date]; if (d && TIME_RE.test(String(d.start))) return d.start;
    var st = S.schedule && S.schedule.starts; return (st && st[parseDate(date).getDay()]) || null;
  }
  function busyOn(dow) { var b = S.schedule && S.schedule.busy; return b && b.days.indexOf(dow) >= 0 ? b : null; }
  function busyOf(date) { return busyOn(parseDate(date).getDay()); }
  // Lay blocks out from a start time, in minutes from midnight. A block that would run into the busy hours starts after
  // them instead; a break that lands there is dropped (gap). The first block after the busy hours is flagged (office).
  // A block pushed to a later time (b.at) waits until then, and the blocks after it follow it.
  function flow(start, blocks, bz) {
    var c = hmMin(start), bf = bz ? hmMin(bz.from) : 0, bt = bz ? hmMin(bz.to) : 0, jumped = false;
    return blocks.map(function (b) {
      var w;
      if (TIME_RE.test(String(b.at)) && hmMin(b.at) > c) c = hmMin(b.at);
      if (bz && c < bt && c + b.minutes > bf) { c = bt; w = b.kind === 'break' ? { from: c, to: c, gap: true } : { from: c, to: c + b.minutes }; if (!jumped) { w.office = true; jumped = true; } }
      else w = { from: c, to: c + b.minutes };
      c = w.to; return w;
    });
  }
  function flowEnd(start, blocks, bz) { var e = null; flow(start, blocks, bz).forEach(function (w, i) { if (blocks[i].kind === 'study' && (e === null || w.to > e)) e = w.to; }); return e; }
  function windows(date) {
    var st = startOf(date); if (!st) return null;
    var base = parseDate(date).getTime(), plan = planOf(date), out = {};
    flow(st, plan, busyOf(date)).forEach(function (w, i) { out[plan[i].id] = { from: base + w.from * 60000, to: base + w.to * 60000, gap: !!w.gap, office: !!w.office }; });
    return out;
  }
  // A block right now: live, done, broken, skipped, missed (marked by hand), moved, overdue (its planned time is over),
  // late (it should have started) or pending.
  function stateOf(b, d, win) {
    if (d.active && d.active.id === b.id) return 'live';
    var e = d.entries[b.id]; if (e) return e.status;
    var w = win && win[b.id], n = now();
    return w && n > w.to ? 'overdue' : (w && n > w.from ? 'late' : 'pending');
  }
  // The next block to offer, and the study blocks whose planned time has passed without being locked.
  function agenda(date) {
    var d = getDay(date), win = date === todayStr() ? windows(date) : null, next = null, missed = [], worked = true, lastEnd = 0, n = now();
    planOf(date).forEach(function (b) {
      var s = stateOf(b, d, win), e = d.entries[b.id];
      if (win && win[b.id] && win[b.id].gap) return; // a break swallowed by office hours is never offered
      if (b.kind === 'study') {
        worked = s === 'done' || s === 'broken'; lastEnd = worked && e ? (e.endedAt || 0) : 0;
        if (s === 'overdue') missed.push(b); else if (!next && (s === 'pending' || s === 'late')) next = b;
      } else if (!next && worked && (s === 'pending' || s === 'late' || (s === 'overdue' && n - lastEnd < 30 * 60000))) next = b; // a break follows a block that was worked
    });
    return { next: next, missed: missed, win: win };
  }
  function timeSig(wd) { // changes when a block turns late or missed, so the page redraws on its own
    if (S.screen !== 'app' || wd !== todayStr()) return '';
    var d = getDay(wd), win = windows(wd); if (!win) return '';
    var a = agenda(wd); return (a.next ? a.next.id : '') + '/' + planOf(wd).map(function (b) { return stateOf(b, d, win); }).join(',');
  }
  function recallDue(wd, day) { var pd = prevDate(wd); return !!(pd && hasNotes(getDay(pd)) && !day.recall); }
  // Missed study blocks: marked missed by hand, left unlocked on a past day, or (today) past their planned end time.
  function missedOf(date, wd) {
    var t = todayStr(), d = S.days[date] || {};
    if (date > t || (d.mark && d.mark.type === 'off')) return [];
    var past = date < t && date < wd && date >= sinceDate(), win = date === t ? windows(date) : null, n = now();
    return planOf(date).filter(function (b) {
      if (b.kind !== 'study') return false;
      var e = d.entries && d.entries[b.id]; if (e) return e.status === 'missed';
      if (d.active && d.active.id === b.id) return false;
      return past || !!(win && win[b.id] && n > win[b.id].to);
    });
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
  function saveText() { return pending ? 'Saving…' : (S.mode === 'cloud' ? 'All changes are saved to your account.' : 'Saved in this browser only.'); }
  function showSaveState() { var el = $('save-state'); if (el) el.textContent = saveText(); }
  function queue(fn, quiet) { // quiet: do not redraw the page when the save finishes (used while typing a note)
    pending++; if (quiet) showSaveState();
    writeChain = writeChain.then(fn).then(function () { S.saveError = null; }, function (e) { S.saveError = (e && (e.message || e.code)) || 'unknown error'; })
      .then(function () { pending--; if (quiet && S.saveError === shownErr) showSaveState(); else render(true); });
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
  // Notes are saved a moment after typing stops. A copy stays on this device until the account confirms it.
  function noteDraft() { try { var o = JSON.parse(localStorage.getItem(LS_NOTES) || 'null'); return o && S.user && o.uid === S.user.id && Array.isArray(o.notes) ? o.notes : null; } catch (e) { return null; } }
  function touchNotes() { notesDirty = true; clearTimeout(noteTimer); noteTimer = setTimeout(flushNotes, 1200); }
  function flushNotes() {
    clearTimeout(noteTimer); if (!notesDirty || !S.user) return; notesDirty = false;
    try { localStorage.setItem(LS_NOTES, JSON.stringify({ uid: S.user.id, notes: S.library.notes })); } catch (e) {}
    queue(function () { return store().saveSchedule(settingsDoc()).then(function () { if (!notesDirty) { try { localStorage.removeItem(LS_NOTES); } catch (e) {} } }); }, true);
  }
  function mutateDay(date, fn) {
    var d = clone(getDay(date)); fn(d);
    if (!d.plan) d.auto = null; // the auto-plan flag only lives on a day that still has its one-day plan
    if (!d.plan && (hasEntries(d) || d.active)) d.plan = clone(tmpl(date)); // freeze the plan once the day has started
    var out = {}; ['plan', 'active', 'recall', 'mark', 'start', 'auto'].forEach(function (k) { if (d[k]) out[k] = d[k]; });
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
    var nd = noteDraft(); // notes typed on this device that never reached the account
    if (nd && !S.fresh) { S.library.notes = cleanLibrary({ notes: nd }).notes; notesDirty = true; flushNotes(); }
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
  function closedEntry(b, status) { var e = { kind: 'study', track: b.track, title: b.title, minutes: b.minutes, status: status, endedAt: now() }; if (subjOf(b.track)) e.subject = subjOf(b.track).name; return e; }
  function markMissed(block) { mutateDay(workDate(), function (d) { d.entries[block.id] = closedEntry(block, 'missed'); }); }
  // Reschedule: the blocks go to the end of tomorrow's plan, and today records where they went.
  function moveBlocks(blocks) {
    var wd = workDate(), to = addDays(todayStr(), 1);
    var copies = blocks.map(function (b) { var c = clone(b); c.id = newId(); return c; });
    mutateDay(to, function (d) { d.plan = clone(planOf(to)).concat(copies).slice(0, 40); });
    mutateDay(wd, function (d) { blocks.forEach(function (b) { d.entries[b.id] = closedEntry(b, 'moved'); d.entries[b.id].movedTo = to; }); });
  }
  // Push a block to a later time today ('HH:MM'), or back to its planned place (null). The blocks after it move with it.
  function nowMin(date) { return Math.ceil((now() - parseDate(date).getTime()) / 300000) * 5; } // minutes from midnight, rounded up to 5
  function pushBlock(block, at) {
    var wd = workDate(); ui.later = null;
    mutateDay(wd, function (d) {
      d.plan = clone(planOf(wd));
      d.plan.forEach(function (b) { if (b.id !== block.id) return; if (at) b.at = at; else delete b.at; });
    });
  }
  function setStart(wd, v, days) { // days: the weekdays to set it for, or null for this one date
    if (!TIME_RE.test(String(v))) return;
    ui.startEdit = false; ui.startNew = null;
    if (!days) { mutateDay(wd, function (x) { x.start = v; }); return; }
    var st = clone(S.schedule.starts || {}); days.forEach(function (d) { st[d] = v; });
    S.schedule.starts = st; if (ui.weekDirty && ui.starts) days.forEach(function (d) { ui.starts[d] = v; }); else ui.starts = null;
    saveSettings();
    if (S.days[wd] && S.days[wd].start) mutateDay(wd, function (x) { x.start = null; }); else render(true);
  }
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
  function go(view) { flushNotes(); ui.view = view; ui.setup = null; ui.autoMsg = null; ui.autoReplan = false; ui.busy = null; ui.busyMsg = null; ui.busyErr = null; try { history.replaceState(null, '', '#' + view); } catch (e) {} if (view === 'resources') loadFiles(); render(true); window.scrollTo(0, 0); }

  function render(force) {
    var wd = S.screen === 'app' ? workDate() : '', phase = S.screen === 'app' ? phaseOf(getDay(wd)) : '';
    var sig = JSON.stringify([S, ui, wd, phase, pending]);
    if (!force && sig === lastSig) return;
    lastSig = sig; lastPhase = phase; lastWd = wd; lastToday = todayStr(); lastTimes = timeSig(wd); shownErr = S.saveError;
    var root = $('root'), act = document.activeElement, focusId = act && act.id, selS = null, selE = null, scr = act && act.tagName === 'TEXTAREA' ? act.scrollTop : 0;
    if (focusId && (act.tagName === 'TEXTAREA' || (act.tagName === 'INPUT' && act.type === 'text'))) { try { selS = act.selectionStart; selE = act.selectionEnd; } catch (e) {} }
    root.textContent = '';
    if (S.screen !== 'app') { add(root, gateView()); return; }
    add(root, [barView(), h('main', { class: 'wrap' }, alertView(),
      S.fresh || ui.setup ? setupView() : ui.view === 'calendar' ? calendarView(wd) : ui.view === 'schedule' ? scheduleView() : ui.view === 'log' ? logView(wd) : ui.view === 'notes' ? notesView() : ui.view === 'resources' ? resourcesView() : todayView(wd), footView())]);
    if (focusId) { var el = $(focusId); if (el && el !== document.activeElement) { el.focus(); if (scr) el.scrollTop = scr; if (selS != null && el.setSelectionRange) { try { el.setSelectionRange(selS, selE); } catch (e) {} } } }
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
  // A page left open keeps running the code it loaded. Compare app.js on the server with the copy seen at start.
  function checkBuild() {
    if (IS_LOCAL || !window.fetch || newBuild) return;
    fetch('app.js', { method: 'HEAD', cache: 'no-store' }).then(function (r) {
      var t = r.ok && (r.headers.get('etag') || r.headers.get('last-modified')); if (!t) return;
      if (buildTag === null) buildTag = t; else if (t !== buildTag) { newBuild = true; render(true); }
    }).catch(function () {});
  }
  function alertView() {
    if (S.saveError) return h('p', { class: 'alert' }, 'The last change has not reached your account yet (' + S.saveError + '). Changes to your day and your notepad are kept on this device and sent again when the connection is back. A weekly schedule change needs saving again.');
    if (newBuild) return h('p', { class: 'note', role: 'status' }, 'A new version of Study Lock is out. ',
      h('button', { class: 'linkbtn', type: 'button', onclick: function () { flushNotes(); location.reload(); } }, 'Reload to get it'), pending ? ' (wait until “Saving…” is done)' : '');
    if (S.mode === 'local') return h('p', { class: 'note' }, 'Local preview: nothing is sent to a database, and data stays in this browser.');
    return null;
  }
  function footView() {
    var c = h('input', { type: 'checkbox', id: 'chime', checked: chimeOn(), onchange: function (ev) { try { localStorage.setItem(LS_CHIME, ev.target.checked ? '1' : '0'); } catch (e) {} } });
    return h('footer', { class: 'foot' }, h('span', { id: 'save-state' }, saveText()),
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

  // ----- Extra study: something studied outside the plan, logged by hand -----
  // Saved as a closed study entry marked adhoc. It adds to the time studied, the subject totals, the streak and the
  // next day's recall, but is not a planned block: it never changes the plan, its clock times or the missed count.
  var EXTRA_MINS = [15, 30, 45, 60, 90, 120, 150, 180, 240];
  function extrasOf(d) { var en = d.entries || {}; return Object.keys(en).filter(function (k) { return en[k].adhoc; }).sort(function (a, b) { return (en[a].endedAt || 0) - (en[b].endedAt || 0); }); }
  function openExtra(date) {
    ui.extra = { date: date, title: '', track: subjects()[0].id, minutes: 30, learnt: '', err: null }; ui.extraDel = null; render(true);
    var el = $('extra-title'); if (el) el.focus();
  }
  function saveExtra() {
    var x = ui.extra; if (!x) return;
    var title = x.title.trim();
    if (!title) { x.err = 'Write what you studied.'; render(true); var el = $('extra-title'); if (el) el.focus(); return; }
    var sub = subjOf(x.track) && x.track !== 'other' ? subjOf(x.track) : null;
    var e = { kind: 'study', track: sub ? x.track : 'other', subject: sub ? sub.name : 'Other', title: title.slice(0, 120), minutes: x.minutes, status: 'done', adhoc: true, learnt: x.learnt.trim(), endedAt: now() };
    ui.extra = null; mutateDay(x.date, function (d) { d.entries['x' + newId()] = e; });
  }
  function removeCtl(date, k) {
    if (ui.extraDel !== k) return h('div', { class: 'rowact' }, btn('Remove', 'quiet small', function () { ui.extraDel = k; render(true); }));
    return h('div', { class: 'rowact' }, h('span', { class: 'count' }, 'Remove this entry from the log?'),
      btn('Remove', 'danger small', function () { ui.extraDel = null; mutateDay(date, function (d) { delete d.entries[k]; }); }),
      btn('Keep it', 'quiet small', function () { ui.extraDel = null; render(true); }));
  }
  function extraForm(date) {
    var x = ui.extra;
    return h('div', { class: 'extraform' },
      h('div', { class: 'formrow' },
        h('div', { class: 'field grow' }, h('label', { for: 'extra-title' }, 'What did you study?'),
          h('input', { type: 'text', id: 'extra-title', maxlength: '120', placeholder: 'For example: a blog post on KV-cache paging', value: x.title, oninput: function (ev) { x.title = ev.target.value; } })),
        h('div', { class: 'field' }, h('label', { for: 'extra-track' }, 'Subject'),
          h('select', { id: 'extra-track', value: x.track, onchange: function (ev) { x.track = ev.target.value; } },
            subjects().map(function (s) { return h('option', { value: s.id }, s.name); }), h('option', { value: 'other' }, 'Something else'))),
        h('div', { class: 'field' }, h('label', { for: 'extra-mins' }, 'Time spent'),
          h('select', { id: 'extra-mins', value: String(x.minutes), onchange: function (ev) { x.minutes = +ev.target.value; } },
            EXTRA_MINS.map(function (m) { return h('option', { value: String(m) }, fmtDur(m)); })))),
      noteField('extra-learnt', 'What I learnt (optional)', 'The key idea, and anything you got wrong.', x.learnt, function (ev) { x.learnt = ev.target.value; }),
      x.err ? h('p', { class: 'alert', role: 'alert' }, x.err) : null,
      h('div', { class: 'row' }, btn(date === todayStr() ? 'Add to today’s log' : 'Add to the log of ' + fmtDate(date), '', saveExtra),
        btn('Cancel', 'quiet', function () { ui.extra = null; render(true); })));
  }
  function extraPanel(day, date, withRows) { // withRows: list the extra entries here (the Calendar lists them under Log)
    var keys = withRows ? extrasOf(day) : [], open = ui.extra && ui.extra.date === date;
    var rows = keys.length ? h('ul', { class: 'blocks' }, keys.map(function (k) {
      var e = day.entries[k], li = h('li', null, h('span', { class: 'when' }, fmtDur(e.minutes)),
        h('span', null, h('span', { class: 'name' }, e.title), ' ', chip(e.track, e.subject)), h('span', { class: 'pill done' }, 'Extra'));
      if (e.learnt) add(li, h('p', { class: 'note' }, e.learnt));
      add(li, removeCtl(date, k)); return li;
    })) : null;
    return h('div', { class: 'extra' },
      h('div', { class: 'calhead' }, h('h2', null, 'Extra study'), open ? null : btn('Log extra study', 'quiet small', function () { openExtra(date); })),
      open ? extraForm(date) : (keys.length ? null : h('p', { class: 'hint' }, 'Studied something that was not in the plan' + (date === todayStr() ? ' today' : ' that day') + '? Log it here. It adds to your study time and shows in the log, and your planned blocks stay as they are.')),
      rows);
  }

  // ----- To-do (today) -----
  function todayView(wd) {
    var day = getDay(wd), plan = planOf(wd), pd = prevDate(wd), prev = pd ? getDay(pd) : null;
    var stat = function (l, v) { return h('div', null, h('dt', null, l), h('dd', null, v)); }, n = streak(wd);
    var top = h('div', { class: 'top' },
      h('div', null, h('h1', null, fmtDate(wd, true)), h('p', { class: 'dateline' }, day.mark ? [markChip(day.mark), day.mark.note ? ' ' + day.mark.note : null] : (wd !== todayStr() ? (phaseOf(day) === 'running' ? 'Continuing a block locked before midnight' : 'A block locked on this day is still open. Close it to move on to today.') : (targetOf(wd) ? fmtDur(targetOf(wd)) + ' planned, in order.' : 'Nothing planned today.')))),
      h('dl', { class: 'stats' }, stat('Studied today', fmtDur(studiedMin(day)) + ' of ' + fmtDur(targetOf(wd))), stat('Blocks closed', plan.filter(function (b) { var e = day.entries[b.id]; return isStudy(b) && e && e.status === 'done'; }).length + ' of ' + plan.filter(isStudy).length), stat('Streak', n + (n === 1 ? ' day' : ' days'))));
    return [top, missedNote(wd), autoNote(), startPrompt(wd, plan), nowPanel(day, plan, wd, pd, prev), h('div', { class: 'cols' }, todayPanel(day, plan, wd), h('div', { style: 'display:flex;flex-direction:column;gap:22px;min-width:0' }, sitesPanel(), prevPanel(day, pd, prev, wd), upcomingPanel(wd)))];
  }
  // Hour, minute and AM/PM as three lists, so the half of the day is never left to guesswork. Gives 'HH:MM', or '' for none.
  function timePick(id, value, onchange, allowNone) {
    var has = TIME_RE.test(String(value)), H = has ? +value.slice(0, 2) : 9, i, list = [];
    var st = { h: has ? String(H % 12 || 12) : (allowNone ? '' : '9'), m: has ? value.slice(3, 5) : '00', ap: H >= 12 ? 'PM' : 'AM' };
    var emit = function () { onchange(st.h === '' ? '' : pad((+st.h % 12) + (st.ap === 'PM' ? 12 : 0)) + ':' + st.m); };
    for (i = 0; i < 60; i += 5) list.push(pad(i)); if (list.indexOf(st.m) < 0) { list.push(st.m); list.sort(); }
    return h('span', { class: 'timepick' },
      h('select', { id: id, 'aria-label': 'Hour', value: st.h, onchange: function (ev) { st.h = ev.target.value; emit(); } }, allowNone ? h('option', { value: '' }, 'None') : null,
        [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(function (x) { return h('option', { value: String(x) }, String(x)); })),
      h('select', { id: id + '-m', 'aria-label': 'Minute', value: st.m, onchange: function (ev) { st.m = ev.target.value; emit(); } }, list.map(function (x) { return h('option', { value: x }, x); })),
      h('select', { id: id + '-ap', 'aria-label': 'AM or PM', value: st.ap, onchange: function (ev) { st.ap = ev.target.value; emit(); } }, h('option', { value: 'AM' }, 'AM'), h('option', { value: 'PM' }, 'PM')));
  }
  function startForm(wd, cur) {
    var bz = busyOf(wd), dow = parseDate(wd).getDay(), week = dow >= 1 && dow <= 5;
    if (ui.startNew == null) ui.startNew = cur || (bz ? bz.to : '09:00');
    return h('div', { class: 'formrow' },
      h('div', { class: 'field' }, h('label', { for: 'start-new' }, 'Start time'), timePick('start-new', ui.startNew, function (v) { ui.startNew = v; })),
      btn('Use every day', 'small', function () { setStart(wd, ui.startNew, [0, 1, 2, 3, 4, 5, 6]); }),
      btn(week ? 'Monday to Friday only' : 'Saturday and Sunday only', 'quiet small', function () { setStart(wd, ui.startNew, week ? [1, 2, 3, 4, 5] : [0, 6]); }),
      btn('Only today', 'quiet small', function () { setStart(wd, ui.startNew, null); }),
      cur ? btn('Cancel', 'quiet small', function () { ui.startEdit = false; ui.startNew = null; render(true); }) : null);
  }
  function startPrompt(wd, plan) { // shown until the day has a start time; without one nothing can be marked missed during the day
    var off = false; try { off = localStorage.getItem(LS_NOSTART) === '1'; } catch (e) {}
    if (off || wd !== todayStr() || startOf(wd) || !plan.some(isStudy)) return null;
    return h('section', { class: 'panel' }, h('div', { class: 'calhead' }, h('h2', null, 'When does your study day start?'),
        btn('No start time', 'quiet small', function () { try { localStorage.setItem(LS_NOSTART, '1'); } catch (e) {} render(true); })),
      h('p', { class: 'sub' }, 'With a start time every block gets a clock time. A block you have not locked by its end time is marked missed, and you can then do it late or move it to tomorrow.'),
      startForm(wd, null));
  }
  function sitesPanel() { // links saved at the top level of Resources
    var links = linksIn(null); if (!links.length) return null;
    return h('section', { class: 'panel' }, h('div', { class: 'calhead' }, h('h2', null, 'Study sites'), btn('Manage', 'quiet small', function () { ui.lib.folder = null; go('resources'); })),
      h('div', { class: 'links' }, links.slice(0, 24).map(function (l) { return h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, l.title); })));
  }

  // Push the next block: by an hour, or to a time picked here. Only for today, once blocks have clock times.
  function laterRow(b, w, wd) {
    if (!w || wd !== todayStr()) return null;
    var hm = function (m) { return pad(Math.floor(m / 60)) + ':' + pad(m % 60); }, fits = function (m) { return m + b.minutes <= 1440; };
    var from = Math.round((w.from - parseDate(wd).getTime()) / 60000), hour = Math.max(from + 60, nowMin(wd));
    var L = ui.later && ui.later.id === b.id ? ui.later : null;
    if (!L) return h('div', { class: 'row' }, h('span', { class: 'count' }, 'Want to do it later today?'),
      btn(fits(hour) ? 'Push 1 hour (to ' + fmtHM(hm(hour)) + ')' : 'Push 1 hour', 'quiet small', function () { pushBlock(b, hm(hour)); }, !fits(hour)),
      btn('Pick a later time', 'quiet small', function () { ui.later = { id: b.id, v: hm(fits(hour) ? hour : Math.min(from, 1435)), err: null }; render(true); }),
      b.at ? btn('Back to planned time', 'quiet small', function () { pushBlock(b, null); }) : null);
    return h('div', null,
      h('div', { class: 'formrow' },
        h('div', { class: 'field' }, h('label', { for: 'later-at' }, 'New start time'), timePick('later-at', L.v, function (v) { L.v = v; })),
        btn('Move it there', 'small', function () {
          var m = hmMin(L.v);
          if (m < nowMin(wd)) L.err = 'Pick a time later than now. To do it on another day, use Move to tomorrow.';
          else if (!fits(m)) L.err = 'A ' + fmtDur(b.minutes) + ' block starting then would run past midnight. Pick an earlier time, or move it to tomorrow.';
          else { pushBlock(b, L.v); return; }
          render(true);
        }),
        btn('Cancel', 'quiet small', function () { ui.later = null; render(true); })),
      L.err ? h('p', { class: 'alert', role: 'alert' }, L.err) : h('p', { class: 'hint' }, 'The blocks after it move later too. Office hours are still kept free.'));
  }
  function pastStop(wd, win) { // a warning when pushed blocks now run past the stop-studying time
    var late = S.schedule.late, end = 0; if (!late || !win) return '';
    planOf(wd).forEach(function (b) { var x = win[b.id]; if (b.kind === 'study' && x && !x.gap && x.to > end) end = x.to; });
    return end > parseDate(wd).getTime() + hmMin(late) * 60000 ? ' Your last block now ends at ' + fmtTime(end) + ', after your stop time of ' + fmtHM(late) + '.' : '';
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
    var ag = agenda(wd), next = ag.next, missed = ag.missed, win = ag.win;
    if (!plan.length) { add(n, [h('p', { class: 'eyebrow' }, 'Now'), h('h3', null, 'No blocks are planned for today'), h('div', { class: 'row' }, btn('Change today’s schedule', '', function () { editDay(wd); }))]); return n; }
    if (!next && !missed.length) { add(n, [h('p', { class: 'eyebrow' }, 'Now'), h('h3', null, 'Today is closed'), h('p', { class: 'sub' }, fmtDur(studiedMin(day)) + ' studied across ' + doneCount(day) + ' closed blocks. Tomorrow starts with recalling what you wrote today.')]); return n; }
    if ((!next || next.kind === 'study') && prev && hasNotes(prev) && !day.recall) {
      var c2 = counter(drafts.recall.trim().length, MIN_RECALL), rb = btn('Save recall and show my notes', '', function () { saveRecall(drafts.recall, pd); }, drafts.recall.trim().length < MIN_RECALL);
      add(n, [h('p', { class: 'eyebrow' }, 'Before you start'), h('h3', null, 'What did you learn on ' + fmtDate(pd) + '?'),
        h('p', { class: 'sub' }, 'Write it from memory. Your notes from that day stay hidden until you save this, then you can compare the two.'),
        noteField('recall', 'From memory', 'Topics, the key idea of each, anything you remember getting wrong.', drafts.recall,
          function (ev) { drafts.recall = ev.target.value; var l = drafts.recall.trim().length; rb.disabled = l < MIN_RECALL; setCount(c2, l, MIN_RECALL); }),
        h('div', { class: 'row' }, rb, c2)]);
      return n;
    }
    if (!next) { // every block left has passed its planned time
      add(n, [h('p', { class: 'eyebrow' }, 'Planned time is over'), h('h3', null, missed.length === 1 ? '1 block was missed today' : missed.length + ' blocks were missed today'),
        h('p', { class: 'sub' }, 'You can still do one now, or move ' + (missed.length === 1 ? 'it' : 'them') + ' to tomorrow. Anything left as it is stays marked missed.'),
        h('div', { class: 'row' }, btn('Lock “' + short(missed[0].title, 30) + '” now', '', function () { startBlock(missed[0]); }),
          btn(missed.length === 1 ? 'Move it to tomorrow' : 'Move all ' + missed.length + ' to tomorrow', 'quiet', function () { moveBlocks(missed); }))]);
      return n;
    }
    if (next.kind === 'break') {
      add(n, [h('p', { class: 'eyebrow' }, 'Next'), h('h3', null, fmtDur(next.minutes) + ' break'), h('p', { class: 'task' }, next.task),
        h('div', { class: 'row' }, btn('Start ' + next.minutes + ' minute break', '', function () { startBlock(next); }), btn('Skip break', 'quiet', function () { skipBreak(next); }))]);
      return n;
    }
    var w = win && win[next.id], late = !!w && now() > w.from;
    add(n, [h('p', { class: 'eyebrow' }, late ? 'Late' : 'Next', chip(next.track)), h('h3', null, next.title),
      w ? h('p', { class: 'sub' }, 'Planned for ' + fmtTime(w.from) + ' to ' + fmtTime(w.to) + '.' + (late ? ' It should have started already. If it is not locked by ' + fmtTime(w.to) + ', it is marked missed.' : '')
        + (next.at ? ' You pushed it to this time, and the blocks after it moved later too.' + pastStop(wd, win) : '')) : null,
      next.task ? h('p', { class: 'task' }, next.task) : null, linkList(next.links),
      h('div', { class: 'row' }, btn('Lock ' + fmtDur(next.minutes), '', function () { startBlock(next); }), h('span', { class: 'count' }, 'Once locked, the timer cannot be paused and blocks cannot be reordered.')),
      laterRow(next, w, wd),
      h('div', { class: 'row' }, h('span', { class: 'count' }, 'Cannot do this block today?'), btn('Move to tomorrow', 'quiet small', function () { moveBlocks([next]); }), btn('Mark as missed', 'quiet small', function () { markMissed(next); })),
      missed.length ? h('p', { class: 'sub' }, (missed.length === 1 ? '1 earlier block was' : missed.length + ' earlier blocks were') + ' missed today. In the list below you can do one now or move it to tomorrow.') : null]);
    return n;
  }

  function blockRows(day, plan, showState, wd) {
    var isToday = showState && wd === todayStr(), win = isToday ? windows(wd) : null, ag = isToday ? agenda(wd) : null;
    var canAct = isToday && !day.active && !recallDue(wd, day), bz = isToday ? busyOf(wd) : null;
    var ul = h('ul', { class: 'blocks' }), off = 0, nextId = null;
    if (ag) nextId = ag.next ? ag.next.id : null;
    else plan.forEach(function (b) { if (!nextId && !day.entries[b.id] && !(day.active && day.active.id === b.id)) nextId = b.id; });
    plan.forEach(function (b) {
      var e = day.entries[b.id], s = stateOf(b, day, win), study = b.kind === 'study', w = win && win[b.id], pill = null;
      if (showState) {
        if (s === 'live') pill = h('span', { class: 'pill live' }, now() < day.active.endsAt ? 'Locked now' : 'Needs a note');
        else if (s === 'done') pill = h('span', { class: 'pill done' }, study ? 'Closed' : 'Taken');
        else if (s === 'broken') pill = h('span', { class: 'pill broken' }, 'Broken at ' + (e.spentMin || 0) + ' min');
        else if (s === 'skipped') pill = h('span', { class: 'pill' }, 'Skipped');
        else if (s === 'missed' || (s === 'overdue' && study)) pill = h('span', { class: 'pill broken' }, 'Missed');
        else if (s === 'moved') pill = h('span', { class: 'pill open' }, 'Moved' + (e.movedTo ? ' to ' + fmtDate(e.movedTo) : ''));
        else if (s === 'overdue') pill = h('span', { class: 'pill' }, 'Passed');
        else if (b.id === nextId && !day.active) pill = s === 'late' && study ? h('span', { class: 'pill open' }, 'Late') : h('span', { class: 'pill next' }, 'Next');
        else pill = h('span', { class: 'pill' }, 'Waiting');
      } else pill = h('span', { class: 'when' }, fmtDur(b.minutes));
      if (w && w.office && bz) add(ul, h('li', { class: 'officerow' }, bz.label + ', ' + fmtHM(bz.from) + ' to ' + fmtHM(bz.to) + '. No study blocks in these hours.'));
      if (w && w.gap) return; // a break that fell inside those hours
      var li = h('li', { class: b.kind === 'break' ? 'break' : '' },
        h('span', { class: 'when' }, w ? fmtRange(w.from, w.to) : (showState ? fmtDur(b.minutes) : fmtOffset(off) + '–' + fmtOffset(off + b.minutes))),
        h('span', null, h('span', { class: 'name' }, b.title), study ? [' ', chip(b.track)] : null), pill);
      if (showState && e && e.learnt) add(li, h('p', { class: 'note' }, e.learnt));
      if (showState && e && e.status === 'broken' && e.reason) add(li, h('p', { class: 'note' }, 'Reason: ' + e.reason));
      if (canAct && study && (s === 'missed' || s === 'overdue')) add(li, h('div', { class: 'rowact' },
        btn('Do it now', 'quiet small', function () { startBlock(b); }), btn('Move to tomorrow', 'quiet small', function () { moveBlocks([b]); })));
      add(ul, li); off += b.minutes;
    });
    return ul;
  }
  function missedNote(wd) {
    var days = [], i; for (i = 1; i <= 7; i++) { var ds = addDays(wd, -i); if (missedOf(ds, wd).length) days.push(ds); }
    if (!days.length) return null;
    return h('p', { class: 'alert' }, days.length === 1 ? 'Missed blocks on ' + fmtDate(days[0]) + '. ' : 'Missed blocks on ' + days.length + ' of the last 7 days, most recently ' + fmtDate(days[0]) + '. ',
      'They are marked in the Calendar and the Dashboard. If a day was a planned day off, mark it as Off day in the Calendar.');
  }
  function todayPanel(day, plan, wd) {
    var st = startOf(wd);
    return h('section', { class: 'panel' }, h('div', { class: 'calhead' }, h('h2', null, 'Today’s blocks'), btn('Change today’s schedule', 'quiet small', function () { editDay(wd); }, !!day.active)),
      st && wd === todayStr() ? (ui.startEdit ? startForm(wd, st) : h('p', { class: 'hint' }, 'Starts at ' + fmtHM(st) + '. A block not locked by its end time is marked missed. ',
        h('button', { class: 'linkbtn', type: 'button', onclick: function () { ui.startEdit = true; ui.startNew = st; render(true); } }, 'Change start time'))) : null,
      plan.length ? blockRows(day, plan, true, wd) : h('p', { class: 'muted' }, 'Nothing planned.'),
      extraPanel(day, wd, true));
  }
  function entryList(d, hideNotes, date) { // blocks marked missed are listed by missedOf, not here. date: offer Remove on extra study
    var at = function (k) { return d.entries[k].startedAt || d.entries[k].endedAt || 0; };
    var keys = Object.keys(d.entries || {}).filter(function (k) { return d.entries[k].kind === 'study' && d.entries[k].status !== 'missed'; }).sort(function (a, b) { return at(a) - at(b); });
    return keys.map(function (k) {
      var e = d.entries[k], moved = e.status === 'moved';
      var pill = e.adhoc ? h('span', { class: 'pill done' }, 'Extra · ' + fmtDur(e.minutes)) : e.status === 'done' ? h('span', { class: 'pill done' }, 'Closed · ' + fmtDur(e.minutes))
        : moved ? h('span', { class: 'pill open' }, 'Moved' + (e.movedTo ? ' to ' + fmtDate(e.movedTo) : ''))
        : h('span', { class: 'pill broken' }, 'Broken at ' + (e.spentMin || 0) + ' of ' + e.minutes + ' min');
      return h('div', { class: 'entry' }, h('div', { class: 'head' }, chip(e.track, e.subject), h('span', { class: 'title' }, e.title), pill),
        moved ? h('p', { class: 'text empty' }, 'Rescheduled. Not studied on this day.')
          : hideNotes ? h('p', { class: 'text empty' }, 'Hidden until you write today’s recall.') : (e.learnt ? h('p', { class: 'text' }, e.learnt) : h('p', { class: 'text empty' }, 'No note written.')),
        (!hideNotes && e.status === 'broken' && e.reason) ? h('p', { class: 'text empty' }, 'Reason for stopping: ' + e.reason) : null,
        date && e.adhoc ? removeCtl(date, k) : null);
    });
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

  // ----- Dashboard (progress, then the daily log) -----
  function progress(wd) {
    var p = { due: 0, closed: 0, missed: 0, subs: {}, total: 0, week: 0, weekPlan: 0 }, i, k;
    for (i = 13; i >= 0; i--) {
      var ds = addDays(wd, -i), d = getDay(ds);
      for (k in d.entries) {
        var e = d.entries[k]; if (e.kind !== 'study') continue;
        if (e.status === 'done' && !e.adhoc) p.closed++;
        if ((e.status === 'done' || e.status === 'broken') && !e.adhoc) p.due++;
        var m = e.status === 'done' ? e.minutes : (e.spentMin || 0); if (!m) continue;
        var x = subjOf(e.track), key = x ? x.id : '~' + (e.subject || 'Other');
        if (!p.subs[key]) p.subs[key] = { track: e.track, name: x ? x.name : (e.subject || 'Other'), mins: 0 };
        p.subs[key].mins += m; p.total += m;
      }
      var miss = missedOf(ds, wd).length; p.missed += miss; p.due += miss;
    }
    var mon = addDays(wd, -((parseDate(wd).getDay() + 6) % 7));
    for (i = 0; i < 7; i++) { var w = addDays(mon, i), raw = S.days[w]; p.week += raw ? studiedMin(raw) : 0; p.weekPlan += (raw && raw.target) || targetOf(w); }
    return p;
  }
  function progressView(wd) {
    var p = progress(wd), n = streak(wd), pct = p.due ? Math.round(100 * p.closed / p.due) : null, wf = p.weekPlan ? Math.min(1, p.week / p.weekPlan) : 0;
    var tile = function (k, v, s, extra) { return h('div', { class: 'tile' }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v), extra || null, h('span', { class: 's' }, s)); };
    var tiles = h('div', { class: 'tiles' },
      tile('Streak', n + (n === 1 ? ' day' : ' days'), 'in a row with a closed block'),
      tile('This week', fmtDur(p.week), p.weekPlan ? 'of ' + fmtDur(p.weekPlan) + ' planned, Monday to Sunday' : 'nothing planned this week',
        h('div', { class: 'meter', role: 'img', 'aria-label': Math.round(wf * 100) + ' percent of this week’s plan' }, h('i', { class: wf >= 1 ? 'full' : '', style: 'width:' + Math.round(wf * 100) + '%' }))),
      tile('Blocks closed', p.due ? p.closed + ' of ' + p.due : '0', pct == null ? 'no blocks have come due in the last 14 days' : pct + '% of the blocks that came due, last 14 days'),
      tile('Missed', String(p.missed), (p.missed === 1 ? 'block' : 'blocks') + ' in the last 14 days'));
    var rows = subjects().map(function (x) { return { track: x.id, name: x.name, mins: (p.subs[x.id] || {}).mins || 0 }; });
    Object.keys(p.subs).forEach(function (k) { if (k.charAt(0) === '~') rows.push(p.subs[k]); });
    var max = Math.max.apply(null, rows.map(function (r) { return r.mins; }).concat([1]));
    var bars = h('section', { class: 'panel' }, h('h2', null, 'Time by subject, last 14 days'),
      p.total ? h('div', { class: 'hbars' }, rows.map(function (r) {
        return [chip(r.track, r.name), h('div', { class: 'track', title: r.name + ': ' + fmtDur(r.mins) }, r.mins ? h('i', { style: 'width:' + (100 * r.mins / max).toFixed(1) + '%' }) : null), h('span', { class: 'val' }, fmtDur(r.mins))];
      })) : h('p', { class: 'muted' }, 'No study time in the last 14 days yet. Close a block and it shows here.'),
      p.total ? h('p', { class: 'hint' }, fmtDur(p.total) + ' studied in total.') : null);
    return [h('div', { class: 'top' }, h('div', null, h('h1', null, 'Dashboard'), h('p', { class: 'dateline' }, 'Your progress, counted from the blocks you lock and close.'))), tiles, bars];
  }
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
    for (j = 0; j <= 90; j++) { var md = addDays(wd, -j); if (!inList[md] && missedOf(md, wd).length) keys.push(md); } // days with nothing locked at all
    keys.sort().reverse();
    if (!keys.length) add(list, h('p', { class: 'muted' }, 'No blocks closed yet. Each closed block and its note is listed here by day.'));
    (ui.showAll ? keys : keys.slice(0, 10)).forEach(function (k, idx) {
      var d = getDay(k), open = ui.open[k] != null ? ui.open[k] : idx === 0;
      var broken = Object.keys(d.entries).filter(function (x) { return d.entries[x].status === 'broken'; }).length, miss = missedOf(k, wd), xn = extrasOf(d).length;
      add(list, h('details', { class: 'dayrow', open: open, ontoggle: function (ev) { ui.open[k] = ev.target.open; } },
        h('summary', null, h('span', { class: 'dname' }, fmtDate(k)), h('span', { class: 'dmins' }, fmtDur(studiedMin(d)) + ' of ' + fmtDur((S.days[k] && S.days[k].target) || targetOf(k) || 240)),
          hasEntries(d) && (doneCount(d) > xn || !xn) ? h('span', { class: 'pill done' }, (doneCount(d) - xn) + ' closed') : null, xn ? h('span', { class: 'pill done' }, xn + ' extra') : null, broken ? h('span', { class: 'pill broken' }, broken + ' broken') : null,
          miss.length ? h('span', { class: 'pill broken' }, missedLabel(k, miss)) : null, d.mark ? markChip(d.mark) : null),
        h('div', { class: 'body' }, d.recall ? h('div', { class: 'entry' }, h('div', { class: 'head' }, h('span', { class: 'title' }, 'Recall of ' + (d.recall.about ? fmtDate(d.recall.about) : 'the day before'))), h('p', { class: 'text' }, d.recall.text)) : null, entryList(d, false),
          miss.map(function (b) { return h('div', { class: 'entry' }, h('div', { class: 'head' }, chip(b.track), h('span', { class: 'title' }, b.title), h('span', { class: 'pill broken' }, 'Missed · ' + fmtDur(b.minutes))), h('p', { class: 'text empty' }, k === todayStr() ? 'Not locked in its planned time.' : 'Not locked that day.')); }))));
    });
    if (keys.length > 10) add(list, h('div', { class: 'row' }, btn(ui.showAll ? 'Show the last 10 days only' : 'Show all ' + keys.length + ' days', 'quiet', function () { ui.showAll = !ui.showAll; render(true); })));
    return [progressView(wd), s, list];
  }

  // ----- Calendar -----
  function selectDay(date) { ui.calSel = date; var m = getDay(date).mark; ui.mark = { type: m ? m.type : '', note: m ? (m.note || '') : '' }; ui.dayEdit = null; if (ui.extra && ui.extra.date !== date) ui.extra = null; ui.extraDel = null; }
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
          changed ? h('span', { class: 'chg' }, d.auto ? 'Auto-planned' : 'Schedule changed') : null,
          m > 0 ? h('span', { class: 'fill' }, h('i', { class: frac >= 1 ? 'full' : '', style: 'width:' + Math.round(frac * 100) + '%' })) : null));
      })(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
    }
    var cal = h('section', { class: 'panel' },
      h('div', { class: 'calhead' }, h('span', { class: 'month' }, first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })),
        h('div', { class: 'row' }, btn('← Earlier', 'quiet small', function () { shift(-1); }), btn('This month', 'quiet small', function () { ui.calMonth = wd.slice(0, 7); selectDay(wd); render(true); }), btn('Later →', 'quiet small', function () { shift(1); }))),
      grid, h('p', { class: 'legend' }, h('span', { style: '--k: var(--good)' }, 'Full day studied'), h('span', { style: '--k: var(--accent)' }, 'Part studied')));
    return h('div', { class: 'cols' }, cal, dayPanel(ui.calSel, wd));
  }
  function dayPill(b, d, missId, past) {
    var e = d.entries[b.id], st = e && e.status;
    if (missId[b.id] || st === 'missed') return [h('span', { class: 'pill broken' }, 'Missed'), ' '];
    if (!e || b.kind !== 'study') return null;
    if (st === 'moved') return [h('span', { class: 'pill open' }, 'Moved'), ' '];
    return past ? [h('span', { class: 'pill ' + (st === 'done' ? 'done' : 'broken') }, st === 'done' ? 'Closed' : 'Broken'), ' '] : null;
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
          var blocks = ui.dayEdit.blocks.map(cleanBlock); ui.dayEdit = null; mutateDay(date, function (x) { x.plan = started.concat(blocks); x.auto = null; });
        }), btn('Cancel', 'quiet', function () { ui.dayEdit = null; render(true); }))]);
    } else {
      var custom = !!d.plan && !hasEntries(d) && !d.active;
      add(p, [h('div', { class: 'calhead' }, h('h2', null, 'Schedule for this day'), custom ? h('span', { class: 'pill open' }, d.auto ? 'Auto-planned' : 'Changed for this day') : null),
        plan.length ? h('ul', { class: 'plain' }, plan.map(function (b) { return h('li', null, h('span', null, b.title, b.kind === 'study' ? [' ', chip(b.track)] : null), h('span', { class: 'mins' }, dayPill(b, d, missId, past), fmtDur(b.minutes))); })) : h('p', { class: 'muted' }, 'Nothing planned.'),
        miss.length ? h('p', { class: 'hint' }, 'Missed blocks break your streak. If this was a planned day off, choose Off day above and save the mark.') : null,
        h('p', { class: 'hint' }, fmtDur(plan.filter(isStudy).reduce(function (a, b) { return a + b.minutes; }, 0)) + ' of study' + (startOf(date) ? ', starts at ' + fmtHM(startOf(date)) : '') + (past ? '' : ', ' + DOW[parseDate(date).getDay()] + ' schedule' + (custom ? ' with changes' : ''))),
        past ? null : h('div', { class: 'row' }, btn('Change this day’s schedule', 'quiet small', function () { editDay(date); }, !!d.active),
          custom ? btn('Use the weekly schedule again', 'quiet small', function () { mutateDay(date, function (x) { x.plan = null; }); }) : null)]);
    }
    if (entryList(d, false).length || d.recall) add(p, [h('h2', null, 'Log'), d.recall ? h('div', { class: 'recallbox' }, h('span', { class: 'eyebrow' }, 'Recall written that day'), h('p', { class: 'text' }, d.recall.text)) : null, h('div', null, entryList(d, false, date))]);
    if (date <= wd) add(p, extraPanel(d, date, false));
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

  // ---------- Auto-plan ----------
  // A rule-based planner: no AI and no outside service. It reads only this account's own record and proposes the
  // days from tomorrow to Sunday as one-day plans. The weekly schedule stays the base, and nothing changes until
  // the plan is accepted. Turning it off puts the days it planned back on the weekly schedule.
  function autoRange() { var from = addDays(todayStr(), 1); return { from: from, to: addDays(from, 6 - (parseDate(from).getDay() + 6) % 7) }; }
  function autoDue() { var a = S.schedule && S.schedule.auto; return !!(a && a.on && !S.fresh && (!a.until || a.until < autoRange().from)); }
  function isRecallBlock(b, subs) { var x = subjOf(b.track, subs); return /recall|review|revis/i.test(b.title) || !!(x && /^(review|recall|revision)$/i.test(x.name.trim())); }
  function nameIn(name, text) { // is a subject named in a calendar note? whole name, or any of its words of four letters or more
    var esc = function (w) { return w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }, has = function (w) { return new RegExp('(^|[^a-z0-9])' + esc(w) + '([^a-z0-9]|$)').test(text); };
    name = name.toLowerCase().trim(); if (!name) return false;
    return has(name) || name.split(/\s+/).some(function (w) { return w.length >= 4 && has(w); });
  }
  function autoPlan() {
    var r = autoRange(), t = todayStr(), since = sinceDate(), subs = subjects(), out = { from: r.from, to: r.to, days: [], why: [] }, i, ds;
    var name = function (id) { var x = subjOf(id, subs); return x ? x.name : 'Other'; };

    // 1. The record: the 14 days before today.
    var P = {}, A = {}, histDays = 0, missedQ = {}, started = 0, brokenN = 0, spent = [];
    for (i = 1; i <= 14; i++) {
      (function (date, recent) {
        var raw = S.days[date] || {}, ent = raw.entries || {}, any = false;
        if (date < since || (raw.mark && raw.mark.type === 'off')) return;
        planOf(date).forEach(function (b) {
          var e = ent[b.id]; if (b.kind !== 'study' || (e && e.status === 'moved')) return;
          any = true; P[b.track] = (P[b.track] || 0) + b.minutes;
          if (e && (e.status === 'done' || e.status === 'broken')) {
            A[b.track] = (A[b.track] || 0) + (e.status === 'done' ? e.minutes : (e.spentMin || 0)); started++;
            if (e.status === 'broken') { brokenN++; spent.push(e.spentMin || 0); }
          } else if (recent && !isRecallBlock(b, subs)) (missedQ[b.track] = missedQ[b.track] || []).push({ b: b, on: date });
        });
        if (any) histDays++;
      })(addDays(t, -i), i <= 7);
    }

    // 2. The days to plan, each starting from the weekly schedule.
    var slots = [], T = {};
    for (ds = r.from; ds <= r.to; ds = addDays(ds, 1)) {
      (function (date) {
        var raw = S.days[date] || {}, day = { date: date, blocks: [], note: null, fixed: false };
        if (hasEntries(raw) || raw.active) { day.fixed = true; day.blocks = clone(planOf(date)); day.note = 'Already started, so it is left as it is.'; }
        else if (raw.mark && raw.mark.type === 'off') day.note = 'Off day in your calendar, so nothing is planned.';
        else if (raw.plan && !raw.auto) { day.fixed = true; day.blocks = clone(raw.plan); day.note = 'You changed this day yourself, so it is left as it is.'; }
        else day.blocks = clone(tmpl(date));
        out.days.push(day); if (day.fixed) return;
        day.blocks.forEach(function (b) { if (b.kind !== 'study' || isRecallBlock(b, subs) || !subjOf(b.track, subs)) return; slots.push({ day: day, b: b }); T[b.track] = (T[b.track] || 0) + b.minutes; });
      })(ds);
    }

    // 3. Catch-up and deadlines: the share of time each subject should get.
    var ids = Object.keys(T), sumP = 0, sumA = 0, total = 0, wantSum = 0, want = {}, ratio = {}, boost = {};
    ids.forEach(function (id) { if (P[id]) { sumP += P[id]; sumA += A[id] || 0; } total += T[id]; });
    var enough = histDays >= 3 && sumP > 0, mean = sumP ? sumA / sumP : 1;
    for (i = 0; i <= 14; i++) {
      (function (date, f) {
        var mk = S.days[date] && S.days[date].mark; if (!mk || !/^(interview|exam|deadline)$/.test(mk.type)) return;
        var hit = subs.filter(function (x) { return T[x.id] && nameIn(x.name, (mk.note || '').toLowerCase()); });
        hit.forEach(function (x) { if (!boost[x.id] || f > boost[x.id].f) boost[x.id] = { f: f, date: date, type: mk.type }; });
        if (!hit.length) out.why.push(MARKS[mk.type] + ' on ' + fmtDate(date) + ': its note names none of your subjects, so no subject gets extra time for it. Add a subject name to the note to change that.');
      })(addDays(t, i), i <= 7 ? 1.5 : 1.25);
    }
    ids.forEach(function (id) {
      ratio[id] = enough && P[id] ? (A[id] || 0) / P[id] : mean;
      var f = enough ? Math.max(0.5, Math.min(1.5, 1 + (mean - ratio[id]))) : 1; if (boost[id]) f *= boost[id].f;
      want[id] = T[id] * f; wantSum += want[id];
    });
    ids.forEach(function (id) { want[id] = wantSum ? want[id] * total / wantSum : T[id]; });

    // Move whole blocks from the subject furthest ahead to the one furthest behind, while that brings both closer to their share.
    var have = clone(T), count = {}, pool = {}, poolAt = {}, used = {}, gains = {}, n = 0;
    slots.forEach(function (x) { count[x.b.track] = (count[x.b.track] || 0) + 1; });
    [1, 2, 3, 4, 5, 6, 0].forEach(function (d) {
      (S.schedule.week[d] || []).forEach(function (b) {
        if (b.kind !== 'study' || isRecallBlock(b, subs)) return; var list = pool[b.track] = pool[b.track] || [];
        if (!list.some(function (x) { return x.title === b.title; })) list.push(b);
      });
    });
    var content = function (id, day) { // what goes into a block a subject gains: a block it missed in the last week, else its usual blocks in turn
      var q = missedQ[id] || [], list = pool[id] || [], i2, m, onDay = function (title) { return day.blocks.some(function (x) { return x.kind === 'study' && x.title === title; }); };
      for (i2 = 0; i2 < q.length; i2++) { m = q[i2]; if (used[id + '|' + m.b.title] || onDay(m.b.title)) continue; used[id + '|' + m.b.title] = 1; return { b: m.b, why: 'Missed ' + fmtDate(m.on) }; }
      poolAt[id] = poolAt[id] || 0;
      for (i2 = 0; i2 < list.length; i2++) { m = list[(poolAt[id] + i2) % list.length]; if (!onDay(m.title)) { poolAt[id] += i2 + 1; return { b: m, why: 'Catch-up' }; } } // prefer a title the day does not have yet
      return { b: list.length ? list[poolAt[id]++ % list.length] : { title: name(id), task: '', links: [] }, why: 'Catch-up' };
    };
    while (n < 8 && ids.length > 1) {
      var u = ids[0], o = ids[0], best = null;
      ids.forEach(function (id) { if (want[id] - have[id] > want[u] - have[u]) u = id; if (want[id] - have[id] < want[o] - have[o]) o = id; });
      var gu = want[u] - have[u], go = have[o] - want[o];
      if (u === o || count[o] <= 1) break;
      slots.forEach(function (x) {
        if (x.b.track !== o || x.b._why) return;
        var m = x.b.minutes, gain = gu + go - Math.abs(gu - m) - Math.abs(go - m); if (gain < m) return;
        var same = x.day.blocks.filter(function (y) { return y.kind === 'study' && y.track === u; }).length, score = gain * 100 - same * 50 - (boost[u] && x.day.date > boost[u].date ? 100000 : 0); // extra time for a deadline goes before it
        if (!best || score > best.score) best = { b: x.b, day: x.day, score: score };
      });
      if (!best) break;
      var bb = best.b, c = content(u, best.day);
      if (boost[u] && c.why === 'Catch-up') c.why = 'For ' + fmtDate(boost[u].date);
      have[o] -= bb.minutes; have[u] += bb.minutes; count[o]--; count[u] = (count[u] || 0) + 1;
      gains[u] = gains[u] || { n: 0, from: {} }; gains[u].n++; gains[u].from[o] = 1;
      bb._was = bb.title; bb.id = newId(); bb.track = u; bb.title = c.b.title; bb.task = c.b.task || ''; bb.links = clone(c.b.links || []); bb._why = c.why; n++;
    }
    Object.keys(gains).forEach(function (id) {
      var g = gains[id], bits = [];
      if (enough && ratio[id] < mean - 0.05) bits.push(Math.round(ratio[id] * 100) + '% of its planned time was done in the last 14 days, against ' + Math.round(mean * 100) + '% overall');
      if (boost[id]) bits.push('your ' + MARKS[boost[id].type].toLowerCase() + ' note on ' + fmtDate(boost[id].date) + ' names it');
      out.why.push(name(id) + ' gets ' + g.n + (g.n === 1 ? ' more block' : ' more blocks') + ', taken from ' + Object.keys(g.from).map(name).join(' and ') + (bits.length ? ': ' + bits.join(', and ') + '.' : '.'));
    });
    if (!n) out.why.push(!enough ? 'There are fewer than 3 days of record so far, so every subject keeps its usual share.' : 'Time per subject is in balance, so no blocks are swapped.');

    // Fit: a day must end by the stop time, around any office hours. What does not fit moves to a day with room.
    if (S.schedule.busy || S.schedule.late) {
      var late = hmMin(S.schedule.late || '23:00'), over = [], moved = 0, left = [];
      var endOf = function (date, blocks) { var st = startOf(date); return st ? flowEnd(st, blocks, busyOf(date)) : null; };
      var tidy = function (blocks) { var res = []; blocks.forEach(function (b) { if (b.kind === 'break' && (!res.length || res[res.length - 1].kind === 'break')) return; res.push(b); }); if (res.length && res[res.length - 1].kind === 'break') res.pop(); return res; };
      out.days.forEach(function (day) {
        if (day.fixed) return; var e, guard = 0;
        while ((e = endOf(day.date, day.blocks)) !== null && e > late && guard++ < 40) {
          var idx = -1; day.blocks.forEach(function (b, k) { if (b.kind === 'study' && !isRecallBlock(b, subs)) idx = k; });
          if (idx < 0) break;
          over.push({ b: day.blocks.splice(idx, 1)[0], from: day.date }); day.blocks = tidy(day.blocks); day.cut = true;
        }
      });
      var room = out.days.filter(function (day) { return !day.fixed && !day.cut && startOf(day.date) && !(S.days[day.date] && S.days[day.date].mark && S.days[day.date].mark.type === 'off'); })
        ;
      var studyMin = function (day) { return day.blocks.filter(isStudy).reduce(function (x, b) { return x + b.minutes; }, 0); };
      room.forEach(function (day) { day.cap = Math.max(studyMin(day) * 1.5, studyMin(day) + 60); }); // a day takes on at most half as much again
      over.reverse().forEach(function (o) {
        // days without office hours first, and among them the lightest day, so the extra work is spread
        room.sort(function (x, y) { return (busyOf(x.date) ? 1 : 0) - (busyOf(y.date) ? 1 : 0) || studyMin(x) - studyMin(y) || (x.date < y.date ? -1 : 1); });
        var ok = room.some(function (day) {
          if (studyMin(day) + o.b.minutes > day.cap) return false;
          var at = day.blocks.length, brk = day.blocks.filter(function (b) { return b.kind === 'break'; })[0], trial = [];
          day.blocks.forEach(function (b, k) { if (at === day.blocks.length && b.kind === 'study' && isRecallBlock(b, subs)) at = k; });
          day.blocks.slice(0, at).concat([o.b], day.blocks.slice(at)).forEach(function (b) { // keep a break between two study blocks when the day uses breaks
            if (brk && b.kind === 'study' && trial.length && trial[trial.length - 1].kind === 'study') trial.push({ id: newId(), kind: 'break', track: 'rest', title: brk.title, minutes: brk.minutes, task: brk.task || '', links: [] });
            trial.push(b);
          });
          var e2 = endOf(day.date, trial); if (e2 === null || e2 > late) return false;
          o.b._why = 'From ' + fmtDate(o.from); o.b.id = newId(); day.blocks = trial; moved++; return true;
        });
        if (!ok) left.push(o.b.title);
      });
      if (over.length) out.why.push(over.length + (over.length === 1 ? ' block does' : ' blocks do') + ' not fit before ' + fmtHM(S.schedule.late || '23:00') + (S.schedule.busy ? ' around your ' + S.schedule.busy.label.toLowerCase() + ' hours' : '') + '.'
        + (moved ? ' ' + moved + (moved === 1 ? ' is' : ' are') + ' moved to a day with room.' : '') + (left.length ? ' ' + left.length + (left.length === 1 ? ' is' : ' are') + ' left out this week: ' + left.slice(0, 4).join('; ') + (left.length > 4 ? ' and more' : '') + '.' : ''));
    }

    // 4. Shorter blocks when blocks are often stopped early.
    if (started >= 4 && brokenN >= 3 && brokenN / started >= 0.3) {
      spent.sort(function (a, b) { return a - b; });
      var med = spent[Math.floor(spent.length / 2)], limit = Math.max(50, Math.round(med / 5) * 5 + 20), cut = 0;
      out.days.forEach(function (day) {
        if (day.fixed) return; var next = [];
        day.blocks.forEach(function (b) {
          var m = b.minutes, a = Math.ceil((m - 5) / 10) * 5, rest = m - 5 - a;
          if (b.kind !== 'study' || isRecallBlock(b, subs) || m < limit || rest < 15) { next.push(b); return; }
          var p1 = clone(b), p2 = clone(b); p1.minutes = a; p2.minutes = rest; p2.id = newId();
          p1.title = short(b.title, 108) + ' (part 1)'; p2.title = short(b.title, 108) + ' (part 2)'; p1._why = p2._why = b._why || 'Split';
          next.push(p1, { id: newId(), kind: 'break', track: 'rest', title: 'Short break', minutes: 5, task: 'Stand up and look away from the screen.', links: [] }, p2); cut++;
        });
        day.blocks = next;
      });
      if (cut) out.why.push(brokenN + ' of the ' + started + ' blocks you started in the last 14 days were stopped early, usually after about ' + med + ' min. Blocks of ' + limit + ' min or more are split in two with a 5 min break.');
    }

    // 5. Spaced recall: what was studied one, three and seven days earlier is listed in the day's Recall block.
    var titlesOn = function (date) {
      var seen = {}, list = [], put = function (x) { x = String(x).replace(/ \(part [12]\)$/, ''); if (!seen[x]) { seen[x] = 1; list.push(x); } };
      if (date > t) { var pd = out.days.filter(function (x) { return x.date === date; })[0]; (pd ? pd.blocks : []).forEach(function (b) { if (b.kind === 'study' && !isRecallBlock(b, subs)) put(b.title); }); }
      else { var d0 = getDay(date); planOf(date).forEach(function (b) {
        var e = d0.entries[b.id]; if (b.kind !== 'study' || isRecallBlock(b, subs)) return;
        if (e ? (e.status === 'done' || (e.status === 'broken' && e.spentMin)) : date === t) put(b.title); }); }
      return list.slice(0, 3);
    };
    var added = 0, listed = 0;
    out.days.forEach(function (day) {
      if (day.fixed || !day.blocks.some(isStudy)) return;
      var parts = [['The day before', titlesOn(addDays(day.date, -1))], ['Three days before', titlesOn(addDays(day.date, -3))], ['A week before', titlesOn(addDays(day.date, -7))]].filter(function (x) { return x[1].length; });
      if (!parts.length) return;
      var task = ('From memory, write the key idea of each, then check your notes. ' + parts.map(function (x) { return x[0] + ': ' + x[1].join('; ') + '.'; }).join(' ')).slice(0, 600);
      var rb = day.blocks.filter(function (b) { return b.kind === 'study' && isRecallBlock(b, subs); })[0];
      if (rb) { rb.task = task; listed++; return; }
      var rev = subs.filter(function (x) { return /^(review|recall|revision)$/i.test(x.name.trim()); })[0], last = day.blocks.filter(isStudy).pop();
      day.blocks.push({ id: newId(), kind: 'study', track: rev ? rev.id : last.track, title: 'Recall', minutes: 15, task: task, links: [], _why: 'Added' }); added++;
    });
    if (listed) out.why.push('Recall blocks now list what is due for review: what you studied the day before, three days before and a week before.');
    if (added) out.why.push('A 15 min Recall block is added to ' + (added === 1 ? '1 day' : added + ' days') + ' with something due for review, which is one, three and seven days after you study it.');
    return out;
  }
  function autoAccept(p) {
    var n = 0;
    p.days.forEach(function (day) {
      if (day.fixed || ui.autoSkip[day.date]) return;
      var blocks = day.blocks.map(function (b) { return cleanBlock(b); }); n++;
      mutateDay(day.date, function (d) { d.plan = blocks; d.auto = true; });
    });
    S.schedule.auto = { on: true, until: p.to }; ui.autoSkip = {}; ui.autoReplan = false;
    ui.autoMsg = n ? 'Planned ' + n + (n === 1 ? ' day' : ' days') + ', up to ' + fmtDate(p.to) + '. You can still change any single day in the Calendar.' : 'No days were changed.';
    saveSettings(); render(true);
  }
  function autoOff() { // the exit: days it planned and that have not started go back to the weekly schedule
    var t = todayStr(), n = 0;
    Object.keys(S.days).forEach(function (k) { var d = S.days[k]; if (k >= t && d.auto && !hasEntries(d) && !d.active) { n++; mutateDay(k, function (x) { x.plan = null; }); } });
    S.schedule.auto = { on: false }; ui.autoSkip = {}; ui.autoReplan = false;
    ui.autoMsg = 'Auto-plan is off.' + (n ? ' ' + n + (n === 1 ? ' day is' : ' days are') + ' back on your weekly schedule.' : '');
    saveSettings(); render(true);
  }
  function autoNote() { // on To-do, when a plan is waiting for a decision
    if (!autoDue()) return null; var r = autoRange();
    return h('p', { class: 'note' }, 'Auto-plan has a plan ready for ' + (r.from === r.to ? fmtDate(r.from) : fmtDate(r.from) + ' to ' + fmtDate(r.to)) + '. ',
      h('button', { class: 'linkbtn', type: 'button', onclick: function () { go('schedule'); } }, 'Review it'));
  }
  function autoPanel() {
    var a = S.schedule.auto || {}, head = function (pill) { return h('div', { class: 'calhead' }, h('h2', null, 'Auto-plan'), pill); };
    var msg = ui.autoMsg ? h('p', { class: 'note', role: 'status' }, ui.autoMsg) : null;
    if (!a.on) return h('section', { class: 'panel' }, head(h('span', { class: 'pill' }, 'Off')), msg,
      h('p', { class: 'sub' }, 'Let the app plan each week from your own record. It follows fixed rules, uses no AI, and reads only your account. Your weekly schedule below stays the base, and no plan applies until you accept it.'),
      h('ul', { class: 'why' },
        h('li', null, 'A subject you fell behind in gets blocks from the subject you are furthest ahead in.'),
        h('li', null, 'Blocks you missed in the last week come back first.'),
        h('li', null, 'The Recall block lists what you studied one, three and seven days earlier.'),
        h('li', null, 'A subject named in the note of an interview, exam or deadline in the next two weeks gets more time.'),
        h('li', null, 'If you often stop blocks early, long blocks are split in two.')),
      h('div', { class: 'row' }, btn('Turn on auto-plan', '', function () { S.schedule.auto = { on: true }; ui.autoMsg = null; saveSettings(); render(true); })));
    var off = btn('Turn off auto-plan', 'quiet', autoOff);
    if (!autoDue() && !ui.autoReplan) return h('section', { class: 'panel' }, head(h('span', { class: 'pill done' }, 'On')), msg,
      h('p', { class: 'sub' }, 'Settled up to ' + fmtDate(a.until) + '. The next plan is offered on that day, for the week after.'),
      h('div', { class: 'row' }, btn('Plan again from tomorrow', 'quiet', function () { ui.autoReplan = true; ui.autoMsg = null; render(true); }), off),
      h('p', { class: 'hint' }, 'Turning it off puts the days it planned, and that you have not started, back on your weekly schedule.'));
    var p = autoPlan();
    return h('section', { class: 'panel' }, head(h('span', { class: 'pill open' }, 'Plan to review')),
      h('h3', { class: 'sub3' }, 'Plan for ' + (p.from === p.to ? fmtDate(p.from) : fmtDate(p.from) + ' to ' + fmtDate(p.to))),
      h('ul', { class: 'why' }, p.why.map(function (w) { return h('li', null, w); })),
      p.days.map(function (day) {
        var study = day.blocks.filter(isStudy), mins = study.reduce(function (x, b) { return x + b.minutes; }, 0), id = 'au-' + day.date;
        var label = [h('strong', null, fmtDate(day.date)), ' ', h('span', { class: 'fmeta' }, mins ? fmtDur(mins) : 'nothing planned')];
        return h('div', { class: 'aday' },
          day.fixed ? h('div', null, label) : h('label', { class: 'check', for: id }, h('input', { type: 'checkbox', id: id, checked: !ui.autoSkip[day.date], onchange: function (ev) { ui.autoSkip[day.date] = !ev.target.checked; } }), label),
          day.note ? h('p', { class: 'hint' }, day.note) : null,
          study.length ? h('ul', { class: 'plain' }, study.map(function (b) {
            return h('li', null, h('span', null, b.title, ' ', chip(b.track), b._was ? h('span', { class: 'hint' }, ' instead of ' + b._was) : null),
              h('span', { class: 'mins' }, b._why ? [h('span', { class: 'pill open' }, b._why), ' '] : null, fmtDur(b.minutes)));
          })) : null);
      }),
      h('div', { class: 'row' }, btn('Use this plan', '', function () { autoAccept(p); }),
        ui.autoReplan ? btn('Cancel', 'quiet', function () { ui.autoReplan = false; ui.autoSkip = {}; render(true); })
          : btn('Keep my weekly schedule', 'quiet', function () { S.schedule.auto = { on: true, until: p.to }; ui.autoSkip = {}; ui.autoMsg = 'Your weekly schedule is kept up to ' + fmtDate(p.to) + '.'; saveSettings(); render(true); }), off),
      h('p', { class: 'hint' }, 'Untick a day to leave it on your weekly schedule. After accepting, you can still change any single day in the Calendar.'));
  }

  // ----- Weekly schedule -----
  function scheduleView() {
    if (!ui.week) { ui.week = clone(S.schedule.week); ui.subs = clone(S.schedule.subjects); ui.starts = null; ui.weekDirty = false; }
    if (!ui.starts) ui.starts = clone(S.schedule.starts || {});
    var dirty = function () { ui.weekDirty = true; var sv = $('save-week'), ds = $('discard-week'); if (sv) sv.disabled = false; if (ds) ds.disabled = false; };
    var order = [1, 2, 3, 4, 5, 6, 0], dow = ui.dow, wd = workDate();
    var save = function () {
      var next = cleanSchedule({ subjects: ui.subs, week: ui.week, starts: ui.starts, since: sinceDate(), auto: S.schedule.auto, busy: S.schedule.busy, late: S.schedule.late }); S.schedule = next; S.fresh = false; ui.week = clone(next.week); ui.subs = clone(next.subjects); ui.starts = clone(next.starts || {}); ui.weekDirty = false; ui.importMsg = null;
      saveSettings(); render(true);
    };
    var file = h('input', { type: 'file', id: 'import-file', accept: '.json,application/json', hidden: true, onchange: function (ev) {
      var f = ev.target.files && ev.target.files[0]; if (!f) return;
      f.text().then(function (t) {
        var parsed = null; try { parsed = cleanSchedule(JSON.parse(t)); } catch (e) {}
        if (!parsed) ui.importMsg = 'That file is not a Study Lock schedule. Nothing was changed.';
        else { ui.week = parsed.week; ui.subs = parsed.subjects; ui.starts = parsed.starts || {}; ui.weekDirty = true; ui.importMsg = 'Imported. Check each day, then press Save schedule.'; }
        render(true);
      });
    } });
    var exportIt = function () {
      var blob = new Blob([JSON.stringify({ v: 2, subjects: ui.subs, week: ui.week, starts: ui.starts }, null, 2)], { type: 'application/json' }), a = h('a', { href: URL.createObjectURL(blob), download: 'study-lock-schedule.json' });
      document.body.appendChild(a); a.click(); a.remove();
    };
    var started = hasEntries(S.days[wd]) || (S.days[wd] && S.days[wd].active);
    return [h('div', { class: 'top' }, h('div', null, h('h1', null, 'Weekly schedule'), h('p', { class: 'dateline' }, 'These blocks repeat every week. To change one date only, use the Calendar.')),
        h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', id: 'save-week', disabled: !ui.weekDirty, onclick: save }, 'Save schedule'),
          h('button', { class: 'btn quiet', type: 'button', id: 'discard-week', disabled: !ui.weekDirty, onclick: function () { ui.week = null; ui.subs = null; ui.starts = null; ui.importMsg = null; render(true); } }, 'Discard changes'))),
      ui.importMsg ? h('p', { class: 'note' }, ui.importMsg) : null,
      started && dow === parseDate(wd).getDay() ? h('p', { class: 'note' }, 'Today has already started, so changes to ' + DOW[dow] + ' apply from next week. To change the rest of today, use Change today’s schedule.') : null,
      autoPanel(), officePanel(),
      h('section', { class: 'panel' },
        h('div', { class: 'daytabs', role: 'group', 'aria-label': 'Day of the week' }, order.map(function (d) {
          return h('button', { class: 'daytab', type: 'button', 'aria-pressed': d === dow ? 'true' : 'false', onclick: function () { ui.dow = d; render(true); } }, DOW[d]); })),
        h('div', { class: 'formrow' },
          h('div', { class: 'field' }, h('label', { for: 'start-' + dow }, DOW[dow] + ' starts at'), timePick('start-' + dow, ui.starts[dow] || '',
            function (v) { if (TIME_RE.test(v)) ui.starts[dow] = v; else delete ui.starts[dow]; ui.weekDirty = true; render(true); }, true)),
          h('p', { class: 'hint grow' }, dayHint(dow))),
        blockEditor(ui.week[dow], 'w' + dow, dirty, ui.subs),
        h('div', { class: 'row' }, dow >= 1 && dow <= 5 ? btn('Copy ' + DOW[dow] + ' to the other weekdays', 'quiet small', function () {
          for (var d = 1; d <= 5; d++) if (d !== dow) { ui.week[d] = ui.week[dow].map(function (b) { var c = clone(b); c.id = newId(); return c; }); if (ui.starts[dow]) ui.starts[d] = ui.starts[dow]; else delete ui.starts[d]; }
          ui.weekDirty = true; ui.importMsg = DOW[dow] + ' copied to the other weekdays. Press Save schedule to keep it.'; render(true);
        }) : null, btn('Import from file…', 'quiet small', function () { file.click(); }), btn('Download a copy', 'quiet small', exportIt), file)),
      h('section', { class: 'panel' }, h('h2', null, 'Subjects'), h('p', { class: 'hint' }, 'Each study block belongs to one subject. Tap the colour square to change its colour.'), subjectEditor(ui.subs, ui.week, dirty)),
      h('section', { class: 'panel' }, h('h2', null, 'Start again'), h('p', { class: 'hint' }, 'Answer a few questions and get a new weekly schedule. It replaces the one above; days you have already studied keep their record.'),
        h('div', { class: 'row' }, btn('Build a new plan from questions…', 'quiet small', function () {
          ui.setup = newSetup(); var names = S.schedule.subjects.filter(function (x) { return x.name.toLowerCase() !== 'review'; }).map(function (x) { return x.name; }).slice(0, 6);
          if (names.length) ui.setup.subjects = names; render(true); window.scrollTo(0, 0); })))];
  }
  function dayHint(dow) { // where a weekday runs to, given its start time and the office hours
    var st = ui.starts[dow], blocks = ui.week[dow], bz = busyOn(dow), late = S.schedule.late;
    if (!st) return 'Choose a start time and each block gets a clock time; a block not locked by its end is marked missed. None means no clock times.';
    if (!blocks.some(isStudy)) return 'No study blocks on this day.';
    var f = flow(st, blocks, bz), end = flowEnd(st, blocks, bz), jump = -1, at = function (m) { return fmtHM(pad(Math.floor(m / 60) % 24) + ':' + pad(m % 60)); };
    f.forEach(function (w, i) { if (w.office) jump = i; });
    var before = jump < 0 ? 0 : blocks.slice(0, jump).filter(isStudy).length, after = jump < 0 ? 0 : blocks.slice(jump).filter(isStudy).length;
    return 'Runs from ' + at(f[0].from) + ' to ' + at(end) + (end >= 1440 ? ' the next day' : '') + '.'
      + (jump >= 0 ? ' ' + bz.label + ' hours (' + fmtHM(bz.from) + ' to ' + fmtHM(bz.to) + ') are skipped: ' + (before ? before + (before === 1 ? ' block' : ' blocks') + ' before, ' : '') + after + (after === 1 ? ' block' : ' blocks') + ' after.' : '')
      + (end >= 1440 ? ' That runs past midnight. Start earlier or plan less on this day.' : (late && end > hmMin(late) ? ' That is later than your stop time of ' + fmtHM(late) + '.' : ''));
  }
  function officePanel() {
    var b = S.schedule.busy, f = ui.busy || (ui.busy = b ? { days: b.days.slice(), from: b.from, to: b.to, label: b.label, late: S.schedule.late || '23:00' }
      : { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', label: 'Office', late: S.schedule.late || '23:00' });
    var save = function () {
      ui.busyMsg = null;
      if (!f.days.length) { ui.busyErr = 'Pick at least one day.'; render(true); return; }
      if (!(f.from < f.to)) { ui.busyErr = 'The end time must be after the start time, on the same day.'; render(true); return; }
      S.schedule.busy = { days: f.days.slice().sort(), from: f.from, to: f.to, label: f.label.trim().slice(0, 30) || 'Office' }; S.schedule.late = f.late;
      ui.busy = null; ui.busyErr = null; ui.busyMsg = 'Saved. Blocks on those days are now placed around these hours.'; saveSettings(); render(true);
    };
    return h('section', { class: 'panel' }, h('div', { class: 'calhead' }, h('h2', null, 'Office or other fixed hours'), h('span', { class: 'pill' + (b ? ' done' : '') }, b ? 'Set' : 'Not set')),
      h('p', { class: 'sub' }, 'Hours on set days when you cannot study. Blocks on those days are placed around them: what fits before, the rest after. Auto-plan moves blocks that do not fit before your stop time to a day with room.'),
      h('div', { class: 'daytabs', role: 'group', 'aria-label': 'Days with these hours' }, [1, 2, 3, 4, 5, 6, 0].map(function (d) {
        return h('button', { class: 'daytab', type: 'button', 'aria-pressed': f.days.indexOf(d) >= 0 ? 'true' : 'false', onclick: function () { var i = f.days.indexOf(d); if (i >= 0) f.days.splice(i, 1); else f.days.push(d); render(true); } }, DOW[d]); })),
      h('div', { class: 'formrow' },
        h('div', { class: 'field' }, h('label', { for: 'bz-from' }, 'From'), timePick('bz-from', f.from, function (v) { f.from = v; })),
        h('div', { class: 'field' }, h('label', { for: 'bz-to' }, 'To'), timePick('bz-to', f.to, function (v) { f.to = v; })),
        h('div', { class: 'field' }, h('label', { for: 'bz-late' }, 'Stop studying by'), timePick('bz-late', f.late, function (v) { f.late = v; })),
        h('div', { class: 'field grow' }, h('label', { for: 'bz-label' }, 'Name'), h('input', { type: 'text', id: 'bz-label', maxlength: '30', value: f.label, oninput: function (ev) { f.label = ev.target.value; } }))),
      ui.busyErr ? h('p', { class: 'alert', role: 'alert' }, ui.busyErr) : null, ui.busyMsg ? h('p', { class: 'note', role: 'status' }, ui.busyMsg) : null,
      h('div', { class: 'row' }, btn('Save hours', '', save),
        b ? btn('Remove these hours', 'quiet', function () { delete S.schedule.busy; ui.busy = null; ui.busyErr = null; ui.busyMsg = 'Removed. Blocks follow the start time only.'; saveSettings(); render(true); }) : null));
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
  function newSetup() { return { subjects: ['', '', ''], days: { 0: false, 1: true, 2: true, 3: true, 4: true, 5: true, 6: true }, hours: 2, block: 60, brk: 10, start: '09:00', recall: true, error: null }; }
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
    var starts = {}; if (TIME_RE.test(String(f.start))) [0, 1, 2, 3, 4, 5, 6].forEach(function (d) { if (f.days[d]) starts[d] = f.start; });
    return { schedule: cleanSchedule({ subjects: subs, week: week, starts: starts }) };
  }
  function applySchedule(next, msg) {
    next.since = sinceDate(); if (S.schedule) ['auto', 'busy', 'late'].forEach(function (k) { if (S.schedule[k]) next[k] = S.schedule[k]; });
    S.schedule = next; S.fresh = false; ui.week = null; ui.subs = null; ui.starts = null; ui.weekDirty = false;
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
        S.fresh = false; go('schedule'); ui.week = parsed.week; ui.subs = parsed.subjects; ui.starts = parsed.starts || {}; ui.weekDirty = true; ui.importMsg = 'Imported. Check each day, then press Save schedule.'; render(true);
      });
    } });
    return [h('div', { class: 'top' }, h('div', null, h('h1', null, again ? 'Build a new plan' : 'Set up your study plan'),
        h('p', { class: 'dateline' }, again ? 'This replaces your weekly schedule. Days you have already studied keep their record.' : 'Answer four questions to get a weekly schedule. You can change every block afterwards.'))),
      h('section', { class: 'panel setup' },
        h('div', { class: 'field' }, h('h2', null, '1. What are you studying?'), h('p', { class: 'hint' }, 'One line per subject, up to six.'), subj),
        h('div', { class: 'field' }, h('h2', null, '2. Which days?'),
          h('div', { class: 'daytabs', role: 'group', 'aria-label': 'Study days' }, [1, 2, 3, 4, 5, 6, 0].map(function (d) {
            return h('button', { class: 'daytab', type: 'button', 'aria-pressed': f.days[d] ? 'true' : 'false', onclick: function () { f.days[d] = !f.days[d]; render(true); } }, DOW[d]); }))),
        h('div', { class: 'field' }, h('h2', null, '3. When, and how long each day?'),
          h('div', { class: 'formrow' },
            h('div', { class: 'field' }, h('label', { for: 'su-start' }, 'Start time'), timePick('su-start', f.start, function (v) { f.start = v; })),
            h('div', { class: 'field' }, h('label', { for: 'su-hours' }, 'Study time a day'), h('select', { id: 'su-hours', value: String(f.hours), onchange: function (ev) { f.hours = +ev.target.value; } },
              opt([1, 1.5, 2, 3, 4, 5, 6], f.hours, function (v) { return fmtDur(v * 60); }))),
            h('div', { class: 'field' }, h('label', { for: 'su-block' }, 'Length of one block'), h('select', { id: 'su-block', value: String(f.block), onchange: function (ev) { f.block = +ev.target.value; } },
              opt([25, 45, 60, 90], f.block, function (v) { return fmtDur(v); }))),
            h('div', { class: 'field' }, h('label', { for: 'su-brk' }, 'Break between blocks'), h('select', { id: 'su-brk', value: String(f.brk), onchange: function (ev) { f.brk = +ev.target.value; } },
              opt([0, 5, 10, 15], f.brk, function (v) { return v ? fmtDur(v) : 'No break'; })))),
          h('p', { class: 'hint' }, 'Blocks get clock times from the start time. A block not locked by its end time is marked missed.')),
        h('div', { class: 'field' }, h('h2', null, '4. End each day with recall?'),
          h('label', { class: 'check', for: 'su-recall' }, h('input', { type: 'checkbox', id: 'su-recall', checked: f.recall, onchange: function (ev) { f.recall = ev.target.checked; } }),
            ' Keep the last 15 minutes for writing what you remember from earlier days')),
        f.error ? h('p', { class: 'alert', role: 'alert' }, f.error) : null,
        h('div', { class: 'row' },
          btn('Create my plan', '', function () { var r = buildPlan(f); if (r.error) { f.error = r.error; render(true); return; } applySchedule(r.schedule, 'Your plan is ready. Adjust any day below, then start from To-do.'); }),
          btn('Import a plan file…', 'quiet', function () { file.click(); }),
          again ? btn('Cancel', 'quiet', function () { ui.setup = null; render(true); })
                : btn('Use an example plan', 'quiet', function () { applySchedule(defaultSchedule(), 'This is an example plan. Change it to fit you, then start from To-do.'); }), file))];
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
    var form = function (kind) { ui.lib.form = kind; ui.lib.err = null; ui.lib.msg = null; ui.lib.a = kind === 'rename' ? folderOf(cur).name : ''; ui.lib.b = ''; render(true); var el = $('lib-a') || $('lib-p'); if (el) el.focus(); };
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
      } else if (L.form === 'paste') { // one per line: "Name | address", "Name address" or just the address
        var added = 0, dup = 0;
        a.split('\n').forEach(function (raw) {
          var line = raw.trim(), i = line.lastIndexOf('|'), label = '', addr = line, m; if (!line) return;
          if (i >= 0) { label = line.slice(0, i).trim(); addr = line.slice(i + 1).trim(); }
          else if ((m = /^(.*\S)\s+(\S+\.\S+)$/.exec(line))) { label = m[1].replace(/[\s:,–-]+$/, ''); addr = m[2]; }
          if (!/^https?:\/\//i.test(addr)) addr = 'https://' + addr;
          if (!/^https?:\/\/[^\s.\/]+\.\S+$/.test(addr) || S.library.links.length >= 2000) return;
          if (linksIn(cur).some(function (x) { return x.url === addr; })) { dup++; return; }
          var hst = addr; try { hst = new URL(addr).hostname.replace(/^www\./, ''); } catch (e) {}
          S.library.links.push({ id: newId(), folder: cur, title: (label || hst).slice(0, 140), url: addr.slice(0, 2000) }); added++;
        });
        if (!added) { L.err = dup ? 'Those links are already saved here.' : 'No web address found. Put one per line, for example: Course notes | https://example.com'; render(true); return; }
        closeForm(); ui.lib.msg = 'Saved ' + added + (added === 1 ? ' link.' : ' links.') + (dup ? ' ' + dup + ' already here.' : ''); saveSettings(); render(true); return;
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
        btn('Add several links', 'quiet', function () { form('paste'); }),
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
          : L.form === 'paste' ? h('div', { class: 'field grow', style: 'flex-basis:100%' }, h('label', { for: 'lib-p' }, 'Links, one per line'),
              h('textarea', { id: 'lib-p', autocapitalize: 'none', spellcheck: 'false', placeholder: 'Name | https://example.com\nhttps://example.org/page', value: L.a, oninput: function (ev) { L.a = ev.target.value; } }))
          : h('div', { class: 'field grow' }, h('label', { for: 'lib-a' }, L.form === 'rename' ? 'New name' : 'Name of the new ' + kind), h('input', { type: 'text', id: 'lib-a', maxlength: '60', placeholder: depth === 0 ? 'For example: Smart Interviews notes' : 'For example: Lecture 1 - Arrays', value: L.a, oninput: function (ev) { L.a = ev.target.value; } })),
        h('div', { class: 'row' }, h('button', { class: 'btn', type: 'submit' }, L.form === 'link' ? 'Save link' : L.form === 'paste' ? 'Save links' : L.form === 'rename' ? 'Rename' : 'Create'), btn('Cancel', 'quiet', function () { closeForm(); render(true); }))) : null,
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
    if (!cur) add(right, h('p', { class: 'hint' }, 'Links saved here, outside any notebook, also show on the To-do page as Study sites.'));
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

  // ----- Notepad -----
  function noteLabel(x) { return x.title.trim() || short(x.text.trim().split('\n')[0] || 'Untitled note', 60); }
  function notesView() {
    var all = S.library.notes, notes = all.slice().sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
    var cur = notes.filter(function (x) { return x.id === ui.note; })[0] || notes[0] || null; ui.note = cur ? cur.id : null;
    var create = function () {
      if (all.length >= MAX_NOTES) return;
      var x = { id: newId(), title: '', text: '', at: now() }; all.push(x); ui.note = x.id; ui.confirmDel = null; touchNotes(); render(true);
      var el = $('np-title'); if (el) el.focus();
    };
    var top = h('div', { class: 'top' }, h('div', null, h('h1', null, 'Notepad'), h('p', { class: 'dateline' }, 'Private to your account. Saved as you type.')));
    if (!cur) return [top, h('section', { class: 'panel' }, h('h2', null, 'Nothing written yet'),
      h('p', { class: 'sub' }, 'Keep anything here: formulas, mistakes to revisit, questions to ask, a plan for the week.'), h('div', { class: 'row' }, btn('New note', '', create)))];
    var count = h('span', { class: 'count' }, cur.text.length + ' of ' + MAX_NOTE_LEN + ' characters');
    var edited = function () {
      cur.at = now(); touchNotes(); count.textContent = cur.text.length + ' of ' + MAX_NOTE_LEN + ' characters';
      var it = $('np-item-' + cur.id); if (it) it.textContent = noteLabel(cur);
    };
    var left = h('section', { class: 'panel' }, h('div', { class: 'calhead' }, h('h2', null, 'Notes'), btn('New note', 'small', create, all.length >= MAX_NOTES)),
      h('ul', { class: 'tree' }, notes.map(function (x) {
        return h('li', null, h('button', { class: 'treebtn notebtn', type: 'button', 'aria-current': x.id === cur.id ? 'true' : null, onclick: function () { ui.note = x.id; ui.confirmDel = null; render(true); } },
          h('span', { class: 'ntitle', id: 'np-item-' + x.id }, noteLabel(x)), h('span', { class: 'fmeta' }, x.at ? fmtDate(dateStr(new Date(x.at))) : '')));
      })));
    var download = function () {
      var blob = new Blob([(cur.title ? cur.title + '\n\n' : '') + cur.text], { type: 'text/plain' }), a = h('a', { href: URL.createObjectURL(blob), download: safeName(noteLabel(cur)) + '.txt' });
      document.body.appendChild(a); a.click(); a.remove();
    };
    var right = h('section', { class: 'panel' },
      h('input', { type: 'text', id: 'np-title', class: 'ntitlein', maxlength: '120', placeholder: 'Title', 'aria-label': 'Note title', value: cur.title, oninput: function (ev) { cur.title = ev.target.value; edited(); } }),
      h('textarea', { id: 'np-text', class: 'pad', maxlength: String(MAX_NOTE_LEN), placeholder: 'Write here. It saves by itself.', 'aria-label': 'Note text', value: cur.text, oninput: function (ev) { cur.text = ev.target.value; edited(); } }),
      h('div', { class: 'row' }, count, h('span', { style: 'flex:1' }), btn('Download', 'quiet small', download),
        ui.confirmDel === 'note:' + cur.id
          ? [btn('Delete this note', 'danger small', function () { S.library.notes = all.filter(function (x) { return x.id !== cur.id; }); ui.note = null; ui.confirmDel = null; touchNotes(); flushNotes(); render(true); }), btn('Keep', 'quiet small', function () { ui.confirmDel = null; render(true); })]
          : btn('Delete', 'quiet small', function () { ui.confirmDel = 'note:' + cur.id; render(true); })));
    return [top, h('div', { class: 'cols lib np' }, left, right)];
  }

  // ---------- Timer tick ----------
  function tick() {
    if (S.screen !== 'app') return;
    var wd = workDate(), day = getDay(wd), phase = phaseOf(day);
    if (lastPhase === 'running' && phase === 'ended' && wd === lastWd) ringIfSilent();
    if (phase !== lastPhase || wd !== lastWd || todayStr() !== lastToday || timeSig(wd) !== lastTimes) { render(true); return; }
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
    checkBuild(); setInterval(checkBuild, 10 * 60000); // notice a newer app.js on the server
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || IS_LOCAL)) navigator.serviceWorker.register('sw.js').catch(function () {});
    window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; render(true); });
    window.addEventListener('appinstalled', function () { installEvt = null; STANDALONE = true; render(true); });
    window.addEventListener('online', function () { if (S.screen === 'broken') location.reload(); else if (S.screen === 'app' && S.mode === 'cloud') { resend(); if (noteDraft()) { notesDirty = true; flushNotes(); } } });
    window.addEventListener('pagehide', function () { if (S.screen === 'app') flushNotes(); });
    window.addEventListener('hashchange', function () { var v = location.hash.replace('#', ''); if (S.screen === 'app' && VIEWS[v] && v !== ui.view) go(v); });
    document.addEventListener('visibilitychange', function () {
      if (S.screen !== 'app') return;
      if (document.hidden) { flushNotes(); return; }
      checkBuild();
      var editing = ui.dayEdit || ui.extra || ui.weekDirty || notesDirty || /^(TEXTAREA|INPUT|SELECT)$/.test((document.activeElement || {}).tagName || '');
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
