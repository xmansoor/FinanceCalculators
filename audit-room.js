/* FinQuant Audit Room - browser side. Everything shown from the server goes in as text, never as HTML. */
(function () {
  'use strict';
  var CHUNK = 2.5 * 1024 * 1024; // must match api/portal.js
  var KEY = 'fq-audit-room';
  var AREAS = ['General', 'Cash', 'Revenue', 'Receivables', 'Payables', 'Payroll', 'Fixed assets', 'Inventory', 'Tax'];
  var LABEL = { open: 'Outstanding', submitted: 'Submitted', returned: 'Returned', accepted: 'Accepted', awaiting: 'Awaiting signature', signed: 'Signed', declined: 'Declined', void: 'Withdrawn' };

  var $ = function (i) { return document.getElementById(i); };
  var token = null, home = null, data = { requests: [], documents: [] }, eid = null, tab = 'requests', filter = 'all', emailOn = false, busy = false;
  try { token = sessionStorage.getItem(KEY); } catch (e) {}

  function h(tag, attrs) {
    var el = document.createElement(tag), i, k, kid;
    for (k in attrs || {}) {
      var v = attrs[k];
      if (k === 'onclick' || k === 'onchange' || k === 'onsubmit') el[k] = v;
      else if (v !== false && v !== null && v !== undefined) el.setAttribute(k, v === true ? '' : v);
    }
    for (i = 2; i < arguments.length; i++) {
      kid = arguments[i];
      if (Array.isArray(kid)) kid.forEach(function (x) { if (x) el.append(x); });
      else if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
    }
    return el;
  }
  var btn = function (label, fn, cls) { return h('button', { type: 'button', class: cls || false, onclick: fn }, label); };
  var field = function (label, attrs) { return h('label', {}, label, h(attrs.rows ? 'textarea' : 'input', attrs)); };
  var nice = function (s) { return new Date(s + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); };
  var when = function (s) { return new Date(s).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
  var today = function () { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  var late = function (r) { return r.due < today() && (r.status === 'open' || r.status === 'returned'); };
  var isAud = function () { return home.user.role === 'auditor'; };

  function say(text) { var el = $('sheet').open ? $('sheetMsg') : $('msg'); el.textContent = text || ''; if (text) el.scrollIntoView({ block: 'nearest' }); }

  function setToken(t) {
    token = t;
    try { if (t) sessionStorage.setItem(KEY, t); else sessionStorage.removeItem(KEY); } catch (e) {}
  }

  async function api(action, body) {
    var r, j;
    try {
      r = await fetch('/api/portal', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: JSON.stringify(Object.assign({ action: action }, body)) });
      j = await r.json();
    } catch (e) { throw new Error('Could not reach the server. Check your connection and try again.'); }
    if (!r.ok) {
      if (r.status === 401 && token && action !== 'login') { setToken(null); home = null; if ($('sheet').open) $('sheet').close(); signInView(); }
      throw new Error(j.error || 'Something went wrong.');
    }
    return j;
  }

  // One action at a time, with errors shown where the user is looking.
  async function run(fn) {
    if (busy) return;
    busy = true; say(''); document.body.style.cursor = 'progress';
    try { await fn(); } catch (e) { say(e.message); }
    busy = false; document.body.style.cursor = '';
  }

  function show() { $('view').replaceChildren.apply($('view'), arguments); }
  function sheet(title) {
    $('sheetTitle').textContent = title; $('sheetMsg').textContent = '';
    var b = $('sheetBody'); b.replaceChildren.apply(b, [].slice.call(arguments, 1).filter(Boolean));
    if (!$('sheet').open) $('sheet').showModal();
  }
  function form(onsubmit) {
    var kids = [].slice.call(arguments, 1);
    return h.apply(null, ['form', { onsubmit: function (ev) { ev.preventDefault(); var f = ev.target; run(function () { return onsubmit(f); }); } }].concat(kids));
  }

  /* ---------- signing in ---------- */
  function signInView(mode) {
    mode = mode || 'in';
    var tabs = h('div', { class: 'row' }, [['in', 'Sign in'], ['reg', 'Register a firm']].map(function (m) { return h('button', { type: 'button', 'aria-pressed': String(mode === m[0]), onclick: function () { say(''); signInView(m[0]); } }, m[1]); }));
    var email = field('Email', { name: 'email', type: 'email', required: true, autocomplete: 'username' });
    var pass = field(mode === 'reg' ? 'Password (at least 10 characters)' : 'Password', { name: 'password', type: 'password', required: true, autocomplete: mode === 'reg' ? 'new-password' : 'current-password', minlength: mode === 'reg' ? 10 : false });
    var f = mode === 'reg'
      ? form(async function (x) { var j = await api('register', { code: x.code.value, firm: x.firm.value, name: x.fullname.value, email: x.email.value, password: x.password.value }); setToken(j.token); await load(); },
        field('Registration code', { name: 'code', required: true, type: 'password' }), field('Audit firm name', { name: 'firm', required: true }), field('Your name', { name: 'fullname', required: true, autocomplete: 'name' }), email, pass, h('button', { class: 'go' }, 'Create firm account'))
      : form(async function (x) { var j = await api('login', { email: x.email.value, password: x.password.value }); setToken(j.token); await load(); },
        email, pass, h('div', { class: 'row' }, h('button', { class: 'go' }, 'Sign in'), btn('Forgot password', function () {
          if (!emailOn) return say('Ask your auditor to send you a new link.');
          var a = f.email.value;
          if (!a) return say('Enter your email first, then tap Forgot password.');
          run(async function () { await api('forgot', { email: a }); say('If that email has an account, a link is on its way.'); });
        }, 'link')));
    show(tabs, h('div', { class: 'card' }, f, h('p', { class: 'mut' }, 'Clients: use the link your auditor gave you the first time. After that, sign in here.')));
  }

  async function inviteView(invite) {
    var i = await api('invite', { invite: invite });
    show(h('div', { class: 'card' }, h('h2', {}, 'Welcome, ' + i.name), h('p', { class: 'mut' }, i.firm + ' invited you as ' + (i.role === 'client' ? 'a client' : 'an auditor') + '. Your sign-in email is ' + i.email + '.'),
      form(async function (x) {
        if (x.password.value !== x.again.value) throw new Error('The two passwords do not match.');
        var j = await api('accept', { invite: invite, password: x.password.value });
        setToken(j.token); await load();
      }, field('Choose a password (at least 10 characters)', { name: 'password', type: 'password', required: true, minlength: 10, autocomplete: 'new-password' }),
      field('Type it again', { name: 'again', type: 'password', required: true, autocomplete: 'new-password' }), h('button', { class: 'go' }, 'Set password and open'))));
  }

  /* ---------- main screen ---------- */
  async function load(keep) {
    home = await api('home');
    if (keep) eid = keep;
    if (!home.engagements.some(function (e) { return e.id === eid; })) eid = home.engagements.length ? home.engagements[0].id : null;
    data = eid ? await api('engagement', { engagementId: eid }) : { requests: [], documents: [] };
    render();
  }
  var current = function () { return home.engagements.find(function (e) { return e.id === eid; }); };
  var clientName = function (cid) { var c = home.clients.find(function (x) { return x.id === cid; }); return c ? c.name : ''; };

  function render() {
    var aud = isAud(), e = current();
    var sel = h('select', { 'aria-label': 'Engagement', onchange: function (ev) { var v = ev.target.value; filter = 'all'; run(function () { return load(v); }); } },
      home.engagements.map(function (x) { return h('option', { value: x.id, selected: x.id === eid }, clientName(x.client_id) + ' · year end ' + nice(x.year_end)); }));
    if (!home.engagements.length) sel.append(h('option', {}, 'No clients yet'));
    var top = h('div', { class: 'row' }, h('span', { class: 'mut' }, home.user.name + ' · ' + (aud ? 'Auditor, ' : 'Client of ') + home.firm),
      btn('Sign out', function () { setToken(null); home = null; eid = null; say(''); signInView(); }, 'link'));
    var tools = aud && h('div', { class: 'row' }, btn('New client', newClient), btn('People', peopleSheet),
      e && btn('Roll forward', function () { run(async function () { var j = await api('rollForward', { engagementId: eid }); tab = 'requests'; filter = 'all'; await load(j.engagementId); say('Rolled forward to the next year end.'); }); }),
      e && data.requests.length ? btn('Export CSV', exportCsv) : null);
    var waiting = data.documents.filter(function (d) { return d.status === 'awaiting' && d.signers.some(function (s) { return s.user_id === home.user.id && !s.signed_at; }); }).length;
    var tabs = h('div', { class: 'row' }, [['requests', 'Requests'], ['sign', 'Signatures' + (waiting ? ' (' + waiting + ' for you)' : '')]].map(function (t) {
      return h('button', { type: 'button', 'aria-pressed': String(tab === t[0]), onclick: function () { tab = t[0]; render(); } }, t[1]);
    }), btn('Refresh', function () { run(function () { return load(); }); }));
    show(top, h('div', { class: 'row' }, sel), tools || '', e ? tabs : '', e ? (tab === 'requests' ? requestList() : signList()) : h('div', { class: 'card' }, aud ? 'Add your first client to begin.' : 'Your auditor has not opened an engagement yet.'));
  }

  function requestList() {
    var aud = isAud(), all = data.requests;
    var mine = function (r) { return aud ? r.status === 'submitted' : (r.status === 'open' || r.status === 'returned'); };
    var n = function (s) { return all.filter(function (r) { return r.status === s; }).length; };
    var tests = { all: function () { return true; }, mine: mine, late: late, done: function (r) { return r.status === 'accepted'; } };
    var rows = all.filter(tests[filter]);
    var bar = h('div', { class: 'progress' }, ['accepted', 'submitted', 'returned'].map(function (s) { var i = h('i', { class: s }); i.style.width = (all.length ? 100 * n(s) / all.length : 0) + '%'; return i; }));
    var chips = h('div', { class: 'row' }, [['all', 'All'], ['mine', aud ? 'To review' : 'Needs you'], ['late', 'Overdue'], ['done', 'Accepted']].map(function (c) {
      return h('button', { type: 'button', 'aria-pressed': String(filter === c[0]), onclick: function () { filter = c[0]; render(); } }, c[1] + ' ' + all.filter(tests[c[0]]).length);
    }));
    var list = h('div', {});
    AREAS.forEach(function (area) {
      var group = rows.filter(function (r) { return r.area === area; });
      if (!group.length) return;
      list.append(h('h3', {}, area));
      group.forEach(function (r) {
        list.append(h('button', { type: 'button', class: 'item', onclick: function () { run(function () { return requestSheet(r.id); }); } }, h('span', { class: 'ref' }, r.ref), h('span', {}, r.title),
          h('span', { class: 'meta' }, h('span', { class: 'pill ' + r.status }, LABEL[r.status]), h('span', { class: late(r) ? 'late' : false }, (late(r) ? 'Overdue, was due ' : 'Due ') + nice(r.due)), r.files ? h('span', {}, r.files + (r.files > 1 ? ' files' : ' file')) : null)));
      });
    });
    return h('div', {}, h('p', { class: 'mut' }, all.length ? n('accepted') + ' of ' + all.length + ' accepted · ' + n('submitted') + ' awaiting review · ' + all.filter(late).length + ' overdue' : 'No requests yet.'), bar, chips,
      aud ? h('div', { class: 'row' }, btn('New request', newRequest, 'go'), !all.length && btn('Add standard year-end list', function () { run(async function () { await api('addStandard', { engagementId: eid }); await load(); }); })) : '',
      list);
  }

  function newClient() {
    sheet('New client', form(async function (x) { var j = await api('addClient', { name: x.client.value, yearEnd: x.ye.value }); $('sheet').close(); await load(j.engagementId); },
      field('Client name', { name: 'client', required: true, maxlength: 100 }), field('Year end', { name: 'ye', type: 'date', required: true }), h('button', { class: 'go' }, 'Create')));
  }

  function newRequest() {
    var due = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
    sheet('New request', form(async function (x) { await api('addRequest', { engagementId: eid, title: x.what.value, area: x.area.value, due: x.due.value, detail: x.detail.value }); $('sheet').close(); await load(); },
      field('What do you need?', { name: 'what', required: true, maxlength: 140 }), h('label', {}, 'Audit area', h('select', { name: 'area' }, AREAS.map(function (a) { return h('option', {}, a); }))),
      field('Due date', { name: 'due', type: 'date', required: true, value: due }), field('Details for the client', { name: 'detail', rows: 3, maxlength: 2000 }), h('button', { class: 'go' }, 'Add request')));
  }

  /* ---------- people and invite links ---------- */
  function linkSheet(result, name) {
    if (result.emailed) return sheet('Invite sent', h('p', {}, 'We emailed ' + name + ' a link to set their password.'), btn('Done', peopleSheet));
    var box = h('textarea', { rows: 4, readonly: true, 'aria-label': 'Invite link' });
    box.value = result.link;
    sheet('Send this link to ' + name, h('p', { class: 'mut' }, 'It works once, for 7 days. Send it only to them: anyone who has it can set the password.'), box,
      h('div', { class: 'row' }, btn('Copy link', function () { box.select(); (navigator.clipboard ? navigator.clipboard.writeText(result.link) : Promise.reject()).then(function () { say('Copied.'); }, function () { say('Press and hold the link to copy it.'); }); }, 'go'), btn('Done', peopleSheet)));
  }

  function peopleSheet() {
    run(async function () {
      home = await api('home');
      var e = current();
      var list = home.people.filter(function (p) { return p.role === 'auditor' || (e && p.client_id === e.client_id); });
      var rows = list.map(function (p) {
        var armed = false;
        var del = p.id !== home.user.id && btn('Remove', function () {
          if (!armed) { armed = true; del.textContent = 'Tap again to remove'; return; }
          run(async function () { await api('removePerson', { userId: p.id }); busy = false; peopleSheet(); });
        }, 'risk');
        return h('div', { class: 'person' }, h('div', {}, h('b', {}, p.name), ' · ' + (p.role === 'auditor' ? 'Auditor' : 'Client') + (p.joined ? '' : ' · not joined yet')), h('div', { class: 'mut' }, p.email),
          p.id !== home.user.id && h('div', { class: 'row' }, btn('New link', function () { run(async function () { linkSheet(await api('newLink', { userId: p.id }), p.name); }); }), del));
      });
      sheet('People', rows.length ? h('div', {}, rows) : null, h('h3', {}, 'Invite someone'),
        form(async function (x) {
          var name = x.fullname.value;
          var j = await api('addPerson', { name: name, email: x.email.value, clientId: x.side.value || null });
          linkSheet(j, name);
        }, h('label', {}, 'Which side?', h('select', { name: 'side' }, e && h('option', { value: e.client_id }, 'Client: ' + clientName(e.client_id)), h('option', { value: '' }, 'Audit team colleague'))),
        field('Name', { name: 'fullname', required: true, maxlength: 100 }), field('Email', { name: 'email', type: 'email', required: true }), h('button', { class: 'go' }, 'Invite')));
    });
  }

  /* ---------- files ---------- */
  function toBase64(blob) {
    return new Promise(function (res, rej) { var f = new FileReader(); f.onload = function () { res(String(f.result).split(',')[1]); }; f.onerror = rej; f.readAsDataURL(blob); });
  }
  async function upload(file, requestId) {
    if (!file.size) throw new Error('That file is empty.');
    if (file.size > 20 * 1024 * 1024) throw new Error('Files must be 20 MB or smaller.');
    var s = await api('startUpload', { engagementId: eid, requestId: requestId, name: file.name, size: file.size });
    for (var n = 0; n < s.parts; n++) {
      say('Uploading ' + (n + 1) + ' of ' + s.parts + '…');
      await api('uploadPart', { fileId: s.fileId, n: n, data: await toBase64(file.slice(n * CHUNK, (n + 1) * CHUNK)) });
    }
    await api('finishUpload', { fileId: s.fileId });
    say('');
    return s.fileId;
  }
  async function fetchFile(fileId) {
    var parts = [], total = 1, name = 'file';
    for (var n = 0; n < total; n++) {
      var j = await api('download', { fileId: fileId, n: n });
      total = j.parts; name = j.name;
      var bin = atob(j.data), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      parts.push(bytes);
    }
    var out = new Uint8Array(parts.reduce(function (a, p) { return a + p.length; }, 0)), at = 0;
    parts.forEach(function (p) { out.set(p, at); at += p.length; });
    return { name: name, bytes: out };
  }
  function save(bytes, name, type) {
    var url = URL.createObjectURL(new Blob([bytes], { type: type || 'application/octet-stream' }));
    var a = h('a', { href: url, download: name });
    ($('sheet').open ? $('sheet') : document.body).append(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }
  var fileLink = function (fileId, label) { return btn(label, function () { run(async function () { var f = await fetchFile(fileId); save(f.bytes, f.name); }); }, 'link'); };

  /* ---------- one request ---------- */
  async function requestSheet(rid) {
    var j = await api('request', { requestId: rid }), r = j.request, aud = isAud();
    var box = h('textarea', { rows: 3, maxlength: 2000, 'aria-label': 'Message', placeholder: aud ? 'Message or return reason' : 'Write a reply' });
    var file = h('input', { type: 'file', 'aria-label': 'Attach a file' });
    // Upload and message whatever is in the boxes, clearing each once it is saved.
    var send = async function () {
      var sent = false;
      if (file.files[0]) { await upload(file.files[0], r.id); file.value = ''; sent = true; }
      if (box.value.trim()) { await api('message', { requestId: r.id, text: box.value }); box.value = ''; sent = true; }
      return sent;
    };
    var again = async function () { await load(); await requestSheet(r.id); };
    var acts = h('div', { class: 'row' }, btn('Send', function () { run(async function () { if (!(await send())) throw new Error('Write a message or choose a file first.'); await again(); }); }));
    if (!aud && (r.status === 'open' || r.status === 'returned')) acts.append(btn('Submit for review', function () { run(async function () { await send(); await api('submit', { requestId: r.id }); await again(); }); }, 'go'));
    if (aud && r.status === 'submitted') {
      var decide = function (decision) { return function () { run(async function () { if (file.files[0]) { await upload(file.files[0], r.id); file.value = ''; } await api('review', { requestId: r.id, decision: decision, note: box.value }); await again(); }); }; };
      acts.append(btn('Accept', decide('accepted'), 'go'), btn('Return to client', decide('returned'), 'risk'));
    }
    if (aud && r.status === 'accepted') acts.append(btn('Reopen', function () { run(async function () { await api('review', { requestId: r.id, decision: 'open' }); await again(); }); }));
    if (aud && !j.events.length) acts.append(btn('Delete', function () { run(async function () { await api('deleteRequest', { requestId: r.id }); $('sheet').close(); await load(); }); }, 'risk'));
    sheet(r.ref + ' · ' + r.title,
      h('div', { class: 'row' }, h('span', { class: 'pill ' + r.status }, LABEL[r.status]), h('span', { class: late(r) ? 'late' : 'mut' }, 'Due ' + nice(r.due))),
      r.detail ? h('p', {}, r.detail) : null,
      h('div', {}, j.events.map(function (ev) {
        var who = ev.who + ', ' + (ev.role === 'auditor' ? 'Auditor' : 'Client') + ' · ' + when(ev.created_at);
        if (ev.kind === 'status') return h('div', { class: 'ev status' }, ev.body + ' · ' + who);
        return h('div', { class: 'ev' }, h('div', { class: 'mut' }, who), ev.kind === 'file' ? fileLink(ev.file_id, ev.file_name) : ev.body);
      })),
      !aud && r.status === 'accepted' ? null : box, !aud && r.status === 'accepted' ? null : file, !aud && r.status === 'accepted' ? null : acts);
  }

  /* ---------- signatures ---------- */
  function signList() {
    var list = h('div', {}, isAud() ? h('div', { class: 'row' }, btn('Send a document to sign', sendSheet, 'go')) : '');
    if (!data.documents.length) list.append(h('p', { class: 'mut' }, 'No documents sent for signature yet.'));
    data.documents.forEach(function (d) {
      var me = d.signers.find(function (s) { return s.user_id === home.user.id; });
      var myTurn = d.status === 'awaiting' && me && !me.signed_at;
      list.append(h('button', { type: 'button', class: 'item sig', onclick: function () { run(function () { return documentSheet(d); }); } }, h('span', {}, d.title),
        h('span', { class: 'meta' }, h('span', { class: 'pill ' + d.status }, myTurn ? 'Your signature needed' : LABEL[d.status]), h('span', {}, d.signers.filter(function (s) { return s.signed_at; }).length + ' of ' + d.signers.length + ' signed'))));
    });
    return list;
  }

  function sendSheet() {
    run(async function () { home = await api('home'); sendForm(); }); // pick up people invited a moment ago
  }

  function sendForm() {
    var e = current();
    var people = home.people.filter(function (p) { return p.role === 'auditor' || p.client_id === e.client_id; });
    var checks = people.map(function (p) { return h('label', { class: 'ck' }, h('input', { type: 'checkbox', name: 'signer', value: p.id }), p.name + ' (' + (p.role === 'auditor' ? 'Auditor' : 'Client') + ')'); });
    sheet('Send a document to sign',
      people.some(function (p) { return p.role === 'client'; }) ? null : h('p', { class: 'mut' }, 'No client logins yet. Invite one under People first.'),
      form(async function (x) {
        var ids = [].slice.call(x.querySelectorAll('input[name=signer]:checked')).map(function (c) { return c.value; });
        if (!ids.length) throw new Error('Tick at least one signer.');
        var f = x.pdf.files[0];
        if (!/\.pdf$/i.test(f.name)) throw new Error('Choose a PDF. Save Word documents as PDF first.');
        var fileId = await upload(f);
        await api('send', { engagementId: eid, title: x.doctitle.value, fileId: fileId, signerIds: ids });
        $('sheet').close(); await load();
      }, field('Title', { name: 'doctitle', required: true, maxlength: 140, placeholder: 'e.g. Letter of representation' }), field('PDF document', { name: 'pdf', type: 'file', required: true, accept: 'application/pdf,.pdf' }),
      h('h3', {}, 'Who signs?'), h('p', { class: 'mut' }, 'The client only sees documents that one of their contacts is asked to sign.'), checks, h('button', { class: 'go' }, 'Send for signature')));
  }

  async function hex(bytes) {
    var d = await crypto.subtle.digest('SHA-256', bytes);
    return [].map.call(new Uint8Array(d), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  async function renderPdf(bytes, holder) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
    // isEvalSupported false: stops a crafted PDF running script (CVE-2024-4367).
    var pdf = await window.pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
    for (var n = 1; n <= pdf.numPages; n++) {
      var page = await pdf.getPage(n), vp = page.getViewport({ scale: 1.4 }), c = h('canvas', { 'aria-label': 'Page ' + n });
      c.width = vp.width; c.height = vp.height;
      holder.append(c);
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    }
  }

  function signaturePad() {
    var c = h('canvas', { class: 'pad', width: 600, height: 150, 'aria-label': 'Draw your signature' }), g = c.getContext('2d'), down = false, used = false;
    g.lineWidth = 2.5; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#0b1230';
    var at = function (e) { var r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
    c.addEventListener('pointerdown', function (e) { down = true; c.setPointerCapture(e.pointerId); g.beginPath(); g.moveTo.apply(g, at(e)); });
    c.addEventListener('pointermove', function (e) { if (!down) return; g.lineTo.apply(g, at(e)); g.stroke(); used = true; });
    c.addEventListener('pointerup', function () { down = false; });
    c.addEventListener('pointercancel', function () { down = false; });
    return {
      el: c,
      clear: function () { g.clearRect(0, 0, c.width, c.height); used = false; },
      // With nothing drawn, the typed name becomes the signature.
      image: function (name) {
        if (used) return c.toDataURL('image/png');
        var t = h('canvas', { width: 600, height: 150 }), x = t.getContext('2d');
        x.font = 'italic 52px "Segoe Script","Snell Roundhand",cursive'; x.fillStyle = '#0b1230'; x.textBaseline = 'middle'; x.fillText(name, 20, 75, 560);
        return t.toDataURL('image/png');
      }
    };
  }

  async function documentSheet(d) {
    var me = d.signers.find(function (s) { return s.user_id === home.user.id; });
    var myTurn = d.status === 'awaiting' && me && !me.signed_at;
    var who = h('div', {}, d.signers.map(function (s) { return h('div', { class: 'person' }, s.name + ' · ' + (s.signed_at ? 'signed ' + when(s.signed_at) : s.declined_at ? 'declined: ' + s.reason : 'not signed yet')); }));
    var acts = h('div', { class: 'row' }, fileLink(d.file_id, 'Download original'));
    if (d.signers.some(function (s) { return s.signed_at; })) acts.append(btn('Download signed copy', function () { run(function () { return signedCopy(d.id); }); }, d.status === 'signed' ? 'go' : false));
    if (isAud() && d.status === 'awaiting') acts.append(btn('Withdraw', function () { run(async function () { await api('void', { documentId: d.id }); $('sheet').close(); await load(); }); }, 'risk'));
    if (!myTurn) return sheet(d.title, h('div', { class: 'row' }, h('span', { class: 'pill ' + d.status }, LABEL[d.status])), who, acts);

    var pages = h('div', { class: 'pages' }), pad = signaturePad(), name = h('input', { value: home.user.name, maxlength: 100, autocomplete: 'name' }), agree = h('input', { type: 'checkbox' }), seen = null;
    var go = btn('Sign document', function () {
      run(async function () {
        if (!agree.checked) throw new Error('Tick the box to confirm you are signing.');
        if (name.value.trim().length < 2) throw new Error('Enter your full name.');
        await api('sign', { documentId: d.id, name: name.value, signature: pad.image(name.value.trim()), sha256: seen, agree: true });
        $('sheet').close(); await load(); say('Signed. You can download a copy from Signatures.');
      });
    }, 'go');
    go.disabled = true;
    var reason = h('input', { maxlength: 500, 'aria-label': 'Reason for declining', placeholder: 'Reason, if you are declining' });
    sheet(d.title, pages, h('label', {}, 'Your full name', name), h('div', { class: 'mut' }, 'Draw your signature below, or leave it blank to sign with your typed name.'), pad.el, btn('Clear drawing', pad.clear, 'link'),
      h('label', { class: 'ck' }, agree, 'I have read this document and agree that this is my electronic signature.'), h('div', { class: 'row' }, go), reason,
      h('div', { class: 'row' }, btn('Decline to sign', function () { run(async function () { await api('decline', { documentId: d.id, reason: reason.value }); $('sheet').close(); await load(); }); }, 'risk')), who, acts);
    say('Loading the document…');
    var f = await fetchFile(d.file_id);
    seen = await hex(f.bytes);
    if (seen !== d.sha256) throw new Error('This file does not match the one that was sent. Do not sign; contact your auditor.');
    await renderPdf(f.bytes, pages);
    go.disabled = false;
    say('');
  }

  // The original document with a signature certificate added at the end.
  async function signedCopy(documentId) {
    var j = await api('certificate', { documentId: documentId }), d = j.document, f = await fetchFile(d.file_id), L = window.PDFLib, doc, appended = true;
    try { doc = await L.PDFDocument.load(f.bytes); } catch (e) { doc = await L.PDFDocument.create(); appended = false; } // protected PDF: certificate on its own
    var font = await doc.embedFont(L.StandardFonts.Helvetica), bold = await doc.embedFont(L.StandardFonts.HelveticaBold), page, y;
    var safe = function (s) { return Array.from(String(s)).map(function (ch) { try { font.encodeText(ch); return ch; } catch (e) { return '?'; } }).join(''); };
    var line = function (text, size, f2) { page.drawText(safe(text).slice(0, 105), { x: 50, y: y, size: size || 10, font: f2 || font }); y -= (size || 10) + 7; };
    var newPage = function () { page = doc.addPage([595.28, 841.89]); y = 790; };
    newPage();
    line('Signature certificate', 18, bold);
    line(d.title, 12, bold);
    line('File: ' + d.file_name);
    line('Document ID: ' + d.id);
    line('SHA-256 of the original file:'); line(d.sha256, 9);
    line('Status: ' + LABEL[d.status] + (appended ? '' : ' (original is protected, so it is not included here)'));
    y -= 12;
    for (var i = 0; i < j.signers.length; i++) {
      var s = j.signers[i];
      if (y < 170) newPage();
      var img = await doc.embedPng(s.signature);
      page.drawImage(img, { x: 50, y: y - 60, width: 240, height: 60 });
      y -= 74;
      line(s.signed_name, 11, bold);
      line('Account: ' + s.name + ', ' + s.email, 9);
      line('Signed ' + new Date(s.signed_at).toISOString().replace('T', ' ').slice(0, 19) + ' UTC from IP ' + s.ip, 9);
      line(s.identity, 9);
      y -= 16;
    }
    save(await doc.save(), f.name.replace(/\.pdf$/i, '') + ' signed.pdf', 'application/pdf');
  }

  function exportCsv() {
    var cell = function (v) { var s = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    var rows = [['Ref', 'Area', 'Request', 'Status', 'Due', 'Files']].concat(data.requests.map(function (r) { return [r.ref, r.area, r.title, LABEL[r.status], r.due, r.files]; }));
    save('﻿' + rows.map(function (r) { return r.map(cell).join(','); }).join('\r\n'), 'request-list.csv', 'text/csv');
  }

  /* ---------- start ---------- */
  async function start() {
    $('sheetClose').onclick = function () { $('sheet').close(); };
    var m = location.hash.match(/^#invite=([A-Za-z0-9_-]+)$/);
    if (m) history.replaceState(null, '', location.pathname); // keep the one-time link out of history
    try {
      emailOn = (await api('config')).email;
      if (m) { setToken(null); await inviteView(m[1]); }
      else if (token) await load();
      else signInView();
    } catch (e) {
      if (!token) signInView();
      say(e.message);
    }
  }
  window.addEventListener('hashchange', function () { if (/^#invite=/.test(location.hash)) location.reload(); });
  start();
})();
