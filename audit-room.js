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
      : form(async function (x) {
          var j = await api('login', { email: x.email.value, password: x.password.value, code: x.code ? x.code.value : undefined });
          if (j.needCode) {
            pass.after(field('6-digit code from your authenticator app', { name: 'code', required: true, inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 7 }));
            x.code.focus();
            return;
          }
          setToken(j.token); await load();
        },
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
        if (j.signIn) { signInView(); say('Password set. Now sign in with it and your 6-digit code.'); return; }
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
      btn('Account', accountSheet, 'link'), btn('Sign out', function () { setToken(null); home = null; eid = null; say(''); signInView(); }, 'link'));
    var tools = aud && h('div', { class: 'row' }, btn('New client', newClient), btn('People', peopleSheet),
      e && btn('Roll forward', function () { run(async function () { var j = await api('rollForward', { engagementId: eid }); tab = 'requests'; filter = 'all'; await load(j.engagementId); say('Rolled forward to the next year end.'); }); }),
      e && data.requests.length ? btn('Export CSV', exportCsv) : null,
      e && btn('Download everything', function () { run(exportAll); }),
      e && home.email && btn('Remind client', function () { run(async function () { var j = await api('remind', { engagementId: eid }); say('Reminder sent to ' + j.sent + (j.sent === 1 ? ' person.' : ' people.')); }); }),
      e && home.user.admin && btn('Delete engagement', deleteSheet, 'risk'));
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

  /* ---------- your account ---------- */
  function accountSheet() {
    var area = h('div', {});
    var off = function () {
      return form(async function (x) { await api('codeOff', { password: x.password.value, code: x.code.value }); home.user.hasCode = false; accountSheet(); say('Two-step sign-in is off.'); },
        h('p', { class: 'mut' }, 'On. You need a code from your authenticator app each time you sign in.'),
        field('Password', { name: 'password', type: 'password', required: true, autocomplete: 'current-password' }), field('Current 6-digit code', { name: 'code', required: true, inputmode: 'numeric', maxlength: 7 }), h('button', { class: 'risk' }, 'Turn off'));
    };
    var on = function () {
      return form(async function (x) {
        var j = await api('codeStart', { password: x.password.value });
        var key = h('input', { readonly: true, value: j.secret, 'aria-label': 'Setup key' });
        area.replaceChildren(h('p', {}, '1. Add this key to an authenticator app (Google Authenticator, Microsoft Authenticator or your phone’s passwords app).'), key,
          h('p', {}, h('a', { href: j.uri }, 'Open my authenticator app')),
          form(async function (y) { await api('codeConfirm', { code: y.code.value }); home.user.hasCode = true; accountSheet(); say('Two-step sign-in is on.'); },
            field('2. Enter the 6-digit code it shows', { name: 'code', required: true, inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 7 }), h('button', { class: 'go' }, 'Turn on')));
      }, h('p', { class: 'mut' }, 'Off. Turn it on so a stolen password is not enough to get in.'), field('Your password', { name: 'password', type: 'password', required: true, autocomplete: 'current-password' }), h('button', { class: 'go' }, 'Set up'));
    };
    area.append(home.user.hasCode ? off() : on());
    sheet('Your account', h('p', { class: 'mut' }, home.user.email), h('h3', {}, 'Two-step sign-in'), area, h('h3', {}, 'Change password'),
      form(async function (x) { var j = await api('changePassword', { current: x.current.value, password: x.fresh.value }); setToken(j.token); x.reset(); say('Password changed. Other devices are signed out.'); },
        field('Current password', { name: 'current', type: 'password', required: true, autocomplete: 'current-password' }),
        field('New password (at least 10 characters)', { name: 'fresh', type: 'password', required: true, minlength: 10, autocomplete: 'new-password' }), h('button', {}, 'Change password')));
  }

  function deleteSheet() {
    var e = current(), client = clientName(e.client_id);
    sheet('Delete engagement', h('p', {}, 'This permanently deletes ' + client + ', year end ' + nice(e.year_end) + ': requests, messages, files and signed documents. It cannot be undone.'),
      h('p', { class: 'mut' }, 'Audit records normally have to be kept for several years. Download everything and check the zip opens before you delete.'),
      h('div', { class: 'row' }, btn('Download everything', function () { run(exportAll); })),
      form(async function (x) { await api('deleteEngagement', { engagementId: e.id, confirm: x.confirm.value }); $('sheet').close(); eid = null; tab = 'requests'; await load(); say('Deleted.'); },
        field('Type the client name to confirm', { name: 'confirm', required: true, autocomplete: 'off' }), h('button', { class: 'risk' }, 'Delete permanently')));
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
      var e = current(), me = home.user;
      var list = home.people.filter(function (p) { return p.role === 'auditor' || (e && p.clients.indexOf(e.client_id) >= 0); });
      var rows = list.map(function (p) {
        var armed = false;
        var may = p.id !== me.id && (p.role === 'client' || me.admin);
        var del = may && btn('Remove', function () {
          if (!armed) { armed = true; del.textContent = 'Tap again to remove'; return; }
          run(async function () { await api('removePerson', { userId: p.id, clientId: p.role === 'client' ? e.client_id : null }); busy = false; peopleSheet(); });
        }, 'risk');
        return h('div', { class: 'person' }, h('div', {}, h('b', {}, p.name), ' · ' + (p.role === 'auditor' ? (p.admin ? 'Auditor, administrator' : 'Auditor') : 'Client') + (p.joined ? '' : ' · not joined yet')), h('div', { class: 'mut' }, p.email),
          may && h('div', { class: 'row' }, btn('New link', function () { run(async function () { linkSheet(await api('newLink', { userId: p.id }), p.name); }); }), del));
      });
      var sides = [e && h('option', { value: e.client_id }, 'Client: ' + clientName(e.client_id)), me.admin && h('option', { value: '' }, 'Audit team colleague')].filter(Boolean);
      sheet('People', rows.length ? h('div', {}, rows) : null, sides.length ? h('h3', {}, 'Invite someone') : null,
        sides.length ? form(async function (x) {
          var name = x.fullname.value;
          var j = await api('addPerson', { name: name, email: x.email.value, clientId: x.side.value || null });
          if (j.added) return sheet('Added', h('p', {}, 'That email already had a login. They can now see this client too, with the same password.'), btn('Done', peopleSheet));
          linkSheet(j, name);
        }, h('label', {}, 'Which side?', h('select', { name: 'side' }, sides)),
        field('Name', { name: 'fullname', required: true, maxlength: 100 }), field('Email', { name: 'email', type: 'email', required: true }), h('button', { class: 'go' }, 'Invite')) : null);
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
    var people = home.people.filter(function (p) { return p.role === 'auditor' || p.clients.indexOf(e.client_id) >= 0; });
    var places = {}, view = null, pages = h('div', { class: 'pages' }), who = h('select', { 'aria-label': 'Place box for' });
    var placing = h('div', {}, h('h3', {}, 'Where do they sign? (optional)'), h('p', { class: 'mut' }, 'Pick a signer, then tap the page where their signature should go. Tap again to move it.'), who, pages);
    placing.hidden = true;
    var nameOf = function (id) { var p = people.find(function (x) { return x.id === id; }); return p ? p.name : ''; };
    var ticked = function () { return [].slice.call(document.querySelectorAll('#sheetBody input[name=signer]:checked')).map(function (c) { return c.value; }); };
    var redraw = function () { if (view) view.boxes(Object.keys(places).map(function (id) { return Object.assign({ label: nameOf(id) }, places[id]); })); };
    var refresh = function () {
      var ids = ticked(), was = who.value;
      Object.keys(places).forEach(function (id) { if (ids.indexOf(id) < 0) delete places[id]; });
      who.replaceChildren.apply(who, ids.length ? ids.map(function (id) { return h('option', { value: id }, 'Box for ' + nameOf(id)); }) : [h('option', { value: '' }, 'Tick a signer first')]);
      if (ids.indexOf(was) >= 0) who.value = was;
      redraw();
    };
    var preview = async function (file) {
      var box = h('div', { class: 'pages' });
      places = {}; view = null; pages.replaceWith(box); pages = box; placing.hidden = !file;
      if (!file) return;
      var shown = await pdfView(new Uint8Array(await file.arrayBuffer()), box, function (page, tx, ty, ratio) {
        if (!who.value) return say('Tick a signer first.');
        var bh = 0.3 * ratio / 4;
        places[who.value] = { page: page, x: Math.min(Math.max(tx - 0.15, 0), 0.7), y: Math.min(Math.max(ty - bh / 2, 0), 1 - bh) };
        redraw();
      });
      if (pages !== box) return;
      view = shown; refresh();
    };
    var checks = people.map(function (p) { return h('label', { class: 'ck' }, h('input', { type: 'checkbox', name: 'signer', value: p.id, onchange: refresh }), p.name + ' (' + (p.role === 'auditor' ? 'Auditor' : 'Client') + ')'); });
    var chooser = h('input', { name: 'pdf', type: 'file', required: true, accept: 'application/pdf,.pdf', onchange: function () { say(''); preview(chooser.files[0]).catch(function () { say('That PDF could not be previewed. Check it is not password protected.'); }); } });
    sheet('Send a document to sign',
      people.some(function (p) { return p.role === 'client'; }) ? null : h('p', { class: 'mut' }, 'No client logins yet. Invite one under People first.'),
      form(async function (x) {
        var ids = [].slice.call(x.querySelectorAll('input[name=signer]:checked')).map(function (c) { return c.value; });
        if (!ids.length) throw new Error('Tick at least one signer.');
        var f = x.pdf.files[0];
        if (!/\.pdf$/i.test(f.name)) throw new Error('Choose a PDF. Save Word documents as PDF first.');
        var fileId = await upload(f);
        await api('send', { engagementId: eid, title: x.doctitle.value, fileId: fileId, signerIds: ids, places: places });
        $('sheet').close(); await load();
      }, field('Title', { name: 'doctitle', required: true, maxlength: 140, placeholder: 'e.g. Letter of representation' }), h('label', {}, 'PDF document', chooser),
      h('h3', {}, 'Who signs?'), h('p', { class: 'mut' }, 'The client only sees documents that one of their contacts is asked to sign.'), checks, placing, h('button', { class: 'go' }, 'Send for signature')));
    refresh();
  }

  async function hex(bytes) {
    var d = await crypto.subtle.digest('SHA-256', bytes);
    return [].map.call(new Uint8Array(d), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  // Shows a PDF as a scrolling column. Pages are drawn only while near the screen, so long documents do not run a phone out of memory.
  async function pdfView(bytes, holder, onTap) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
    // isEvalSupported false: stops a crafted PDF running script (CVE-2024-4367).
    var pdf = await window.pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
    var wraps = [];
    var draw = async function (w) {
      if (w.canvas) return;
      var c = h('canvas', { 'aria-label': 'Page ' + w.number }), page = await pdf.getPage(w.number);
      if (w.canvas) return;
      var vp = page.getViewport({ scale: 800 / page.getViewport({ scale: 1 }).width });
      c.width = vp.width; c.height = vp.height; w.canvas = c; w.el.prepend(c);
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    };
    var drop = function (w) { if (!w.canvas) return; w.canvas.width = 0; w.canvas.height = 0; w.canvas.remove(); w.canvas = null; };
    var seen = 'IntersectionObserver' in window && new IntersectionObserver(function (list) {
      list.forEach(function (x) { var w = wraps[x.target.dataset.page - 1]; if (x.isIntersecting) draw(w).catch(function () {}); else drop(w); });
    }, { root: holder, rootMargin: '900px 0px' });
    for (var n = 1; n <= pdf.numPages; n++) {
      var base = (await pdf.getPage(n)).getViewport({ scale: 1 });
      var w = { number: n, ratio: base.width / base.height, el: h('div', { class: 'page', 'data-page': n }) };
      w.el.style.aspectRatio = base.width + ' / ' + base.height;
      if (onTap) w.el.onclick = (function (w) { return function (ev) { var r = w.el.getBoundingClientRect(); onTap(w.number, (ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height, w.ratio); }; })(w);
      wraps.push(w); holder.append(w.el);
      if (seen) seen.observe(w.el); else await draw(w);
    }
    if (seen) await draw(wraps[0]);
    return {
      boxes: function (list) {
        holder.querySelectorAll('.box').forEach(function (b) { b.remove(); });
        list.forEach(function (b) {
          var w = wraps[b.page - 1];
          if (!w) return;
          var el = h('div', { class: 'box' + (b.mine ? ' mine' : '') }, b.label);
          el.style.left = 100 * b.x + '%'; el.style.top = 100 * b.y + '%'; el.style.width = '30%'; el.style.height = 100 * 0.3 * w.ratio / 4 + '%';
          w.el.append(el);
        });
      }
    };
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
    if (d.signers.some(function (s) { return s.signed_at; })) acts.append(btn(d.status === 'signed' ? 'Download signed copy' : 'Download signature record', function () { run(async function () { var out = await signedCopy(d.id); save(out.bytes, out.name, 'application/pdf'); }); }, d.status === 'signed' ? 'go' : false));
    if (isAud() && d.status === 'awaiting') acts.append(btn('Withdraw', function () { run(async function () { await api('void', { documentId: d.id }); $('sheet').close(); await load(); }); }, 'risk'));
    if (!myTurn) return sheet(d.title, h('div', { class: 'row' }, h('span', { class: 'pill ' + d.status }, LABEL[d.status])), who, acts);

    var pages = h('div', { class: 'pages' }), pad = signaturePad(), name = h('input', { value: home.user.name, maxlength: 100, autocomplete: 'name' }), agree = h('input', { type: 'checkbox' }), seen = null;
    var mineBtn = me.page ? btn('Go to where you sign', function () { var b = pages.querySelector('.box.mine'); if (b) b.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 'link') : null;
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
    sheet(d.title, pages, mineBtn, h('label', {}, 'Your full name', name), h('div', { class: 'mut' }, 'Draw your signature below, or leave it blank to sign with your typed name.'), pad.el, btn('Clear drawing', pad.clear, 'link'),
      h('label', { class: 'ck' }, agree, 'I have read this document and agree that this is my electronic signature.'), h('div', { class: 'row' }, go), reason,
      h('div', { class: 'row' }, btn('Decline to sign', function () { run(async function () { await api('decline', { documentId: d.id, reason: reason.value }); $('sheet').close(); await load(); }); }, 'risk')), who, acts);
    say('Loading the document…');
    var f = await fetchFile(d.file_id);
    seen = await hex(f.bytes);
    if (seen !== d.sha256) throw new Error('This file does not match the one that was sent. Do not sign; contact your auditor.');
    var view = await pdfView(f.bytes, pages);
    view.boxes(d.signers.filter(function (s) { return s.page; }).map(function (s) {
      var mine = s.user_id === home.user.id;
      return { page: s.page, x: s.x, y: s.y, mine: mine, label: mine ? 'You sign here' : s.name + (s.signed_at ? ' (signed)' : '') };
    }));
    go.disabled = false;
    say('');
  }

  // The original document, signatures stamped in their boxes once everyone has signed, plus a certificate page.
  async function signedCopy(documentId) {
    var j = await api('certificate', { documentId: documentId }), d = j.document, f = await fetchFile(d.file_id), L = window.PDFLib, doc, appended = true;
    if (await hex(f.bytes) !== d.sha256) throw new Error('The stored file no longer matches the one that was sent for signature. Do not rely on it.');
    try { doc = await L.PDFDocument.load(f.bytes); } catch (e) { doc = await L.PDFDocument.create(); appended = false; } // protected PDF: certificate on its own
    var font = await doc.embedFont(L.StandardFonts.Helvetica), bold = await doc.embedFont(L.StandardFonts.HelveticaBold), page, y;
    var safe = function (s) { return Array.from(String(s)).map(function (ch) { try { font.encodeText(ch); return ch; } catch (e) { return '?'; } }).join(''); };
    var line = function (text, size, f2) { page.drawText(safe(text).slice(0, 105), { x: 50, y: y, size: size || 10, font: f2 || font }); y -= (size || 10) + 7; };
    var newPage = function () { page = doc.addPage([595.28, 841.89]); y = 790; };
    if (appended && d.status === 'signed') {
      var originals = doc.getPages();
      for (var k = 0; k < j.signers.length; k++) {
        var who = j.signers[k];
        var mark = who.page && originals[who.page - 1] ? await doc.embedPng(who.signature).catch(function () { return null; }) : null;
        if (mark) stamp(L, originals[who.page - 1], mark, who, font, safe);
      }
    }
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
      var img = await doc.embedPng(s.signature).catch(function () { return null; });
      if (img) page.drawImage(img, { x: 50, y: y - 60, width: 240, height: 60 });
      else page.drawText('(signature image could not be read)', { x: 50, y: y - 30, size: 9, font: font });
      y -= 74;
      line(s.signed_name, 11, bold);
      line('Account: ' + s.name + ', ' + s.email, 9);
      line('Signed ' + new Date(s.signed_at).toISOString().replace('T', ' ').slice(0, 19) + ' UTC from IP ' + s.ip, 9);
      line(s.identity, 9);
      y -= 16;
    }
    return { bytes: await doc.save(), name: f.name.replace(/\.pdf$/i, '') + (d.status === 'signed' ? ' signed.pdf' : ' signature record.pdf') };
  }

  // x and y are shares of the page as it appears on screen, so rotated pages need turning back.
  function stamp(L, page, img, s, font, safe) {
    var box = page.getCropBox(), turn = ((page.getRotation().angle % 360) + 360) % 360;
    var W = turn % 180 ? box.height : box.width, H = turn % 180 ? box.width : box.height;
    var w = 0.3 * W, tall = w / 4;
    var at = function (u, v) {
      if (turn === 90) return { x: box.x + v * box.width, y: box.y + u * box.height };
      if (turn === 180) return { x: box.x + (1 - u) * box.width, y: box.y + v * box.height };
      if (turn === 270) return { x: box.x + (1 - v) * box.width, y: box.y + (1 - u) * box.height };
      return { x: box.x + u * box.width, y: box.y + (1 - v) * box.height };
    };
    var p = at(s.x, s.y + tall / H);
    page.drawImage(img, { x: p.x, y: p.y, width: w, height: tall, rotate: L.degrees(turn) });
    var t = at(s.x, Math.min(s.y + (tall + 8) / H, 1));
    page.drawText(safe(s.signed_name + ', ' + new Date(s.signed_at).toISOString().slice(0, 10)), { x: t.x, y: t.y, size: 7, font: font, color: L.rgb(0.04, 0.07, 0.19), rotate: L.degrees(turn) });
  }

  function csv(rows) {
    var cell = function (v) { var s = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    return '\ufeff' + rows.map(function (r) { return r.map(cell).join(','); }).join('\r\n');
  }
  function exportCsv() {
    save(csv([['Ref', 'Area', 'Request', 'Status', 'Due', 'Files']].concat(data.requests.map(function (r) { return [r.ref, r.area, r.title, LABEL[r.status], r.due, r.files]; }))), 'request-list.csv', 'text/csv');
  }

  // A plain zip file (stored, not compressed): enough to hand the engagement to the audit file.
  function zip(entries) {
    var table = [], parts = [], index = [], at = 0, size = 0, enc = new TextEncoder(), now = new Date();
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
    var time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    var date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    var record = function (length, values) {
      var v = new DataView(new ArrayBuffer(length)), o = 0;
      values.forEach(function (x) { if (x[1] === 4) v.setUint32(o, x[0], true); else v.setUint16(o, x[0], true); o += x[1]; });
      return new Uint8Array(v.buffer);
    };
    entries.forEach(function (e) {
      var name = enc.encode(e.name), crc = 0xffffffff, len = e.bytes.length;
      for (var i = 0; i < len; i++) crc = table[(crc ^ e.bytes[i]) & 255] ^ (crc >>> 8);
      crc = (crc ^ 0xffffffff) >>> 0;
      var head = record(30, [[0x04034b50, 4], [20, 2], [0x0800, 2], [0, 2], [time, 2], [date, 2], [crc, 4], [len, 4], [len, 4], [name.length, 2], [0, 2]]);
      index.push(record(46, [[0x02014b50, 4], [20, 2], [20, 2], [0x0800, 2], [0, 2], [time, 2], [date, 2], [crc, 4], [len, 4], [len, 4], [name.length, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 4], [at, 4]]), name);
      parts.push(head, name, e.bytes); at += 30 + name.length + len;
    });
    index.forEach(function (p) { size += p.length; });
    var end = record(22, [[0x06054b50, 4], [0, 2], [0, 2], [entries.length, 2], [entries.length, 2], [size, 4], [at, 4], [0, 2]]);
    return new Blob(parts.concat(index, [end]));
  }

  async function exportAll() {
    var j = await api('exportData', { engagementId: eid }), entries = [], enc = new TextEncoder();
    var clean = function (s) { return String(s).replace(/[\\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').slice(0, 120); };
    var add = function (name, bytes) { entries.push({ name: name, bytes: typeof bytes === 'string' ? enc.encode(bytes) : bytes }); };
    add('request-list.csv', csv([['Ref', 'Area', 'Request', 'Details', 'Status', 'Due']].concat(j.requests.map(function (r) { return [r.ref, r.area, r.title, r.detail, LABEL[r.status], r.due]; }))));
    add('history.csv', csv([['Ref', 'When (UTC)', 'Who', 'Side', 'Type', 'Entry']].concat(j.events.map(function (x) { return [x.ref, x.created_at, x.who, x.role, x.kind, x.body]; }))));
    var sums = [['File in this zip', 'SHA-256']];
    for (var i = 0; i < j.files.length; i++) {
      var f = j.files[i], path = 'requests/' + clean(f.ref) + '/' + (i + 1) + ' ' + clean(f.name);
      say('Collecting file ' + (i + 1) + ' of ' + j.files.length + '…');
      add(path, (await fetchFile(f.id)).bytes); sums.push([path, f.sha256]);
    }
    for (var k = 0; k < j.documents.length; k++) {
      var d = j.documents[k], stem = 'signatures/' + (k + 1) + ' ' + clean(d.title);
      say('Collecting document ' + (k + 1) + ' of ' + j.documents.length + '…');
      add(stem + ' original.pdf', (await fetchFile(d.file_id)).bytes);
      var out = await signedCopy(d.id);
      add(stem + (d.status === 'signed' ? ' signed.pdf' : ' record (' + LABEL[d.status] + ').pdf'), out.bytes);
    }
    add('checksums.csv', csv(sums));
    save(zip(entries), clean(j.client + ' ' + j.yearEnd) + ' export.zip', 'application/zip');
    say('Downloaded. Open the zip to check it before relying on it.');
  }

  /* ---------- start ---------- */
  async function start() {
    $('sheetClose').onclick = function () { $('sheet').close(); };
    // Nothing from a closed panel (passwords, invite links, setup keys) stays on the page.
    $('sheet').addEventListener('close', function () { if (!$('sheet').open) $('sheetBody').replaceChildren(); });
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
