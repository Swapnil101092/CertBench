// "Ask CertBench" chat helper: a bubble at the bottom-right of the home page and the exam dashboard.
// It never shows during an exam. Answers come from /api/chat (AI when the site has a key, else the free FAQ).
// The conversation is kept for this browser tab only (sessionStorage).
(function(){
  var SHOW_ON = { landing: true, select: true };
  var STORE_KEY = 'certbench-chat';
  var ID_KEY = 'certbench-visitor-id';
  var MAX_CHARS = 500;
  var settings = null;          // { enabled, ai } from /api/settings/public
  var screen = null;
  var root = null, panel = null, list = null, input = null, sendBtn = null, chips = null, foot = null;
  var busy = false;
  var msgs = load();            // [{ role: 'user' | 'assistant', text }]

  var SUGGESTIONS = ['Which exams do you have?', 'Is it free?', 'How does scoring work?', 'How do I sign up?'];
  var CHAT_SVG = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12z"/><path d="M8.5 11h.01M12 11h.01M15.5 11h.01" stroke-width="2.6"/></svg>';
  var CLOSE_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  var SEND_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

  function load(){
    try{ var v = JSON.parse(sessionStorage.getItem(STORE_KEY) || '[]'); return Array.isArray(v) ? v.slice(-30) : []; }catch(e){ return []; }
  }
  function save(){ try{ sessionStorage.setItem(STORE_KEY, JSON.stringify(msgs.slice(-30))); }catch(e){} }
  function visitorId(){
    var id = null;
    try{ id = localStorage.getItem(ID_KEY); }catch(e){}
    if(!id || !/^[A-Za-z0-9-]{16,64}$/.test(id)){
      id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      try{ localStorage.setItem(ID_KEY, id); }catch(e){}
    }
    return id;
  }
  function node(tag, cls, text){ var n = document.createElement(tag); if(cls) n.className = cls; if(text != null) n.textContent = text; return n; }

  function build(){
    root = node('div', 'cbchat');
    var bubble = node('button', 'cbchat-bubble');
    bubble.type = 'button';
    bubble.setAttribute('aria-label', 'Ask CertBench: open the chat helper');
    bubble.setAttribute('aria-expanded', 'false');
    bubble.innerHTML = CHAT_SVG + '<span class="cbchat-bubble-label">Ask us</span>';
    bubble.addEventListener('click', function(){ toggle(true); });

    panel = node('section', 'cbchat-panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Ask CertBench chat');
    panel.hidden = true;

    var head = node('div', 'cbchat-head');
    var title = node('div', 'cbchat-title');
    title.appendChild(node('b', null, 'Ask CertBench'));
    title.appendChild(node('span', 'cbchat-sub', ''));
    var close = node('button', 'cbchat-close');
    close.type = 'button'; close.setAttribute('aria-label', 'Close chat'); close.innerHTML = CLOSE_SVG;
    close.addEventListener('click', function(){ toggle(false); });
    head.appendChild(title); head.appendChild(close);

    list = node('div', 'cbchat-list');
    list.setAttribute('aria-live', 'polite');
    chips = node('div', 'cbchat-chips');

    var form = node('form', 'cbchat-form');
    input = node('textarea', 'cbchat-input');
    input.rows = 1; input.maxLength = MAX_CHARS;
    input.placeholder = 'Type your question…';
    input.setAttribute('aria-label', 'Your question');
    input.addEventListener('keydown', function(e){ if(e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); send(input.value); } });
    sendBtn = node('button', 'cbchat-send');
    sendBtn.type = 'submit'; sendBtn.setAttribute('aria-label', 'Send'); sendBtn.innerHTML = SEND_SVG;
    form.addEventListener('submit', function(e){ e.preventDefault(); send(input.value); });
    form.appendChild(input); form.appendChild(sendBtn);
    foot = node('div', 'cbchat-foot', '');

    panel.appendChild(head); panel.appendChild(list); panel.appendChild(chips); panel.appendChild(form); panel.appendChild(foot);
    root.appendChild(panel); root.appendChild(bubble);
    document.addEventListener('keydown', function(e){ if(e.key === 'Escape' && !panel.hidden) toggle(false); });
    document.body.appendChild(root);
    root._bubble = bubble;
    refreshLabels();
  }

  function refreshLabels(){
    if(!root) return;
    var ai = settings && settings.ai;
    root.querySelector('.cbchat-sub').textContent = ai ? 'AI helper · usually answers in seconds' : 'Quick answers about CertBench';
    foot.textContent = ai ? 'AI answers can be wrong. It can’t see your account. Don’t share passwords.' : 'For anything else, use Contact us on the home page.';
  }

  function toggle(open){
    panel.hidden = !open;
    root.classList.toggle('cbchat-open', open);
    root._bubble.setAttribute('aria-expanded', open ? 'true' : 'false');
    if(open){ draw(); setTimeout(function(){ input.focus(); }, 30); }
    else root._bubble.focus();
  }

  function addLine(role, text, extraCls){
    var row = node('div', 'cbchat-msg cbchat-' + (role === 'user' ? 'me' : 'bot') + (extraCls ? ' ' + extraCls : ''));
    // Plain text only (no HTML from the server). Lines starting with "- " become bullets.
    text.split(/\n+/).forEach(function(line){
      line = line.trim(); if(!line) return;
      var bullet = /^[-•*]\s+/.test(line);
      var p = node('p', bullet ? 'cbchat-li' : null, bullet ? line.replace(/^[-•*]\s+/, '') : line.replace(/\*\*/g, ''));
      row.appendChild(p);
    });
    list.appendChild(row);
    return row;
  }

  function draw(){
    list.innerHTML = '';
    addLine('assistant', settings && settings.ai
      ? 'Hi! Ask me anything about CertBench: exams, sign-up, scoring, practice sets. I can also explain a topic you are studying.'
      : 'Hi! Ask me about CertBench: our exams, sign-up, prices, practice sets or scoring.');
    msgs.forEach(function(m){ addLine(m.role, m.text); });
    drawChips();
    list.scrollTop = list.scrollHeight;
  }
  function drawChips(){
    chips.innerHTML = '';
    if(msgs.length > 0 && !(msgs[msgs.length - 1].faq)) return;
    SUGGESTIONS.forEach(function(s){
      var b = node('button', 'cbchat-chip', s); b.type = 'button';
      b.addEventListener('click', function(){ send(s); });
      chips.appendChild(b);
    });
  }

  function send(text){
    text = String(text || '').trim();
    if(!text || busy) return;
    if(text.length > MAX_CHARS) text = text.slice(0, MAX_CHARS);
    var history = msgs.slice(-10).map(function(m){ return { role: m.role, text: m.text }; });
    msgs.push({ role: 'user', text: text }); save();
    input.value = '';
    addLine('user', text);
    chips.innerHTML = '';
    var typing = addLine('assistant', '…', 'cbchat-typing');
    typing.setAttribute('aria-label', 'Typing');
    list.scrollTop = list.scrollHeight;
    busy = true; sendBtn.disabled = true;
    fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text, history: history, visitorId: visitorId() }) })
      .then(function(r){ return r.json().catch(function(){ return {}; }).then(function(d){ return { ok: r.ok, d: d }; }); })
      .then(function(res){
        var d = res.d || {};
        var reply = res.ok ? (d.reply || 'Sorry, I could not answer that.') : (d.error || 'Sorry, something went wrong. Please try again.');
        if(res.ok && d.note) reply = d.note + '\n' + reply;
        msgs.push({ role: 'assistant', text: reply, faq: !res.ok || d.mode !== 'ai' }); save();
      })
      .catch(function(){ msgs.push({ role: 'assistant', text: 'You seem to be offline. Please check your connection and try again.', faq: true }); save(); })
      .then(function(){ busy = false; sendBtn.disabled = false; draw(); input.focus(); });
  }

  function update(){
    var show = !!(settings && settings.enabled && screen && SHOW_ON[screen]);
    if(show && !root) build();
    if(!root) return;
    root.hidden = !show;
    if(!show && !panel.hidden){ panel.hidden = true; root.classList.remove('cbchat-open'); }
  }

  document.addEventListener('certbench:screen', function(e){ screen = e.detail && e.detail.screen; update(); });
  if(window.certbenchScreen) screen = window.certbenchScreen.screen;
  fetch('/api/settings/public').then(function(r){ return r.json(); }).then(function(d){
    settings = (d && d.chat) || { enabled: false, ai: false };
    refreshLabels(); update();
  }).catch(function(){});
})();
