(function(){

const API = '/api';

let state = {
  screen: 'loading', // loading | landing | login | register | verify-reg | forgot | reset | select | sets | exam | results | history
  loginError: '', loginNotice: '', registerError: '',
  regVerify: null,   // sign-up waiting for its email / mobile codes
  forgotError: '', forgotNotice: '', resetToken: null, resetEmail: '', resetError: '', resetOtp: null,
  token: null, currentUser: null,
  exams: [], examSearch: '', examCat: 'all', landingCat: 'all', landingQuery: '', landingShowAll: false, landingExams: null, siteSettings: null, topReviews: null, myReview: undefined,
  cart: [], cartBusy: false, cartError: '', cartNotice: '',   // certificates picked to buy together
  setsExamSlug: null, setsExamMeta: null, availableSets: [],
  examMeta: null, examSetNumber: null, attemptId: null, questions: [], current: 0, answers: {},
  visitedIds: {}, skippedIds: {},
  sections: null, sectionIdx: 0, sectionNotice: '',   // timed sections (e.g. VITEEE); null = one timer for the set
  secondsLeft: 0, timerHandle: null, otpTickHandle: null,
  results: null,
  myAttempts: [],
  busy: false
};

const root = document.getElementById('root');

function safeGetLS(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } }
function safeSetLS(k,v){ try{ localStorage.setItem(k,v); return true; }catch(e){ return false; } }
function safeRemoveLS(k){ try{ localStorage.removeItem(k); }catch(e){} }

function fmtTime(s){
  const m = Math.floor(s/60).toString().padStart(2,'0');
  const sec = (s%60).toString().padStart(2,'0');
  return m+':'+sec;
}

async function api(path, opts){
  opts = opts || {};
  const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  if(state.token) headers['Authorization'] = 'Bearer ' + state.token;
  const res = await fetch(API + path, {
    method: opts.method || 'GET',
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  // The server renews a day-old login while it's in use: keep the fresh one.
  const renewed = res.headers.get('X-Session-Token');
  if(renewed && state.token){ state.token = renewed; safeSetLS('certbench-token', renewed); }
  let data = null;
  try{ data = await res.json(); }catch(e){ data = null; }
  if(res.status === 401 && data && data.code === 'session_expired' && state.currentUser){
    // The login ran out (or was ended) while the site was open: go straight to the sign-in screen
    // instead of showing an error. The caller is left waiting, so it can't pop up an error on top.
    sessionEnded();
    return new Promise(() => {});
  }
  if(!res.ok){
    const err = new Error((data && data.error) || 'Request failed.');
    err.status = res.status;
    if(data && data.fields) err.fields = data.fields;
    err.data = data;
    throw err;
  }
  return data;
}

function el(tag, attrs, children){
  const e = document.createElement(tag);
  if(attrs){
    for(const k in attrs){
      if(k === 'class') e.className = attrs[k];
      else if(k === 'html') e.innerHTML = attrs[k];
      else if(k.startsWith('on') && typeof attrs[k]==='function') e.addEventListener(k.slice(2), attrs[k]);
      else if(attrs[k] !== undefined) e.setAttribute(k, attrs[k]);
    }
  }
  (children||[]).forEach(c=>{
    if(c==null) return;
    if(typeof c === 'string' || typeof c === 'number') e.appendChild(document.createTextNode(String(c)));
    else e.appendChild(c);
  });
  return e;
}

// Wraps a password <input> with an eye button that toggles show/hide.
const EYE_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.4 10.4 0 0 1 12 19c-6.4 0-10-7-10-7a18.5 18.5 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.1 9.1 0 0 1 12 4c6.4 0 10 7 10 7a18.6 18.6 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';
function pwToggle(input){
  const btn = el('button',{type:'button', class:'pw-toggle', 'aria-label':'Show password', 'aria-pressed':'false', 'aria-controls':input.id, html:EYE_SVG});
  btn.addEventListener('mousedown', e=>e.preventDefault()); // keep focus/caret in the input
  btn.addEventListener('click', ()=>{
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.innerHTML = show ? EYE_OFF_SVG : EYE_SVG;
    btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    btn.setAttribute('aria-pressed', show ? 'true' : 'false');
  });
  return el('div',{class:'pw-wrap'},[input, btn]);
}

// ---- CertBench logo: the mark (bench + check) and the "CertBench" wordmark ----
function brandMark(){ return el('img',{class:'brand-mark', src:'/logo-mark.svg', alt:'', width:'28', height:'28'}); }
function brandWord(suffix){
  return el('span',{class:'brand-word'},[ el('strong',{},['Cert']), 'Bench', suffix ? el('span',{class:'brand-suffix'},[' ' + suffix]) : null ]);
}
function brandLogo(){ return el('div',{class:'brand', role:'img', 'aria-label':'CertBench'},[ brandMark(), brandWord() ]); }

function topbar(){
  if(!state.currentUser){
    return el('div',{class:'topbar'},[ brandLogo() ]);
  }
  return el('div',{class:'topbar'},[ brandLogo(), el('div',{class:'topbar-right'},[ accountMenu() ]) ]);
}

// ---- Account type: Students and IT Professionals each see their own certificates ----
const ACCOUNT_TYPES = {
  student:      { label:'Student',         plural:'Students',         sub:'Engineering entrance practice, such as VITEEE' },
  professional: { label:'IT Professional', plural:'IT Professionals', sub:'Cloud, DevOps, security and other IT certifications' }
};
function otherAccountType(t){ return t === 'student' ? 'professional' : 'student'; }
// Who an exam is for (older servers didn't send it: entrance exams are for Students).
function audienceOf(x){ return x.audience || (isJee(x) ? 'student' : 'professional'); }
async function setAccountType(type){
  const d = await api('/auth/account-type', { method:'PUT', body:{ accountType:type } });
  state.currentUser = d.user;
  await loadExams();
  if(state.screen === 'sets') state.screen = 'select';
  render();
}
function switchAccountType(){
  const u = state.currentUser;
  const next = otherAccountType(u.accountType);
  const ok = window.confirm('Switch to ' + (next === 'student' ? 'a ' : 'an ') + ACCOUNT_TYPES[next].label + ' account? You’ll see certificates for ' +
    ACCOUNT_TYPES[next].plural + ' instead. Certificates you have already bought stay available.');
  if(ok) setAccountType(next).catch(e => window.alert(e.message || 'Could not switch. Please try again.'));
}
// Accounts from before the split are asked once which they are (admins see everything, so they aren't asked).
function renderAccountTypePrompt(){
  let busy = false;
  const err = el('p',{class:'type-prompt-error', role:'alert'});
  function choose(t){
    if(busy) return; busy = true;
    setAccountType(t).catch(e => { busy = false; err.textContent = e.message || 'Could not save. Please try again.'; });
  }
  return el('div',{class:'type-prompt', role:'dialog', 'aria-modal':'true', 'aria-labelledby':'type-prompt-title'},[
    el('div',{class:'type-prompt-card'},[
      el('h2',{id:'type-prompt-title'},['Which best describes you?']),
      el('p',{class:'type-prompt-sub'},['We’ll show you the certificates that fit. You can switch any time from the menu under your name.']),
      el('div',{class:'type-options'}, Object.keys(ACCOUNT_TYPES).map(t => {
        const b = el('button',{class:'type-option', type:'button', 'data-type':t},[ el('strong',{},[ACCOUNT_TYPES[t].label]), el('span',{},[ACCOUNT_TYPES[t].sub]) ]);
        b.addEventListener('click', () => choose(t));
        return b;
      })),
      err
    ])
  ]);
}

// The account menu: the avatar opens a dropdown (click or tap; also hover on devices with a mouse)
// with Admin, Cart, My results and Sign out.
function accountMenu(){
  const u = state.currentUser;
  const initial = (u.name || '?').trim().charAt(0).toUpperCase();
  const inExam = state.screen === 'exam' || state.screen === 'review';
  const n = state.cart.length;

  const wrap = el('div',{class:'account'});
  const trigger = el('button',{class:'user-chip', type:'button', 'aria-haspopup':'menu', 'aria-expanded':'false', 'aria-label':'Account menu for ' + u.name},[
    el('span',{class:'avatar'},[initial, n && !inExam ? el('span',{class:'avatar-badge', 'aria-hidden':'true'},[String(n)]) : null]),
    el('span',{class:'user-name'},[u.name]),
    el('span',{class:'user-caret', 'aria-hidden':'true'},['▾'])
  ]);
  const menu = el('div',{class:'account-menu', role:'menu'});
  function item(label, onPick, cls, extra){
    const b = el('button',{class:'account-item' + (cls ? ' ' + cls : ''), type:'button', role:'menuitem'},[label, extra || null]);
    b.addEventListener('click', ()=>{ setOpen(false); onPick(); });
    menu.appendChild(b);
    return b;
  }
  menu.appendChild(el('div',{class:'account-head'},[ el('b',{},[u.name]), u.email ? el('span',{},[u.email]) : null,
    u.accountType ? el('span',{class:'account-type'},[ACCOUNT_TYPES[u.accountType].label + ' account']) : null ]));
  if(!inExam){
    if(u.isAdmin){
      const a = el('a',{class:'account-item', href:'/admin', role:'menuitem'},['Admin']);
      menu.appendChild(a);
    }
    item(el('span',{class:'cart-label'},['Cart']), openCart, 'cart-btn' + (state.screen === 'cart' ? ' on' : ''),
      n ? el('span',{class:'cart-count'},[String(n)]) : null).setAttribute('aria-label', 'Cart, ' + plural(n, 'certificate'));
    item('My results', loadHistory);
    if(u.accountType) item('Switch to ' + ACCOUNT_TYPES[otherAccountType(u.accountType)].label, switchAccountType);
  }
  menu.appendChild(el('div',{class:'account-sep', role:'separator'}));
  item('Sign out', function(){
    if(inExam){
      const ok = window.confirm('You’re in the middle of a timed exam. Signing out now will discard this attempt. Sign out anyway?');
      if(!ok) return;
    }
    signOut();
  }, 'danger');

  function onDoc(e){ if(!wrap.contains(e.target)) setOpen(false); }
  function onKey(e){ if(e.key === 'Escape'){ setOpen(false); trigger.focus(); } }
  function setOpen(open){
    wrap.classList.toggle('open', open);
    // Closing on purpose (Escape, a pick, the avatar again) wins over hover until the mouse leaves.
    if(!open && wrap.matches(':hover')) wrap.classList.add('no-hover');
    trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    document.removeEventListener('click', onDoc, true);
    document.removeEventListener('keydown', onKey);
    if(open){ document.addEventListener('click', onDoc, true); document.addEventListener('keydown', onKey); }
  }
  trigger.addEventListener('click', ()=> setOpen(!wrap.classList.contains('open')));
  wrap.addEventListener('mouseleave', ()=> wrap.classList.remove('no-hover'));
  wrap.appendChild(trigger);
  wrap.appendChild(menu);
  return wrap;
}

/* ============ AUTH SCREENS ============ */

function renderLoading(){
  return el('div',{class:'center-notice'},['Loading…']);
}

// ---- Auth links: open sign-in / sign-up in a NEW TAB on the website. ----
// The installed app (PWA "standalone" window, iOS home-screen app, or the
// Capacitor Android wrapper) has no tabs; opening a new browser tab there
// would kick people out of the app, so in those cases we navigate in-app.
function isInstalledApp(){
  try{
    if(window.Capacitor) return true;
    if(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
    if(window.navigator && window.navigator.standalone) return true;
  }catch(e){}
  return false;
}
function authLink(screen, className, children){
  const a = el('a',{class:className, href:'/#'+screen, target:'_blank', rel:'noopener'}, children);
  a.addEventListener('click', (e)=>{
    if(isInstalledApp()){
      e.preventDefault();
      state.loginError=''; state.registerError='';
      state.screen = screen;
      render();
    }
  });
  return a;
}

const LANDING_EXAMS = [
  { label: 'AZ',  short: 'Azure',        name: 'Azure Fundamentals', color: '#22c9a3' },
  { label: 'AWS', short: 'AWS',          name: 'AWS Cloud Practitioner', color: '#f7a83f' },
  { label: 'GCP', short: 'Google Cloud', name: 'Google Cloud Platform', color: '#22c9a3' },
  { label: 'K8s', short: 'Kubernetes',   name: 'Kubernetes', color: '#f7a83f' },
  { label: 'DEV', short: 'DevOps',       name: 'DevOps & CI/CD', color: '#22c9a3' },
  { label: 'QA',  short: 'QA Testing',   name: 'Software Testing & QA', color: '#f7a83f' }
];

// ---- Contact details shown in the "Contact us" section (edit them here) ----
// Fallbacks only, used until the server's settings load (or if they can't). The real values are
// edited in the admin panel and read from /api/settings/public.
const CONTACT = {
  intro: 'Questions about an exam, a payment or your account? Reach out and we will get back to you.',
  address: 'F 710, Ayaan Society, Wagholi, Pune',
  phone: '+91 8421603458',
  email: 'swapneeljain@gmail.com'
};
const DEFAULT_ABOUT = [
  'CertBench is a practice platform for people preparing for IT certification exams. Every question is an original practice question written for CertBench, not a copy of real exam content, so you are practicing the concepts rather than memorizing real exam questions.',
  'CertBench is an independent project and is not affiliated with or endorsed by Microsoft, AWS, Google, or the Cloud Native Computing Foundation.'
];

function svgIcon(shapes){
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '22'); svg.setAttribute('height', '22');
  svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  shapes.forEach(sh => {
    const node = document.createElementNS(ns, sh.tag);
    Object.keys(sh.attrs).forEach(k => node.setAttribute(k, sh.attrs[k]));
    svg.appendChild(node);
  });
  return svg;
}
const ICON_PIN = [
  { tag:'path',   attrs:{ d:'M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11z' } },
  { tag:'circle', attrs:{ cx:'12', cy:'10', r:'2.5' } }
];
const ICON_PHONE = [
  { tag:'path', attrs:{ d:'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z' } }
];
const ICON_MAIL = [
  { tag:'rect', attrs:{ x:'2', y:'4', width:'20', height:'16', rx:'2' } },
  { tag:'path', attrs:{ d:'m22 7-10 6L2 7' } }
];
const ICON_CLOCK = [
  { tag:'circle', attrs:{ cx:'12', cy:'12', r:'9' } },
  { tag:'path',   attrs:{ d:'M12 7v5l3 2' } }
];
const ICON_GRID = [
  { tag:'rect', attrs:{ x:'3', y:'3', width:'7', height:'7', rx:'1.5' } },
  { tag:'rect', attrs:{ x:'14', y:'3', width:'7', height:'7', rx:'1.5' } },
  { tag:'rect', attrs:{ x:'3', y:'14', width:'7', height:'7', rx:'1.5' } },
  { tag:'rect', attrs:{ x:'14', y:'14', width:'7', height:'7', rx:'1.5' } }
];
const ICON_BOLT = [ { tag:'path', attrs:{ d:'M13 2 4 14h7l-1 8 9-12h-7l1-8z' } } ];
const ICON_LOCK = [
  { tag:'rect', attrs:{ x:'4', y:'11', width:'16', height:'10', rx:'2' } },
  { tag:'path', attrs:{ d:'M8 11V7a4 4 0 0 1 7.5-2' } }
];
const ICON_PHONE_APP = [
  { tag:'rect', attrs:{ x:'6', y:'2', width:'12', height:'20', rx:'2.5' } },
  { tag:'path', attrs:{ d:'M11 18h2' } }
];
const ICON_SHIELD = [
  { tag:'path', attrs:{ d:'M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3z' } },
  { tag:'path', attrs:{ d:'m9 12 2 2 4-4' } }
];
const ICON_ARROW = [ { tag:'path', attrs:{ d:'M5 12h14M13 6l6 6-6 6' } } ];
const ICON_SEARCH = [
  { tag:'circle', attrs:{ cx:'11', cy:'11', r:'7' } },
  { tag:'path',   attrs:{ d:'m20 20-3.5-3.5' } }
];
const ICON_USERS = [
  { tag:'circle', attrs:{ cx:'9', cy:'8', r:'3.5' } },
  { tag:'path', attrs:{ d:'M2.5 20c0-3.6 2.9-6.2 6.5-6.2s6.5 2.6 6.5 6.2' } },
  { tag:'path', attrs:{ d:'M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.2c2.1.7 3.5 2.8 3.5 5.8' } }
];
const ICON_LIST = [
  { tag:'rect', attrs:{ x:'4', y:'3', width:'16', height:'18', rx:'2' } },
  { tag:'path', attrs:{ d:'M8 8h8M8 12h8M8 16h5' } }
];
const ICON_TROPHY = [
  { tag:'path', attrs:{ d:'M7 4h10v5a5 5 0 0 1-10 0V4z' } },
  { tag:'path', attrs:{ d:'M7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3M12 14v3M8 21h8M9 17h6v4H9z' } }
];
const ICON_CAP = [
  { tag:'path', attrs:{ d:'M2 9.5 12 5l10 4.5-10 4.5L2 9.5z' } },
  { tag:'path', attrs:{ d:'M6 11.3V16c0 1.5 2.7 3 6 3s6-1.5 6-3v-4.7M22 9.5V15' } }
];
const ICON_BARS = [ { tag:'path', attrs:{ d:'M4 20V14M9.3 20V10M14.6 20V6M20 20V3M3 21h18' } } ];
const ICON_CODE = [
  { tag:'rect', attrs:{ x:'2.5', y:'4', width:'19', height:'13', rx:'2' } },
  { tag:'path', attrs:{ d:'M8 21h8M12 17v4M9.5 8.5 7 10.5l2.5 2M14.5 8.5l2.5 2-2.5 2' } }
];
const ICON_LAYERS = [
  { tag:'path', attrs:{ d:'M12 3 2.5 8 12 13l9.5-5L12 3z' } },
  { tag:'path', attrs:{ d:'m2.5 12 9.5 5 9.5-5M2.5 16l9.5 5 9.5-5' } }
];
const ICON_GEAR = [
  { tag:'circle', attrs:{ cx:'12', cy:'12', r:'3' } },
  { tag:'path', attrs:{ d:'M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1' } }
];
const ICON_USER_PLUS = [
  { tag:'circle', attrs:{ cx:'10', cy:'8', r:'4' } },
  { tag:'path', attrs:{ d:'M3 21c0-3.9 3.1-7 7-7 1.6 0 3 .5 4.2 1.3M19 14v6M16 17h6' } }
];
const ICON_CLIPBOARD = [
  { tag:'rect', attrs:{ x:'5', y:'4', width:'14', height:'17', rx:'2' } },
  { tag:'path', attrs:{ d:'M9 4V3h6v1M9 13l2 2 4-4' } }
];
const ICON_PLAY = [
  { tag:'circle', attrs:{ cx:'12', cy:'12', r:'9.5' } },
  { tag:'path', attrs:{ d:'M10 8.5v7l6-3.5-6-3.5z' } }
];
const ICON_CHECK = [ { tag:'path', attrs:{ d:'m5 12 5 5L20 7' } } ];
const ICON_CART = [
  { tag:'circle', attrs:{ cx:'9', cy:'20', r:'1.5' } },
  { tag:'circle', attrs:{ cx:'18', cy:'20', r:'1.5' } },
  { tag:'path', attrs:{ d:'M2 3h3l2.7 12.4a1.5 1.5 0 0 0 1.5 1.1h8.9a1.5 1.5 0 0 0 1.5-1.1L22 7H6' } }
];
function icon(shapes, size){
  const s = svgIcon(shapes);
  if(size){ s.setAttribute('width', size); s.setAttribute('height', size); }
  return s;
}
function contactCard(icon, title, valueNode){
  return el('div',{class:'contact-card'},[
    el('div',{class:'contact-icon'},[svgIcon(icon)]),
    el('div',{class:'contact-body'},[ el('h3',{},[title]), valueNode ])
  ]);
}

// ---- Ratings: read-only stars (★ filled, ☆ empty) ----
function starRow(rating, cls){
  const r = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
  return el('span',{class:'stars ' + (cls || ''), role:'img', 'aria-label': r + ' out of 5 stars'},[
    el('span',{class:'stars-on', 'aria-hidden':'true'},['★'.repeat(r)]),
    el('span',{class:'stars-off', 'aria-hidden':'true'},['★'.repeat(5 - r)])
  ]);
}
function reviewDate(s){
  const d = new Date(String(s || '').replace(' ', 'T') + 'Z');
  return isNaN(d) ? '' : d.toLocaleDateString('en-IN', { month:'short', year:'numeric' });
}
function reviewCard(r, featured){
  const initial = (r.name || '?').trim().charAt(0).toUpperCase();
  return el('figure',{class:'review-card' + (featured ? ' featured' : '')},[
    el('div',{class:'review-top'},[
      starRow(r.rating),
      r.exam ? el('span',{class:'verified-tag'},[icon(ICON_CHECK, 13), 'Verified learner']) : null
    ]),
    el('blockquote',{class:'review-text'},[r.comment]),
    el('figcaption',{class:'review-by'},[
      el('span',{class:'avatar review-avatar', 'aria-hidden':'true'},[initial]),
      el('span',{class:'review-who'},[
        el('strong',{},[r.name]),
        el('span',{class:'review-meta'},[ r.exam ? 'Practised ' + r.exam : '', r.exam && reviewDate(r.date) ? ' · ' : '', reviewDate(r.date) ])
      ])
    ])
  ]);
}

// Home page "What learners say" section. Only real, approved reviews are shown; reviewers are
// people who finished at least one practice set, so each one gets a "Verified learner" tag.
function hasLandingReviews(){ return !!(state.topReviews && state.topReviews.reviews && state.topReviews.reviews.length); }
function renderLandingReviews(){
  const tr = state.topReviews || { reviews: [], summary: { count: 0, average: null, breakdown: {} } };
  const sum = tr.summary || { count: 0 };
  const sec = el('section',{class:'landing-section', id:'reviews'},[
    el('div',{class:'section-head'},[
      el('span',{class:'eyebrow'},['Reviews']),
      el('h2',{class:'section-title'},['What learners say about CertBench']),
      el('p',{class:'section-sub'},['Ratings come only from people who finished a practice set, and every review is checked before it appears here.'])
    ])
  ]);

  // No approved reviews yet: leave the section (and its menu links) out rather than show an empty placeholder.
  if(!tr.reviews.length) return null;

  // Summary panel: average, stars and a 5-to-1 breakdown.
  const b = sum.breakdown || {};
  const panel = el('aside',{class:'rating-panel', 'aria-label':'Rating summary'},[
    el('div',{class:'rating-big'},[ (sum.average || 0).toFixed(1), el('span',{},['/5']) ]),
    starRow(sum.average, 'stars-lg'),
    el('p',{class:'rating-count'},['From ' + plural(sum.count, 'verified rating')]),
    el('div',{class:'rating-bars'}, [5,4,3,2,1].map(n => {
      const c = b[n] || 0, pct = sum.count ? Math.round(c / sum.count * 100) : 0;
      return el('div',{class:'rating-bar-row', 'aria-label': n + ' stars: ' + c},[
        el('span',{class:'rating-bar-label'},[n + '★']),
        el('span',{class:'rating-bar'},[ el('i',{style:'width:' + pct + '%'}) ]),
        el('span',{class:'rating-bar-count'},[String(c)])
      ]);
    }))
  ]);

  const grid = el('div',{class:'review-grid' + (tr.reviews.length === 1 ? ' single' : '')}, tr.reviews.map((r, i) => reviewCard(r, i === 0)));
  sec.appendChild(el('div',{class:'reviews-layout'},[ panel, grid ]));
  sec.appendChild(el('p',{class:'review-cta'},[
    'Finished a practice set? ',
    authLink('login','review-cta-link',['Sign in']),
    ' and rate CertBench from your results page.'
  ]));
  return sec;
}

// ---- Landing page navigation helpers ----
function scrollToId(id){
  try{
    if(id === 'top'){ window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    const node = document.getElementById(id);
    if(node && node.scrollIntoView) node.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }catch(e){}
}
function isNarrowScreen(){
  try{ return !!(window.matchMedia && window.matchMedia('(max-width: 820px)').matches); }catch(e){ return false; }
}
function closeNavDropdowns(exceptInside){
  document.querySelectorAll('.nav-dropdown.open').forEach(d=>{
    if(exceptInside && d.contains(exceptInside)) return;
    d.classList.remove('open');
    const t = d.querySelector('.nav-dd-trigger');
    if(t) t.setAttribute('aria-expanded','false');
  });
}
// Registered once: close an open dropdown on outside click or Escape.
document.addEventListener('click', (e)=> closeNavDropdowns(e.target));
document.addEventListener('keydown', (e)=>{ if(e.key === 'Escape') closeNavDropdowns(null); });

// Real exam list (with real prices) comes from the public /api/exams endpoint;
// until it loads (or if it fails) we fall back to the static list without prices.
// ---- Wording that comes from the live data, so it never goes stale when exams change ----
function plural(n, word){ return n + ' ' + word + (n === 1 ? '' : 's'); }
function joinNames(names){
  if(names.length <= 1) return names.join('');
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}
function hashText(str){
  let h = 5381;
  for(let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
  return String(h);
}
function landingFacts(){
  const list = landingExamList();
  const src = state.landingExams && state.landingExams.length ? state.landingExams : null;
  const f = { n: list.length, names: list.map(x => x.short), setCount: 5, perSet: 30, samePerSet: true, passPct: 70, samePass: true };
  f.jee = list.filter(isJee).length;
  f.it = f.n - f.jee;
  f.entrance = entranceLabel(list);
  f.entranceFree = list.filter(isJee).every(x => x.price === 0);
  f.catLabels = categoriesIn(list, x => x.label).map(c => c.label);
  if(src){
    f.setCount = Math.max.apply(null, src.map(x => x.set_count || 0)) || 5;
    const per = Array.from(new Set(src.map(x => x.question_count)));
    f.samePerSet = per.length === 1; f.perSet = per[0];
    const pass = Array.from(new Set(src.map(x => x.pass_pct)));
    f.samePass = pass.length === 1; f.passPct = pass[0];
    f.totalQ = src.reduce((n, x) => n + (x.set_count || 0) * (x.question_count || 0), 0);
  }
  return f;
}
function promoMessage(){
  const p = state.siteSettings && state.siteSettings.promo;
  if(p && p.enabled === false) return null;
  if(p && p.text) return p.text;
  const f = landingFacts();
  if(!f.n) return null;
  // The bar is for news; the exam count and categories are already in the hero and the exam list.
  if(landingExamList().some(x => x.label === 'VIT')) return '🆕 New: full-length VITEEE 2027 mock with section-wise timers and diagram questions';
  return '🎓 ' + plural(f.n, 'exam') + ' ready to practice';
}
function heroSubText(){
  const f = landingFacts();
  const tail = 'results graded the moment you finish — so you know exactly where you stand before the exam that actually counts.';
  if(!f.n) return 'Timed mock exams with ' + tail;
  const what = f.jee && f.it ? plural(f.it, 'IT certification') + ' plus ' + (f.entranceFree ? 'free ' : '') + f.entrance + ' practice'
             : f.jee ? f.entrance + ' practice' : plural(f.it, 'IT certification');
  return 'Timed mock exams for ' + what + ', with ' + tail;
}
function setsAllOpen(){
  return !!(state.siteSettings && state.siteSettings.allSetsOpen);
}
function aboutParagraphs(){
  const a = state.siteSettings && state.siteSettings.about;
  return (a && a.length) ? a : DEFAULT_ABOUT;
}
// Photos uploaded in the admin panel (Site settings -> About Us photos). Click one to see it larger.
function renderAboutPhotos(){
  const photos = (state.siteSettings && state.siteSettings.aboutPhotos) || [];
  if(!photos.length) return null;
  function open(i){
    let idx = i;
    const img = el('img',{class:'photo-lb-img', alt:''});
    const cap = el('p',{class:'photo-lb-cap'});
    function show(){ const p = photos[idx]; img.src = p.url; img.alt = p.caption || 'CertBench photo'; cap.textContent = p.caption || ''; cap.hidden = !p.caption; }
    function close(){ document.removeEventListener('keydown', onKey); box.remove(); }
    function step(d){ idx = (idx + d + photos.length) % photos.length; show(); }
    function onKey(e){ if(e.key === 'Escape') close(); else if(e.key === 'ArrowRight') step(1); else if(e.key === 'ArrowLeft') step(-1); }
    const btn = (label, cls, fn) => { const b = el('button',{class:'photo-lb-btn ' + cls, type:'button', 'aria-label':label},[cls === 'photo-lb-close' ? '×' : (cls === 'photo-lb-prev' ? '‹' : '›')]); b.addEventListener('click', e => { e.stopPropagation(); fn(); }); return b; };
    const box = el('div',{class:'photo-lb', role:'dialog', 'aria-modal':'true', 'aria-label':'Photo'},[
      el('figure',{class:'photo-lb-fig'},[img, cap]),
      btn('Close','photo-lb-close', close),
      photos.length > 1 ? btn('Previous photo','photo-lb-prev', () => step(-1)) : null,
      photos.length > 1 ? btn('Next photo','photo-lb-next', () => step(1)) : null
    ]);
    box.addEventListener('click', e => { if(e.target === box) close(); });
    img.addEventListener('click', e => e.stopPropagation());
    document.addEventListener('keydown', onKey);
    show();
    document.body.appendChild(box);
    box.querySelector('.photo-lb-close').focus();
  }
  return el('div',{class:'about-photos' + (photos.length === 1 ? ' about-photos-one' : '')}, photos.map((p, i) => {
    const b = el('button',{class:'about-photo', type:'button', 'aria-label':'View photo' + (p.caption ? ': ' + p.caption : '')},[
      el('img',{src:p.url, alt:p.caption || '', loading:'lazy', decoding:'async'}),
      p.caption ? el('span',{class:'about-photo-cap'},[p.caption]) : null
    ]);
    b.addEventListener('click', () => open(i));
    return b;
  }));
}
// Before the server's settings load, the built-in details are shown; after, only what the admin chose to show
// (a hidden detail comes back as null, and enabled: false hides the whole panel).
function contactShown(){
  const c = state.siteSettings && state.siteSettings.contact;
  return !c || c.enabled !== false;
}
function contactInfo(){
  const loaded = !!(state.siteSettings && state.siteSettings.contact);
  const c = loaded ? state.siteSettings.contact : {};
  const pick = (v, fallback) => loaded ? (v || '') : fallback;
  const address = pick(c.address, CONTACT.address);
  const phone = pick(c.phone, CONTACT.phone);
  const email = pick(c.email, CONTACT.email);
  // Links are built here from the plain values (never trusted as-is), so a bad value can't become a script link.
  const digits = phone.replace(/[^\d+]/g, '');
  return {
    title: c.title || 'Contact us', intro: c.intro === undefined ? CONTACT.intro : c.intro,
    address, phone, email,
    phoneHref: digits.replace(/\D/g, '').length >= 7 ? 'tel:' + digits : null,
    emailHref: /^[^\s@<>"']+@[^\s@<>"']+$/.test(email) ? 'mailto:' + email : null
  };
}

function landingExamList(){
  if(state.landingExams){   // loaded from the server (may legitimately be empty if every exam is hidden)
    return state.landingExams.map(x => {
      const known = LANDING_EXAMS.find(k => k.label === x.short_label);
      return { label:x.short_label, short: known ? known.short : x.name, name:x.name, color:x.color, price:x.price_inr_paise,
               desc:x.description || '', minutes:x.duration_minutes, sets:x.set_count, perSet:x.question_count, pass:x.pass_pct,
               audience:x.audience };
    });
  }
  return LANDING_EXAMS.map(x => ({ label:x.label, short:x.short, name:x.name, color:x.color, price:null, desc:'' }));
}

// ---- Exam categories: keep a long catalogue easy to scan ----
// Matched first on the exam's short label, then on keywords in its name, so a new exam added in
// the admin panel lands in a sensible group without any code change (anything unmatched goes to "More").
const EXAM_CATEGORIES = [
  { id:'cloud',      label:'Cloud',               labels:['AZ','AWS','GCP','SAA','SAP','DVA','SOA','DOP','A104','A305','ACE','PCA','OCI'] },
  { id:'devops',     label:'DevOps & Containers', labels:['K8S','DEV','CKA','CKAD','CKS','TF'] },
  { id:'testing',    label:'Testing & QA',        labels:['QA','CTFL'] },
  { id:'security',   label:'Security',            labels:['SEC+','CYSA','PEN+','CC','CISP','CCSP','CISA','CISM','CRSC','GSEC','SCS','A500','S900'] },
  { id:'networking', label:'Networking & IT',     labels:['A+','NET+','CCNA','CCNP','RHSA','RHCE'] },
  { id:'data',       label:'Data & Analytics',    labels:['DEA','PDE','DBX','SNOW','P300'] },
  { id:'management', label:'IT Management',       labels:['ITIL','PMP','TOGF','CSA','SFDC'] },
  { id:'jee',        label:'JEE Main',            labels:['PHY','CHEM','MATH'] },
  { id:'viteee',     label:'VITEEE',              labels:['VIT'] },
  { id:'other',      label:'More',                labels:[] }
];
const CATEGORY_KEYWORDS = [
  ['jee', /\bjee\b|\bneet\b/i],
  ['viteee', /\bviteee\b/i],
  ['security', /security|cissp|\bceh\b|cyber/i],
  ['management', /\bitil\b|\bpmp\b|project management|scrum|prince2/i],
  ['testing', /testing|\bqa\b|istqb|selenium|tosca/i],
  ['networking', /network|\bccna\b|\bccnp\b|cisco|linux|red hat/i],
  ['data', /\bdata\b|analytics|power bi|snowflake|databricks/i],
  ['devops', /devops|kubernetes|docker|container|ci\/cd|terraform/i],
  ['cloud', /azure|\baws\b|google cloud|\bgcp\b|cloud/i]
];
function examCategoryId(label, name){
  const L = String(label || '').toUpperCase();
  const byLabel = EXAM_CATEGORIES.find(c => c.labels.includes(L));
  if(byLabel) return byLabel.id;
  const hit = CATEGORY_KEYWORDS.find(([, re]) => re.test(name || ''));
  return hit ? hit[0] : 'other';
}
function categoryLabel(id){ const c = EXAM_CATEGORIES.find(x => x.id === id); return c ? c.label : 'More'; }
// Engineering entrance exams (JEE Main, VITEEE) are for a different audience from the IT certifications,
// so the home page shows them in their own section.
const ENTRANCE_CATEGORIES = ['jee', 'viteee'];
function isJee(x){ return ENTRANCE_CATEGORIES.includes(examCategoryId(x.label || x.short_label, x.name)); }
function entranceLabel(list){
  return joinNames(EXAM_CATEGORIES.filter(c => ENTRANCE_CATEGORIES.includes(c.id) && list.some(x => isJee(x) && examCategoryId(x.label || x.short_label, x.name) === c.id)).map(c => c.label)) || 'JEE Main';
}
// Categories that actually have exams, in display order, with counts.
function categoriesIn(list, getLabel){
  return EXAM_CATEGORIES.map(c => ({ id:c.id, label:c.label,
    count: list.filter(x => examCategoryId(getLabel(x), x.name) === c.id).length })).filter(c => c.count > 0);
}
// A row of filter chips. `extra` adds a "Free" toggle chip when given.
function categoryChips(cats, total, active, onPick, extra){
  const row = el('div',{class:'cat-chips', role:'tablist', 'aria-label':'Filter exams by category'});
  function chip(id, text, count){
    const on = active === id;
    const b = el('button',{class:'cat-chip' + (on ? ' on' : ''), type:'button', role:'tab', 'aria-selected': on ? 'true' : 'false'},[
      text, count !== undefined ? el('span',{class:'cat-count'},[String(count)]) : null
    ]);
    b.addEventListener('click', ()=> onPick(id));
    return b;
  }
  row.appendChild(chip('all', 'All', total));
  if(extra && extra.mineCount) row.appendChild(chip('mine', 'My exams', extra.mineCount));
  cats.forEach(c => row.appendChild(chip(c.id, c.label, c.count)));
  // Only worth a chip when some exams are paid; with every exam free it would just repeat "All".
  if(extra && extra.freeCount && extra.freeCount < total) row.appendChild(chip('free', 'Free', extra.freeCount));
  return row;
}
// One shared sentence for the details every exam has in common, so the cards don't repeat it.
function commonExamFacts(list){
  const uniq = (k) => Array.from(new Set(list.map(x => x[k]).filter(v => v !== undefined && v !== null)));
  const sets = uniq('sets'), per = uniq('perSet'), mins = uniq('minutes'), pass = uniq('pass');
  const parts = [];
  if(sets.length === 1) parts.push(sets[0] + ' practice sets');
  if(per.length === 1) parts.push(per[0] + ' questions per set');
  if(mins.length === 1) parts.push(mins[0] + ' minutes per set');
  if(pass.length === 1) parts.push(pass[0] + '% to pass');
  return { text: parts.length ? 'Every exam: ' + parts.join(' · ') + '.' : '', pass: pass.length === 1 ? pass[0] : null,
           minutes: mins.length === 1 ? mins[0] : null };
}

// ---- Moving visuals: certification badges (our own badges, not the vendors' trademarked logos) ----
// Each exam keeps its own accent colour; CSS reads it from --c.
function safeColor(c){ return /^#[0-9a-fA-F]{3,8}$/.test(c || '') ? c : '#7c6cff'; }
function examBadge(x){
  return el('span',{class:'exam-chip-badge', style:`--c:${safeColor(x.color)}`},[x.label]);
}
function examListLabel(list){
  return 'Certifications you can practice: ' + list.map(x => x.name).join(', ');
}

// Landing hero photo: a student studying (AI-generated in Canva for CertBench, no real person).
// If the picture can't load, the exam-screen preview below takes its place.
function renderHeroPhoto(){
  const fig = el('div',{class:'hero-photo'});
  const img = el('img',{src:'/hero-student.jpg', alt:'A smiling student practising mock tests on a laptop', width:'1100', height:'888', decoding:'async', fetchpriority:'high'});
  img.addEventListener('error', () => fig.replaceWith(renderHeroMockup()));
  fig.appendChild(img);
  fig.appendChild(el('div',{class:'mock-float mock-float-score hero-photo-score', 'aria-hidden':'true'},[
    el('div',{class:'mini-ring'},[ el('span',{},['86%']) ]),
    el('div',{},[ el('div',{class:'mock-float-title'},['Sample result']), el('div',{class:'mock-float-sub'},['Set 1 · Pass']) ])
  ]));
  return fig;
}
// Landing hero: a faithful mini-preview of the real exam screen (sample question from the Azure bank).
function renderHeroMockup(){
  const f = landingFacts();
  const total = f.samePerSet && f.perSet ? f.perSet : 30;
  const stage = el('div',{class:'mock-stage', role:'img', 'aria-label':'Preview of the CertBench exam screen'});
  const win = el('div',{class:'mock-window', 'aria-hidden':'true'});
  win.appendChild(el('div',{class:'mock-chrome'},[
    el('span',{class:'mock-dot'}), el('span',{class:'mock-dot'}), el('span',{class:'mock-dot'}),
    el('span',{class:'mock-url'},['certbench · Azure Fundamentals — Set 1'])
  ]));
  const body = el('div',{class:'mock-body'});
  body.appendChild(el('div',{class:'mock-top'},[
    el('span',{class:'mock-q'},['Question 7 of ' + total]),
    el('span',{class:'mock-timer'},[el('i',{}), '42:18'])
  ]));
  body.appendChild(el('div',{class:'mock-progress'},[ el('span',{style:`width:${Math.round(7/total*100)}%`}) ]));
  body.appendChild(el('p',{class:'mock-text'},['What is the purpose of an Azure Resource Manager (ARM) template?']));
  [
    'Defining infrastructure in a JSON file for repeatable deployments',
    'Storing application secrets',
    'Hosting a virtual machine directly'
  ].forEach((t, i)=>{
    body.appendChild(el('div',{class:'mock-opt' + (i===0 ? ' on' : '')},[ el('b',{},[String.fromCharCode(65+i)]), el('span',{},[t]) ]));
  });
  const pal = el('div',{class:'mock-palette'});
  for(let i=0;i<Math.min(total,30);i++){
    pal.appendChild(el('span',{class: i===3 ? 's' : i<6 ? 'a' : i===6 ? 'c' : ''}));
  }
  body.appendChild(pal);
  win.appendChild(body);
  stage.appendChild(win);
  stage.appendChild(el('div',{class:'mock-float mock-float-score', 'aria-hidden':'true'},[
    el('div',{class:'mini-ring'},[ el('span',{},['86%']) ]),
    el('div',{},[ el('div',{class:'mock-float-title'},['Sample result']), el('div',{class:'mock-float-sub'},['Set 1 · Pass']) ])
  ]));
  stage.appendChild(el('div',{class:'mock-float mock-float-graded', 'aria-hidden':'true'},[
    el('span',{class:'mock-float-icon'},[icon(ICON_BOLT, 16)]), 'Graded the moment you submit'
  ]));
  return stage;
}

// Sign-in / sign-up side panel: the same badges as a smooth, endlessly looping ticker.
function renderExamMarquee(){
  const list = landingExamList();
  function group(hidden){
    const g = el('div',{class:'marquee-group'}, list.map(x =>
      el('div',{class:'marquee-chip'},[ examBadge(x), el('span',{},[x.short]) ])
    ));
    if(hidden) g.setAttribute('aria-hidden','true');   // the second copy only exists to make the loop seamless
    return g;
  }
  return el('div',{class:'auth-marquee', role:'img', 'aria-label': examListLabel(list)},[
    el('div',{class:'auth-marquee-track'},[ group(false), group(true) ])
  ]);
}
function priceLabel(paise){
  if(paise === null || paise === undefined) return '';
  return paise > 0 ? formatRupees(paise) : 'Free';
}
async function loadLandingExams(){
  const results = await Promise.allSettled([ api('/exams'), api('/settings/public'), api('/reviews/top') ]);
  let changed = false;
  if(results[0].status === 'fulfilled'){ state.landingExams = results[0].value.exams; changed = true; }
  if(results[1].status === 'fulfilled'){ state.siteSettings = results[1].value; changed = true; }
  if(results[2].status === 'fulfilled'){ state.topReviews = results[2].value; changed = true; }
  if(!changed) return;               // server unreachable: keep the built-in fallbacks
  if(state.screen === 'landing'){
    render();
  }else{
    // Sign-in / sign-up pages: swap just the side panel in place. A full re-render here would
    // wipe whatever the person has already typed into the form.
    const panel = document.querySelector('.auth-visual-col');
    if(panel) panel.replaceWith(renderAuthVisual());
  }
}

function renderLanding(){
  const wrap = el('div',{class:'landing-wrap'});

  // ---- dismissible promo bar (persisted per message, so a NEW message shows again) ----
  const promoText = promoMessage();
  if(promoText && safeGetLS('certbench-promo-dismissed') !== hashText(promoText)){
    const promo = el('div',{class:'promo-bar'},[ el('span',{},[promoText]) ]);
    const closeBtn = el('button',{class:'promo-close', type:'button', 'aria-label':'Dismiss'},['×']);
    closeBtn.addEventListener('click', ()=>{
      safeSetLS('certbench-promo-dismissed', hashText(promoText));
      render();
    });
    promo.appendChild(closeBtn);
    wrap.appendChild(promo);
  }

  // ---- header: brand | nav | sign-in / register ----
  const navExams = landingExamList();
  const ddTrigger = el('button',{class:'nav-link nav-dd-trigger', type:'button', 'aria-haspopup':'true', 'aria-expanded':'false'},[
    'Exams ', el('span',{class:'nav-caret'},['▾'])
  ]);
  const ddMenu = el('div',{class:'nav-dropdown-menu'});
  ddMenu.appendChild(el('div',{class:'nav-dd-title'},['Practice exams']));
  const ddCats = categoriesIn(navExams, x => x.label);
  ddCats.forEach(c=>{
    if(ddCats.length > 1) ddMenu.appendChild(el('div',{class:'nav-dd-group'},[c.label]));
    navExams.filter(x => examCategoryId(x.label, x.name) === c.id).forEach(x=>{
      ddMenu.appendChild(authLink('register','nav-dd-item',[
        examBadge(x),
        el('span',{class:'nav-dd-name'},[x.name]),
        el('span',{class:'nav-dd-price'},[priceLabel(x.price)])
      ]));
    });
  });
  if(!navExams.length) ddMenu.appendChild(el('div',{class:'nav-dd-foot'},['No certificates are available yet.']));
  ddMenu.appendChild(el('div',{class:'nav-dd-foot'},['Create a free account to get started']));
  const dd = el('div',{class:'nav-dropdown'},[ddTrigger, ddMenu]);
  // Picking an exam opens sign-up in a new tab; close the menu here so it isn't left hanging open.
  ddMenu.addEventListener('click', (e)=>{
    if(e.target.closest && e.target.closest('.nav-dd-item')){
      dd.classList.remove('open'); ddTrigger.setAttribute('aria-expanded','false');
    }
  });
  ddTrigger.addEventListener('click', ()=>{
    if(isNarrowScreen()){ scrollToId('exams'); return; }  // no room for a dropdown on phones
    const open = dd.classList.toggle('open');
    ddTrigger.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  function navButton(label, id){
    const b = el('button',{class:'nav-link', type:'button'},[label]);
    b.addEventListener('click', ()=> scrollToId(id));
    return b;
  }
  const nav = el('nav',{class:'landing-nav', 'aria-label':'Main'},[
    navButton('Home','top'), dd, navButton('Features','features'), navButton('How it works','how'), hasLandingReviews() ? navButton('Reviews','reviews') : null, navButton('About Us','about'), contactShown() ? navButton('Contact','contact') : null
  ]);

  const headerActions = el('div',{class:'landing-header-actions'},[
    authLink('login','pill-btn pill-signin',['Log In']),
    authLink('register','pill-btn pill-register',[navExams.length && navExams.every(x => x.price === 0) ? 'Sign Up Free' : 'Sign Up'])
  ]);
  const header = el('div',{class:'landing-header'},[
    brandLogo(),
    nav,
    headerActions
  ]);
  wrap.appendChild(header);

  // ---- hero ----
  const facts = landingFacts();
  const hero = el('section',{class:'landing-hero'});
  hero.appendChild(el('div',{class:'hero-bg', 'aria-hidden':'true'},[ el('div',{class:'hero-grid'}), el('div',{class:'hero-glow g1'}), el('div',{class:'hero-glow g2'}) ]));
  const heroInner = el('div',{class:'hero-inner'});
  const allFreeNow = navExams.length > 0 && navExams.every(x => x.price === 0);
  const heroHasIt = navExams.some(x => audienceOf(x) === 'professional');
  const heroHasStudent = navExams.some(x => audienceOf(x) === 'student');
  const heroEntrance = entranceLabel(navExams.filter(isJee));
  const heroCopy = el('div',{class:'hero-copy'},[
    el('div',{class:'hero-badge'},[ el('span',{class:'hero-badge-bolt'},[icon(ICON_BOLT, 14)]), allFreeNow ? 'Free mock tests & exam practice platform' : 'Mock tests & exam practice platform' ]),
    el('h1',{class:'hero-title'},
      heroHasIt && heroHasStudent ? [ 'Prepare for IT Certifications ', el('span',{class:'hero-highlight'},['& ' + heroEntrance]), ' with Confidence' ]
      : heroHasStudent ? [ 'Prepare for ', el('span',{class:'hero-highlight'},[heroEntrance]), ' with Confidence' ]
      : [ 'Prepare for ', el('span',{class:'hero-highlight'},['IT Certifications']), ' with Confidence' ]),
    el('p',{class:'hero-sub'},[ 'Practice real exam-style questions, track your progress, and boost your chances of success, all in one place.' ])
  ]);
  const heroCtas = el('div',{class:'hero-ctas'});
  heroCtas.appendChild(authLink('register', 'btn btn-primary hero-btn', [allFreeNow ? 'Start Free Mock Test' : 'Start a Mock Test', icon(ICON_ARROW, 18)]));
  const exploreBtn = el('button',{class:'btn btn-ghost hero-btn', type:'button'},['Explore Exams']);
  exploreBtn.addEventListener('click', ()=> scrollToId('featured-exams'));
  heroCtas.appendChild(exploreBtn);
  heroCopy.appendChild(heroCtas);
  heroCopy.appendChild(el('ul',{class:'hero-ticks'},[
    allFreeNow ? '100% Free Practice' : null, 'Real Exam Pattern', 'Instant Results', 'Progress Tracking'
  ].filter(Boolean).map(t => el('li',{},[ icon(ICON_CHECK, 15), t ]))));
  heroInner.appendChild(heroCopy);
  heroInner.appendChild(el('div',{class:'hero-visual'},[
    el('div',{class:'hero-script', 'aria-hidden':'true'},['Practice', el('br'), 'Learn', el('br'), 'Improve', el('br'), 'Succeed']),
    renderHeroPhoto()
  ]));
  hero.appendChild(heroInner);
  wrap.appendChild(hero);

  // ---- stats card (overlaps the bottom of the hero): every number is real ----
  // Learners comes from the server (actual accounts, rounded down; hidden below 50).
  function stat(ic, v, label){
    return el('div',{class:'stat'},[ el('span',{class:'stat-icon'},[icon(ic, 26)]), el('div',{},[ el('b',{},[String(v)]), el('span',{},[label]) ]) ]);
  }
  const learners = state.siteSettings && state.siteSettings.learners;
  const itCount = navExams.filter(x => audienceOf(x) === 'professional').length;
  const entranceExams = navExams.filter(isJee);
  const statItems = [
    learners ? stat(ICON_USERS, learners.toLocaleString('en-IN') + '+', 'Registered learners')
      : allFreeNow ? stat(ICON_USERS, '100%', 'Free, no payment needed') : null,
    facts.totalQ >= 100 ? stat(ICON_LIST, (Math.floor(facts.totalQ / 100) * 100).toLocaleString('en-IN') + '+', 'Practice questions') : null,
    itCount ? stat(ICON_TROPHY, itCount, itCount === 1 ? 'IT certification exam' : 'IT certification exams') : null,
    entranceExams.length ? stat(ICON_CAP, entranceLabel(entranceExams), 'Complete preparation') : null,
    stat(ICON_BARS, 'Track progress', '& improve faster')
  ].filter(Boolean);
  wrap.appendChild(el('section',{class:'stats-strip', style:'--n:' + statItems.length}, statItems));

  // ---- featured exam groups: one card per area, each jumps to that part of the exam list ----
  function featured(ic, tone, title, sub, go){
    const b = el('button',{class:'featured-card', type:'button', style:'--tone:' + tone},[
      el('span',{class:'featured-icon'},[icon(ic, 24)]),
      el('span',{class:'featured-text'},[ el('b',{},[title]), el('span',{},[sub]) ]),
      el('span',{class:'featured-go'},[icon(ICON_ARROW, 14)])
    ]);
    b.addEventListener('click', go);
    return b;
  }
  function showCat(cat){
    return () => {
      state.landingCat = cat; state.landingShowAll = false; state.landingQuery = '';
      if(state.landingAudience === 'student') state.landingAudience = 'all';
      render(); setTimeout(() => scrollToId('exams'), 30);
    };
  }
  const itList = navExams.filter(x => audienceOf(x) === 'professional');
  const inCats = (ids) => itList.filter(x => ids.includes(examCategoryId(x.label, x.name)));
  const sample = (list, n) => list.slice(0, n).map(x => x.label).join(', ');
  const testing = inCats(['testing']);
  const secNet = inCats(['security', 'networking']);
  const featCards = [
    itList.length ? featured(ICON_CODE, '#2f6bff', 'IT Certifications', sample(itList, 3) + (itList.length > 3 ? ' and more' : ''), showCat('all')) : null,
    entranceExams.length ? featured(ICON_LAYERS, '#7c4dff', entranceLabel(entranceExams), 'Engineering entrance exam', () => {
      if(state.landingAudience === 'professional') state.landingAudience = 'all';
      render(); setTimeout(() => scrollToId('jee'), 30);
    }) : null,
    testing.length ? featured(ICON_SHIELD, '#16a36a', 'Software Testing', 'QA, test automation & more', showCat('testing')) : null,
    secNet.length ? featured(ICON_GEAR, '#f06a1d', 'Other IT Exams', 'Networking, security & more', showCat(secNet.some(x => examCategoryId(x.label, x.name) === 'security') ? 'security' : 'networking')) : null
  ].filter(Boolean);
  if(featCards.length){
    const viewAll = el('button',{class:'featured-all', type:'button'},['View all exams ', icon(ICON_ARROW, 14)]);
    viewAll.addEventListener('click', () => {
      state.landingCat = 'all'; state.landingShowAll = true; state.landingQuery = ''; state.landingAudience = 'all';
      render(); setTimeout(() => scrollToId('exams'), 30);
    });
    wrap.appendChild(el('section',{class:'landing-section featured-sec', id:'featured-exams'},[
      el('div',{class:'featured-head'},[ el('h2',{class:'featured-title'},['Featured Exams']), viewAll ]),
      el('div',{class:'featured-grid', style:'--n:' + featCards.length}, featCards)
    ]));
  }

  // ---- exams: real exams, real prices ----
  // IT certifications get category tabs, a search box and a short "featured" list; Students' exams
  // (JEE, VITEEE) have their own section. Visitors can show just one group with the switch below.
  const itExams = navExams.filter(x => audienceOf(x) === 'professional');
  const jeeExams = navExams.filter(x => audienceOf(x) === 'student');
  const both = itExams.length && jeeExams.length;
  if(!both) state.landingAudience = 'all';
  else if(state.landingAudience === undefined) state.landingAudience = safeGetLS('certbench-audience') || 'all';
  if(state.landingAudience !== 'all' && !ACCOUNT_TYPES[state.landingAudience]) state.landingAudience = 'all';
  const FEATURED = 6;

  function landingCard(x, commonPass){
    const showPass = x.pass && x.pass !== commonPass;
    const card = authLink('register','exam-card',[
      el('div',{class:'exam-card-top'},[
        el('span',{class:'exam-card-badge', style:`--c:${safeColor(x.color)}`},[x.label]),
        x.price !== null ? el('span',{class:'exam-card-price' + (x.price === 0 ? ' free' : '')},[priceLabel(x.price)]) : null
      ]),
      el('h3',{},[x.name]),
      x.desc ? el('p',{},[x.desc]) : null,
      showPass ? el('div',{class:'exam-card-meta'},[ el('span',{},[x.pass + '% to pass']) ]) : null,
      el('span',{class:'exam-card-cta'},['Start practicing', icon(ICON_ARROW, 16)])
    ]);
    card.style.setProperty('--c', safeColor(x.color));
    return card;
  }

  // "Show exams for: Everyone / IT Professionals / Students". The choice is remembered and pre-selects
  // the account type on the sign-up form.
  let audienceBar = null;
  if(both){
    audienceBar = el('div',{class:'audience-switch', role:'radiogroup', 'aria-label':'Show exams for'},[ el('span',{class:'audience-switch-label'},['Show exams for']) ]);
    [['all','Everyone'], ['professional', ACCOUNT_TYPES.professional.plural], ['student', ACCOUNT_TYPES.student.plural]].forEach(([id, label]) => {
      const b = el('button',{class:'audience-opt' + (state.landingAudience === id ? ' on' : ''), type:'button', role:'radio', 'aria-checked': String(state.landingAudience === id)},[label]);
      b.addEventListener('click', () => {
        state.landingAudience = id;
        if(id === 'all') safeRemoveLS('certbench-audience'); else safeSetLS('certbench-audience', id);
        render();
        scrollToId('audience');
      });
      audienceBar.appendChild(b);
    });
  }
  const showIt = state.landingAudience !== 'student';
  const showStudent = state.landingAudience !== 'professional';
  if(audienceBar) wrap.appendChild(el('div',{class:'audience-bar-wrap', id:'audience'},[audienceBar]));

  const itFacts = commonExamFacts(itExams);
  const examsSec = el('section',{class:'landing-section', id:'exams'},[
    el('div',{class:'section-head'},[
      el('span',{class:'eyebrow'},['Certifications']),
      el('h2',{class:'section-title'},['Pick the exam you’re preparing for']),
      el('p',{class:'section-sub'},['Each track has its own question bank, split into practice sets' + (setsAllOpen() ? ' you can take in any order. ' : ' you unlock one after another. ') + itFacts.text])
    ])
  ]);

  const itCats = categoriesIn(itExams, x => x.label);
  const freeCount = itExams.filter(x => x.price === 0).length;
  const toolbar = el('div',{class:'exam-toolbar'});
  const chipsHolder = el('div',{});
  const landingSearch = el('div',{class:'search-wrap exam-search'},[ el('span',{class:'search-icon'},[icon(ICON_SEARCH, 18)]) ]);
  const landingInput = el('input',{ type:'search', class:'search-input', placeholder:'Search exams, e.g. AWS, ISTQB, PMP…',
    'aria-label':'Search exams', value: state.landingQuery || '' });
  landingSearch.appendChild(landingInput);
  toolbar.appendChild(chipsHolder);
  toolbar.appendChild(landingSearch);
  if(itExams.length > FEATURED) examsSec.appendChild(toolbar);

  const examGrid = el('div',{class:'exam-grid'});
  const moreHolder = el('div',{class:'exam-more'});
  examsSec.appendChild(examGrid);
  examsSec.appendChild(moreHolder);

  function drawLandingExams(){
    chipsHolder.innerHTML = '';
    chipsHolder.appendChild(categoryChips(itCats, itExams.length, state.landingCat, (id)=>{
      state.landingCat = id; state.landingShowAll = false; drawLandingExams();
    }, { freeCount }));

    const q = (state.landingQuery || '').trim().toLowerCase();
    let list = itExams;
    if(state.landingCat === 'free') list = list.filter(x => x.price === 0);
    else if(state.landingCat !== 'all') list = list.filter(x => examCategoryId(x.label, x.name) === state.landingCat);
    if(q) list = list.filter(x => (x.name + ' ' + x.label + ' ' + x.desc + ' ' + categoryLabel(examCategoryId(x.label, x.name))).toLowerCase().includes(q));

    const browsing = state.landingCat === 'all' && !q;
    const shown = browsing && !state.landingShowAll ? list.slice(0, FEATURED) : list;

    examGrid.innerHTML = '';
    shown.forEach(x => examGrid.appendChild(landingCard(x, itFacts.pass)));
    if(!itExams.length) examGrid.appendChild(el('p',{class:'no-results'},['New exams are coming soon.']));
    else if(!list.length) examGrid.appendChild(el('p',{class:'no-results'},[q ? `No exams match "${state.landingQuery}".` : 'No exams in this category yet.']));

    moreHolder.innerHTML = '';
    if(browsing && list.length > FEATURED){
      const btn = el('button',{class:'btn btn-ghost exam-more-btn', type:'button'},[
        state.landingShowAll ? 'Show fewer' : 'View all ' + list.length + ' certifications'
      ]);
      btn.addEventListener('click', ()=>{
        const wasAll = state.landingShowAll;
        state.landingShowAll = !wasAll; drawLandingExams();
        if(wasAll) scrollToId('exams');
      });
      moreHolder.appendChild(btn);
    }
  }
  landingInput.addEventListener('input', function(){
    state.landingQuery = this.value;
    if(this.value.trim()) state.landingCat = 'all';   // search across every category
    drawLandingExams();
  });
  drawLandingExams();
  if(showIt) wrap.appendChild(examsSec);

  // ---- Engineering entrance (JEE Main, VITEEE): a different audience, so it gets its own short section ----
  if(jeeExams.length && showStudent){
    const jeeFacts = commonExamFacts(jeeExams);
    const allFree = jeeExams.every(x => x.price === 0);
    const entrance = entranceLabel(jeeExams);
    const jeeSec = el('section',{class:'landing-section', id:'jee'},[
      el('div',{class:'section-head'},[
        el('span',{class:'eyebrow'},['For students']),
        el('h2',{class:'section-title'},[(allFree ? 'Free ' : '') + entrance + ' practice']),
        el('p',{class:'section-sub'},['Original ' + entrance + '-style questions, weighted to the chapters asked most often. ' + jeeFacts.text])
      ])
    ]);
    const jeeGrid = el('div',{class:'exam-grid'});
    jeeExams.forEach(x => jeeGrid.appendChild(landingCard(x, jeeFacts.pass)));
    jeeSec.appendChild(jeeGrid);
    wrap.appendChild(jeeSec);
  }

  // ---- features bento: every statement here is true of the actual app ----
  function feature(ic, title, text, cls){
    return el('div',{class:'feature' + (cls ? ' ' + cls : '')},[
      el('div',{class:'feature-icon'},[icon(ic, 20)]),
      el('h3',{},[title]),
      el('p',{},[text])
    ]);
  }
  wrap.appendChild(el('section',{class:'landing-section', id:'features'},[
    el('div',{class:'section-head'},[
      el('span',{class:'eyebrow'},['Why CertBench']),
      el('h2',{class:'section-title'},['Built to feel like exam day']),
      el('p',{class:'section-sub'},['A focused practice environment that shows you exactly where you stand.'])
    ]),
    el('div',{class:'bento'},[
      // Unlocking, grading and My results are covered by "How it works", and original questions by About Us.
      feature(ICON_CLOCK, 'A real countdown', 'Every set runs against the clock and is submitted automatically when time runs out. VITEEE times each section on its own, like the real exam.'),
      feature(ICON_GRID, 'Question palette', 'Jump to any question and see at a glance what you have answered, skipped or not yet visited.'),
      navExams.length && navExams.every(x => x.price === 0)
        ? feature(ICON_CHECK, 'Free to practise', 'Every exam is free right now. No card, no subscription: sign up and start a set.')
        : feature(ICON_CART, 'Pay per test, or get a pass', 'Buy just the certificates you need, or take a pass for unlimited tests. Pay once, no auto-renewal.'),
      feature(ICON_PHONE_APP, 'Practice anywhere', 'Works on your phone and can be installed like an app from your browser.')
    ])
  ]));

  // ---- pricing (hidden while every certificate is free) ----
  const landingPlans = renderPlans();
  landingPlans.classList.add('landing-section');
  wrap.appendChild(landingPlans);

  // ---- how it works: four steps with icons ----
  function howStep(ic, title, text){
    return el('div',{class:'how-step'},[
      el('span',{class:'how-icon'},[icon(ic, 24)]),
      el('div',{},[ el('h3',{},[title]), el('p',{},[text]) ])
    ]);
  }
  const howArrow = () => el('span',{class:'how-arrow', 'aria-hidden':'true'},[icon(ICON_ARROW, 20)]);
  wrap.appendChild(el('section',{class:'landing-section', id:'how'},[
    el('div',{class:'how-card'},[
      el('h2',{class:'how-title'},['How ', el('span',{},['CertBench']), ' Works?']),
      el('div',{class:'how-grid'},[
        howStep(ICON_USER_PLUS, allFreeNow ? 'Create a free account' : 'Create an account', 'Sign up in seconds'),
        howArrow(),
        howStep(ICON_CLIPBOARD, 'Choose your exam', 'Select your preferred test'),
        howArrow(),
        howStep(ICON_PLAY, 'Take mock tests', 'Timed sets in the real exam pattern'),
        howArrow(),
        howStep(ICON_BARS, 'Track & improve', 'Instant results and every attempt saved')
      ])
    ])
  ]));

  // ---- ratings & reviews (top 5 approved 4-5 star reviews, moderated in the admin panel) ----
  const reviewsSec = renderLandingReviews();
  if(reviewsSec) wrap.appendChild(reviewsSec);

  // ---- about + contact us (both edited in the admin panel under Site settings) ----
  const ci = contactInfo();
  wrap.appendChild(el('section',{class:'landing-section', id:'about'},[
    el('div',{class:'about-wrap' + (contactShown() ? '' : ' about-wrap-solo')},[
      el('div',{class:'about-main'},[
        el('div',{class:'section-head'},[
          el('span',{class:'eyebrow'},['About Us']),
          el('h2',{class:'section-title'},['About CertBench'])
        ]),
        el('div',{class:'about-copy'}, aboutParagraphs().map(t => el('p',{},[t]))),
        renderAboutPhotos()
      ]),
      // Shown or hidden (as a whole, or detail by detail) in the admin panel under Site settings.
      contactShown() ? el('aside',{class:'contact-panel', id:'contact', 'aria-labelledby':'contact-title'},[
        el('h3',{class:'contact-panel-title', id:'contact-title'},[ci.title]),
        ci.intro ? el('p',{class:'contact-panel-intro'},[ci.intro]) : null,
        ci.address || ci.phone || ci.email ? el('div',{class:'contact-list'},[
          ci.address ? contactCard(ICON_PIN,   'Address',        el('p',{},[ci.address])) : null,
          ci.phone ? contactCard(ICON_PHONE, 'Phone',          ci.phoneHref ? el('a',{href:ci.phoneHref},[ci.phone]) : el('p',{},[ci.phone])) : null,
          ci.email ? contactCard(ICON_MAIL,  'E-mail Address', ci.emailHref ? el('a',{href:ci.emailHref},[ci.email]) : el('p',{},[ci.email])) : null
        ]) : null
      ]) : null
    ])
  ]));

  // ---- CTA band ----
  wrap.appendChild(el('section',{class:'cta-band-wrap'},[
    el('div',{class:'cta-band'},[
      el('div',{},[
        el('h2',{},['Ready to find out where you stand?']),
        el('p',{},['Create a free account and start your first practice set in minutes.'])
      ]),
      authLink('register','btn btn-light hero-btn',['Create free account', icon(ICON_ARROW, 18)])
    ])
  ]));

  // ---- footer ----
  function footLink(label, id){
    const b = el('button',{class:'foot-link', type:'button'},[label]);
    b.addEventListener('click', ()=> scrollToId(id));
    return b;
  }
  wrap.appendChild(el('footer',{class:'site-foot'},[
    el('div',{class:'site-foot-inner'},[
      el('div',{class:'site-foot-brand'},[
        brandLogo(),
        el('p',{},['Timed mock exams for IT certifications. Practice, review, and walk in ready.'])
      ]),
      el('div',{class:'site-foot-links'},[
        footLink('Exams','exams'), footLink('Features','features'), footLink('How it works','how'),
        hasLandingReviews() ? footLink('Reviews','reviews') : null, footLink('About Us','about'), contactShown() ? footLink('Contact','contact') : null,
        authLink('login','foot-link',['Sign in'])
      ])
    ]),
    el('div',{class:'site-foot-legal'},['© ' + new Date().getFullYear() + ' CertBench. Practice mock exams. Not affiliated with Microsoft, AWS, Google, or the Cloud Native Computing Foundation.'])
  ]));

  return wrap;
}

function renderAuthVisual(){
  const panel = el('div',{class:'auth-visual-col'});
  panel.appendChild(el('div',{class:'auth-visual-brand'},[
    brandMark(), brandWord()
  ]));
  panel.appendChild(el('div',{class:'auth-visual-glow', 'aria-hidden':'true'}));
  panel.appendChild(el('div',{class:'auth-visual-tagline'},['Practice mock exams. ', el('span',{},['Walk in ready.'])]));
  panel.appendChild(el('div',{class:'auth-visual-features'},[
    landingFacts().n ? el('div',{},[plural(landingFacts().n, 'exam') + ' to practice']) : null,
    el('div',{},[landingFacts().setCount + ' fresh practice sets per exam']),
    el('div',{},['Timed, server-graded results'])
  ]));
  panel.appendChild(renderExamMarquee());
  return panel;
}

function renderLogin(){
  const wrap = el('div',{class:'login-wrap'});
  const formCol = el('div',{class:'auth-form-col'});
  const card = el('div',{class:'login-card'},[
    el('div',{class:'login-eyebrow'},['Sign in']),
    el('h1',{},['Welcome to CertBench']),
    el('p',{class:'sub'},['Practice timed mock exams for cloud and platform certifications. Sign in to begin.']),
  ]);

  const form = el('div',{});
  const userField = el('div',{class:'field'},[ el('label',{for:'login-email'},['Email address']), el('input',{id:'login-email', autocomplete:'email', type:'email', autocapitalize:'none', spellcheck:'false'}) ]);
  const passField = el('div',{class:'field'},[ el('label',{for:'password'},['Password']), pwToggle(el('input',{id:'password', autocomplete:'current-password', type:'password'})) ]);
  const noticeDiv = state.loginNotice ? el('div',{class:'login-notice'},[state.loginNotice]) : null;
  const errorDiv = el('div',{class:'login-error'},[state.loginError]);
  const submitBtn = el('button',{class:'btn btn-primary', type:'button'},[state.busy ? 'Signing in…' : 'Sign in']);
  if(state.busy) submitBtn.setAttribute('disabled','disabled');

  form.appendChild(userField);
  form.appendChild(passField);
  if(noticeDiv) form.appendChild(noticeDiv);
  form.appendChild(errorDiv);
  form.appendChild(submitBtn);

  async function attemptLogin(){
    if(state.busy) return;
    const u = document.getElementById('login-email').value.trim();
    const p = document.getElementById('password').value;
    if(!u || !p){ state.loginError = 'Enter your email and password.'; render(); return; }
    state.busy = true; state.loginError = ''; state.loginNotice = ''; render();
    try{
      const data = await api('/auth/login', { method:'POST', body:{ email:u, password:p } });
      await finishSignIn(data);
    }catch(err){
      state.busy = false;
      state.loginError = err.message || 'Sign in failed.';
      render();
    }
  }

  submitBtn.addEventListener('click', attemptLogin);
  [userField, passField].forEach(f=>{
    f.querySelector('input').addEventListener('keydown', e=>{ if(e.key==='Enter') attemptLogin(); });
  });

  card.appendChild(form);

  const forgotRow = el('p',{class:'auth-switch'},[]);
  const forgotLink = el('button',{class:'link-btn', type:'button'},['Forgot password?']);
  forgotLink.addEventListener('click', ()=>{ state.forgotError=''; state.forgotNotice=''; state.screen='forgot'; render(); });
  forgotRow.appendChild(forgotLink);
  card.appendChild(forgotRow);

  const switchRow = el('p',{class:'auth-switch'},['New here? ']);
  const switchLink = el('button',{class:'link-btn', type:'button'},['Create an account']);
  switchLink.addEventListener('click', ()=>{ state.registerError=''; state.loginError=''; state.screen='register'; render(); });
  switchRow.appendChild(switchLink);
  card.appendChild(switchRow);

  formCol.appendChild(card);
  wrap.appendChild(formCol);
  wrap.appendChild(renderAuthVisual());
  return wrap;
}

// ---- Registration rules: mirror src/validation.js (the server re-checks everything). ----
const REG_RULES = (function(){
  const EMAIL_RE = /^[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;
  const NAME_RE = /^[a-zA-Z]+(?:(?:[ '-]|\. ?)[a-zA-Z]+)*\.?$/;
  const cleanName = (v) => v.trim().replace(/\s+/g, ' ');
  const cleanMobile = (v) => {
    let d = v.replace(/\D/g, '');
    if(d.length === 12 && d.startsWith('91')) d = d.slice(2);
    else if(d.length === 11 && d.startsWith('0')) d = d.slice(1);
    return d;
  };
  const pwChecks = [
    { id:'len',   label:'8-64 characters',            test:(p)=>p.length >= 8 && p.length <= 64 },
    { id:'upper', label:'An uppercase letter',        test:(p)=>/[A-Z]/.test(p) },
    { id:'lower', label:'A lowercase letter',         test:(p)=>/[a-z]/.test(p) },
    { id:'digit', label:'A number',                   test:(p)=>/[0-9]/.test(p) },
    { id:'special', label:'A special character (e.g. @ # $ !)', test:(p)=>/[^a-zA-Z0-9\s]/.test(p) },
    { id:'space', label:'No spaces',                  test:(p)=>p.length > 0 && !/\s/.test(p) }
  ];
  return {
    pwChecks, cleanName, cleanMobile,
    name(v){
      const n = cleanName(v);
      if(!n) return 'Enter your full name.';
      if(n.length < 2 || n.length > 80) return 'Name must be 2-80 characters.';
      if(!NAME_RE.test(n) || n.replace(/[^a-zA-Z]/g, '').length < 2) return 'Name can only contain letters, spaces, hyphens, apostrophes and dots.';
      return null;
    },
    email(v){
      const e = v.trim();
      if(!e) return 'Enter your email address.';
      if(e.length > 254 || e.split('@')[0].length > 64 || !EMAIL_RE.test(e)) return 'Enter a valid email address.';
      return null;
    },
    mobile(v){
      if(!v.trim()) return 'Enter your mobile number.';
      if(!/^\+?[\d ]+$/.test(v.trim())) return 'Mobile number can only contain digits.';
      const d = cleanMobile(v);
      if(d.length !== 10) return 'Mobile number must be exactly 10 digits.';
      if(!/^[6-9]/.test(d)) return 'Enter a valid Indian mobile number (must start with 6, 7, 8, or 9).';
      if(/^(\d)\1{9}$/.test(d)) return 'Enter a real mobile number.';
      return null;
    },
    password(p){
      if(!p) return 'Choose a password.';
      if(p.length < 8) return 'Password must be at least 8 characters.';
      if(p.length > 64) return 'Password must be at most 64 characters.';
      if(/\s/.test(p)) return 'Password cannot contain spaces.';
      if(!/[a-z]/.test(p) || !/[A-Z]/.test(p) || !/[0-9]/.test(p) || !/[^a-zA-Z0-9]/.test(p)) return 'Password must include an uppercase letter, a lowercase letter, a number and a special character.';
      return null;
    }
  };
})();

function renderRegister(){
  const wrap = el('div',{class:'login-wrap'});
  const formCol = el('div',{class:'auth-form-col'});
  const card = el('div',{class:'login-card'},[
    el('div',{class:'login-eyebrow'},['Create account · Step 1 of 2']),
    el('h1',{},['Register for CertBench']),
    el('p',{class:'sub'},["Next, we’ll send a code to your email and mobile to confirm they’re yours."]),
  ]);

  // Typed values and per-field errors live in state so a re-render (e.g. after a server error)
  // never wipes what the user entered. Passwords are kept only in memory, never stored.
  if(!state.regDraft) state.regDraft = { values:{}, errors:{}, touched:{} };
  const draft = state.regDraft;

  const FIELDS = [
    { key:'name',     id:'reg-name',     label:'Full name',           type:'text',     auto:'name',         max:'80',  hint:'Letters, spaces, hyphens, apostrophes and dots.' },
    { key:'email',    id:'reg-email',    label:'Email address',       type:'email',    auto:'email',        max:'254' },
    { key:'mobile',   id:'reg-mobile',   label:'Mobile number (10 digits)', type:'tel', auto:'tel',         max:'10',  hint:'Indian mobile number starting with 6, 7, 8 or 9.' },
    { key:'password', id:'reg-password', label:'Choose a password',   type:'password', auto:'new-password', max:'64' },
    { key:'confirm',  id:'reg-confirm',  label:'Confirm password',    type:'password', auto:'new-password', max:'64' }
  ];

  const form = el('form',{novalidate:'novalidate'});
  const inputs = {}, errEls = {};

  // Student or IT Professional: decides which certificates the account sees. Pre-selected from the
  // home page's "Show exams for" switch when the visitor used it.
  if(!draft.values.accountType && ACCOUNT_TYPES[safeGetLS('certbench-audience')]) draft.values.accountType = safeGetLS('certbench-audience');
  const typeErr = el('div',{class:'field-error', id:'reg-type-error', role:'alert'},[]);
  const typeOpts = Object.keys(ACCOUNT_TYPES).map(t => {
    const b = el('button',{class:'type-option', type:'button', role:'radio', 'data-type':t, 'aria-checked': String(draft.values.accountType === t)},[
      el('strong',{},[ACCOUNT_TYPES[t].label]), el('span',{},[ACCOUNT_TYPES[t].sub])
    ]);
    b.addEventListener('click', ()=>{
      draft.values.accountType = t;
      typeOpts.forEach(o => o.setAttribute('aria-checked', String(o.getAttribute('data-type') === t)));
      showTypeError(null);
    });
    return b;
  });
  const typeField = el('div',{class:'field', 'data-field':'accountType'},[
    el('div',{class:'field-label', id:'reg-type-label'},['I am a']),
    el('div',{class:'type-options', role:'radiogroup', 'aria-labelledby':'reg-type-label', 'aria-describedby':'reg-type-error'}, typeOpts),
    typeErr
  ]);
  function showTypeError(msg){
    draft.errors.accountType = msg || '';
    typeErr.textContent = msg || '';
    typeField.classList.toggle('has-error', !!msg);
  }
  form.appendChild(typeField);
  if(draft.errors.accountType) showTypeError(draft.errors.accountType);

  FIELDS.forEach(f=>{
    const errId = f.id + '-error', hintId = f.id + '-hint';
    const input = el('input',{id:f.id, name:f.key, type:f.type, autocomplete:f.auto, maxlength:f.max,
      'aria-describedby': (f.hint ? hintId + ' ' : '') + errId});
    input.value = draft.values[f.key] || '';
    const errEl = el('div',{class:'field-error', id:errId, role:'alert'},[]);
    inputs[f.key] = input; errEls[f.key] = errEl;
    form.appendChild(el('div',{class:'field', 'data-field':f.key},[
      el('label',{for:f.id},[f.label]), f.type === 'password' ? pwToggle(input) : input,
      f.hint ? el('div',{class:'field-hint', id:hintId},[f.hint]) : null,
      f.key === 'password' ? pwChecklist() : null,
      errEl
    ]));
  });

  function pwChecklist(){
    return el('ul',{class:'pw-checklist', id:'reg-password-checklist', 'aria-label':'Password requirements'},
      REG_RULES.pwChecks.map(c=>el('li',{'data-check':c.id},[c.label])));
  }
  function updateChecklist(){
    const p = inputs.password.value;
    REG_RULES.pwChecks.forEach(c=>{
      const li = form.querySelector('.pw-checklist li[data-check="' + c.id + '"]');
      if(li) li.classList.toggle('ok', c.test(p));
    });
  }

  // Restrict the mobile field to digits only, capped at 10, as the user types.
  inputs.mobile.setAttribute('inputmode', 'numeric');

  function validateField(key){
    const v = inputs[key].value;
    switch(key){
      case 'name': return REG_RULES.name(v);
      case 'email': return REG_RULES.email(v);
      case 'mobile': return REG_RULES.mobile(v);
      case 'password': return REG_RULES.password(v);
      case 'confirm':
        if(!v) return 'Confirm your password.';
        return v === inputs.password.value ? null : 'Passwords do not match.';
    }
    return null;
  }
  function showError(key, msg){
    draft.errors[key] = msg || '';
    errEls[key].textContent = msg || '';
    inputs[key].setAttribute('aria-invalid', msg ? 'true' : 'false');
    inputs[key].closest('.field').classList.toggle('has-error', !!msg);
  }

  FIELDS.forEach(f=>{
    const input = inputs[f.key];
    input.addEventListener('input', ()=>{
      if(f.key === 'mobile') input.value = input.value.replace(/\D/g, '').slice(0, 10);
      draft.values[f.key] = input.value;
      if(f.key === 'password') updateChecklist();
      // Once a field has been left, re-check it live so the error clears as soon as it's fixed.
      if(draft.touched[f.key]) showError(f.key, validateField(f.key));
      if(f.key === 'password' && draft.touched.confirm) showError('confirm', validateField('confirm'));
    });
    input.addEventListener('blur', ()=>{
      if(!input.value && !draft.touched[f.key]) return; // don't nag on an untouched empty field
      draft.touched[f.key] = true;
      showError(f.key, validateField(f.key));
    });
    // Restore errors from the previous render.
    if(draft.errors[f.key]) showError(f.key, draft.errors[f.key]);
  });
  updateChecklist();

  const errorDiv = el('div',{class:'login-error', id:'reg-form-error', role:'alert'},[state.registerError]);
  form.appendChild(errorDiv);
  const submitBtn = el('button',{class:'btn btn-primary', type:'submit'},[state.busy ? 'Sending codes…' : 'Continue']);
  if(state.busy) submitBtn.setAttribute('disabled','disabled');
  form.appendChild(submitBtn);

  form.addEventListener('submit', async (ev)=>{
    ev.preventDefault();
    if(state.busy) return;
    let firstBad = null;
    FIELDS.forEach(f=>{
      draft.touched[f.key] = true;
      const msg = validateField(f.key);
      showError(f.key, msg);
      if(msg && !firstBad) firstBad = f.key;
    });
    if(!draft.values.accountType){
      showTypeError('Choose Student or IT Professional.');
      if(!firstBad) firstBad = 'accountType';
    }
    if(firstBad){
      state.registerError = 'Please fix the highlighted fields.';
      errorDiv.textContent = state.registerError;
      (firstBad === 'accountType' ? typeOpts[0] : inputs[firstBad]).focus();
      return;
    }
    const body = {
      name: REG_RULES.cleanName(inputs.name.value),
      email: inputs.email.value.trim(),
      mobile: REG_RULES.cleanMobile(inputs.mobile.value),
      password: inputs.password.value,
      accountType: draft.values.accountType
    };

    state.busy = true; state.registerError=''; render();
    try{
      const data = await api('/auth/register', { method:'POST', body });
      state.busy = false;
      state.registerError = '';
      const now = Date.now();
      state.regVerify = {
        id: data.registrationId, emailMasked: data.emailMasked, mobileMasked: data.mobileMasked,
        needsMobile: !!data.needsMobileCode, devEmailOtp: data.devEmailOtp || null, devMobileOtp: data.devMobileOtp || null,
        resendAt: { email: now + data.resendInSeconds*1000, mobile: now + data.resendInSeconds*1000 },
        error: '', fieldErrors: {}, notice: ''
      };
      state.screen = 'verify-reg';
      render();
    }catch(err){
      state.busy = false;
      // The server reports per-field problems (e.g. email already registered); show them on the fields.
      if(err.fields) Object.keys(err.fields).forEach(k=>{ draft.errors[k] = err.fields[k]; draft.touched[k] = true; });
      state.registerError = err.message || 'Could not create your account.';
      render();
      const bad = err.fields && FIELDS.find(f=>err.fields[f.key]);
      if(bad){ const i = document.getElementById(bad.id); if(i) i.focus(); }
    }
  });

  card.appendChild(form);
  const switchRow = el('p',{class:'auth-switch'},['Already registered? ']);
  const switchLink = el('button',{class:'link-btn', type:'button'},['Sign in']);
  switchLink.addEventListener('click', ()=>{ state.registerError=''; state.regDraft=null; state.screen='login'; render(); });
  switchRow.appendChild(switchLink);
  card.appendChild(switchRow);

  formCol.appendChild(card);
  wrap.appendChild(formCol);
  wrap.appendChild(renderAuthVisual());
  return wrap;
}

// Signed in (after sign-up or sign-in): keep the token and open the exam list.
async function finishSignIn(data){
  state.token = data.token;
  state.currentUser = data.user;
  safeSetLS('certbench-token', state.token);
  loadCart();
  state.busy = false;
  state.regDraft = null; state.regVerify = null;   // forget the form (and the password)
  state.loginError = ''; state.loginNotice = '';
  await loadExams();
  // Sent here to sign in again by the admin page: go back to it.
  if(returnToAdminAfterSignIn()) return;
  state.screen = 'select';
  if(await openPendingSharedExam()) return;
  render();
}
const AFTER_SIGNIN_KEY = 'certbench-after-signin';
function returnToAdminAfterSignIn(){
  let saved = null;
  try{ saved = JSON.parse(safeGetLS(AFTER_SIGNIN_KEY) || 'null'); }catch(e){}
  safeRemoveLS(AFTER_SIGNIN_KEY);
  if(!saved || saved.to !== '/admin.html' || Date.now() - saved.at > 60*60*1000 || !state.currentUser.isAdmin) return false;
  window.location.href = '/admin.html';
  return true;
}

// Sign-up step 2: enter the codes sent to the email and mobile number.
function renderRegVerify(){
  const v = state.regVerify;
  if(!v){ state.screen = 'register'; return renderRegister(); }
  const wrap = el('div',{class:'login-wrap'});
  const formCol = el('div',{class:'auth-form-col'});
  const card = el('div',{class:'login-card'},[
    el('div',{class:'login-eyebrow'},['Create account · Step 2 of 2']),
    el('h1',{},[v.needsMobile ? 'Verify your email and mobile' : 'Verify your email']),
    el('p',{class:'sub'},[ v.needsMobile
      ? `We sent a 6-digit code to ${v.emailMasked} and another to ${v.mobileMasked}. Enter both to finish creating your account.`
      : `We sent a 6-digit code to ${v.emailMasked}. Enter it to finish creating your account.` ])
  ]);

  if(v.devEmailOtp || v.devMobileOtp){
    card.appendChild(el('div',{class:'otp-demo'},[
      el('div',{class:'otp-demo-label'},['No email / SMS provider is configured on this server']),
      el('div',{class:'otp-demo-sub'},['Codes are shown here so you can keep testing. Set up Brevo email and SMS on the server to send real ones.']),
      v.devEmailOtp ? el('div',{class:'otp-demo-sub'},['Email code']) : null,
      v.devEmailOtp ? el('div',{class:'otp-demo-code', id:'dev-email-code'},[v.devEmailOtp]) : null,
      v.devMobileOtp ? el('div',{class:'otp-demo-sub', style:'margin-top:.7rem'},['Mobile code']) : null,
      v.devMobileOtp ? el('div',{class:'otp-demo-code', id:'dev-mobile-code'},[v.devMobileOtp]) : null
    ]));
  }

  const form = el('form',{novalidate:'novalidate'});
  function codeField(key, id, label, channel){
    const input = el('input',{id, name:key, type:'text', inputmode:'numeric', maxlength:'6', autocomplete: channel === 'email' ? 'off' : 'one-time-code', 'aria-describedby': id + '-error'});
    input.value = (v.typed && v.typed[key]) || '';
    input.addEventListener('input', ()=>{ input.value = input.value.replace(/\D/g,'').slice(0,6); v.typed = v.typed || {}; v.typed[key] = input.value; });
    const err = el('div',{class:'field-error', id: id + '-error', role:'alert'},[ (v.fieldErrors && v.fieldErrors[key]) || '' ]);
    const left = Math.ceil(((v.resendAt[channel]||0) - Date.now())/1000);
    const resend = el('button',{class:'link-btn reg-resend-btn', type:'button', 'data-channel':channel, disabled: left > 0 ? 'disabled' : undefined},
      [ left > 0 ? `Resend in ${left}s` : (channel === 'email' ? 'Resend email code' : 'Resend SMS code') ]);
    resend.addEventListener('click', ()=> resendCode(channel));
    const field = el('div',{class:'field' + ((v.fieldErrors && v.fieldErrors[key]) ? ' has-error' : '')},[
      el('label',{for:id},[label]), input, err,
      el('div',{class:'field-hint'},[resend])
    ]);
    return field;
  }
  form.appendChild(codeField('emailCode', 'reg-email-code', 'Email code', 'email'));
  if(v.needsMobile) form.appendChild(codeField('mobileCode', 'reg-mobile-code', 'Mobile (SMS) code', 'mobile'));

  if(v.notice) form.appendChild(el('div',{class:'login-notice'},[v.notice]));
  form.appendChild(el('div',{class:'login-error', role:'alert'},[v.error || '']));
  const submitBtn = el('button',{class:'btn btn-primary', type:'submit'},[state.busy ? 'Verifying…' : 'Verify and create account']);
  if(state.busy) submitBtn.setAttribute('disabled','disabled');
  form.appendChild(submitBtn);

  form.addEventListener('submit', async (e)=>{
    e.preventDefault();
    if(state.busy) return;
    const emailCode = (document.getElementById('reg-email-code').value || '').trim();
    const mobileEl = document.getElementById('reg-mobile-code');
    const mobileCode = mobileEl ? mobileEl.value.trim() : '';
    const fe = {};
    if(!/^\d{6}$/.test(emailCode)) fe.emailCode = 'Enter the 6-digit code sent to your email.';
    if(v.needsMobile && !/^\d{6}$/.test(mobileCode)) fe.mobileCode = 'Enter the 6-digit code sent to your mobile.';
    v.fieldErrors = fe; v.notice = '';
    if(Object.keys(fe).length){ v.error = fe.emailCode || fe.mobileCode; render(); return; }
    state.busy = true; v.error = ''; render();
    try{
      const data = await api('/auth/register/verify', { method:'POST', body:{ registrationId: v.id, emailCode, mobileCode } });
      await finishSignIn(data);
    }catch(err){
      state.busy = false;
      if(err.data && err.data.restart){
        // Expired, too many tries, or details taken meanwhile: back to the form, which still has what they typed.
        state.regVerify = null;
        if(err.fields && state.regDraft) Object.keys(err.fields).forEach(k=>{ state.regDraft.errors[k] = err.fields[k]; state.regDraft.touched[k] = true; });
        state.registerError = err.message || 'Please fill in the form again.';
        state.screen = 'register';
        render(); return;
      }
      v.fieldErrors = err.fields || {};
      v.error = err.message || 'Verification failed.';
      render();
    }
  });

  async function resendCode(channel){
    if(state.busy || Date.now() < (v.resendAt[channel]||0)) return;
    state.busy = true; v.error = ''; v.notice = ''; render();
    try{
      const data = await api('/auth/register/resend', { method:'POST', body:{ registrationId: v.id, channel } });
      state.busy = false;
      v.resendAt[channel] = Date.now() + data.resendInSeconds*1000;
      if(data.devEmailOtp) v.devEmailOtp = data.devEmailOtp;
      if(data.devMobileOtp) v.devMobileOtp = data.devMobileOtp;
      v.notice = channel === 'email' ? `A new code was sent to ${v.emailMasked}.` : `A new code was sent to ${v.mobileMasked}.`;
      render();
    }catch(err){
      state.busy = false;
      if(err.data && err.data.restart){ state.regVerify = null; state.registerError = err.message; state.screen = 'register'; render(); return; }
      if(err.data && err.data.retryInSeconds) v.resendAt[channel] = Date.now() + err.data.retryInSeconds*1000;
      v.error = err.message || 'Could not resend the code.';
      render();
    }
  }

  card.appendChild(form);
  const backRow = el('p',{class:'auth-switch'},['Typed something wrong? ']);
  const backLink = el('button',{class:'link-btn', type:'button'},['Change your details']);
  backLink.addEventListener('click', ()=>{ state.regVerify = null; state.registerError = ''; state.screen = 'register'; render(); });
  backRow.appendChild(backLink);
  card.appendChild(backRow);

  formCol.appendChild(card);
  wrap.appendChild(formCol);
  wrap.appendChild(renderAuthVisual());
  return wrap;
}

/* ============ EXAM SCREENS ============ */

async function loadExams(){
  const data = await api('/exams');
  state.exams = data.exams;
  state.pass = data.pass || null;
}

function formatRupees(paise){
  return '₹' + (paise/100).toLocaleString('en-IN', { maximumFractionDigits: 0 });
}
// A price, with the old price struck through before it when there is one.
function priceTag(paise, comparePaise){
  return el('span',{class:'price-tag'},[
    comparePaise > paise ? el('s',{class:'price-was', 'aria-label':'was ' + formatRupees(comparePaise)},[formatRupees(comparePaise)]) : null,
    el('b',{},[formatRupees(paise)])
  ]);
}
// "3 Apr 2027" from a server time ("YYYY-MM-DD HH:MM:SS", UTC).
function fmtDay(s){
  if(!s) return '';
  const t = String(s);
  const d = new Date(/[zZ]$|T/.test(t) ? t : t.replace(' ', 'T') + 'Z');
  return isNaN(d) ? '' : d.toLocaleDateString('en-IN', { day:'numeric', month:'short', year:'numeric' });
}

// ---- Plans: pay per test, or a pass for every certificate (pay once, no auto-renewal) ----
async function loadPlans(){
  const d = await api('/payments/plans');
  state.plans = d.plans || [];
  state.plansAllFree = !!d.allFree;
  if(state.currentUser) state.pass = d.pass || null;
  return d;
}

function renderPlans(){
  const box = el('section',{class:'plans', id:'plans', 'aria-labelledby':'plans-title'});
  function card(p){
    const isPass = p.kind === 'pass';
    let action;
    if(!state.currentUser){
      action = authLink('register', 'btn ' + (p.code === 'yearly' ? 'btn-primary' : 'btn-ghost'), ['Get started']);
    } else if(!isPass){
      action = el('p',{class:'plan-hint'},['Add any certificate to your cart from its card.']);
    } else {
      action = el('button',{class:'btn ' + (p.code === 'yearly' ? 'btn-primary' : 'btn-ghost'), type:'button', disabled: state.planBusy ? '' : undefined},
        [state.planBusy === p.code ? 'Opening payment…' : (state.pass ? 'Add ' + p.name : 'Buy ' + p.name)]);
      action.addEventListener('click', ()=> buyPass(p, fill));
    }
    return el('div',{class:'plan-card' + (p.code === 'yearly' ? ' best' : '')},[
      p.code === 'yearly' ? el('span',{class:'plan-flag'},['Best value']) : null,
      el('h3',{},[p.name]),
      el('div',{class:'plan-price'},[priceTag(p.pricePaise, p.comparePaise), el('span',{class:'plan-per'},[isPass ? ' for ' + p.days + ' days' : ' per test'])]),
      el('ul',{class:'plan-points'},[
        el('li',{},[isPass ? 'Unlimited tests on every certificate for your account type' : 'One certificate, all its practice sets']),
        el('li',{},['Valid for ' + p.days + ' days']),
        el('li',{},['Pay once: UPI, card or net banking. No auto-renewal.'])
      ]),
      action
    ]);
  }
  function fill(){
    box.innerHTML = '';
    const plans = state.plans || [];
    if(!plans.length || state.plansAllFree){ box.hidden = true; return; }
    box.hidden = false;
    box.appendChild(el('div',{class:'section-head'},[
      el('span',{class:'eyebrow'},['Pricing']),
      el('h2',{class:'section-title', id:'plans-title'},['Pay per test, or practise everything']),
      el('p',{class:'section-sub'},['Buy one certificate, or take a pass for unlimited tests on all of them.'])
    ]));
    if(state.currentUser && state.pass) box.appendChild(passBanner(false));
    else if(state.planNotice) box.appendChild(el('p',{class:'plan-notice', role:'status'},[state.planNotice]));
    if(state.planError) box.appendChild(el('p',{class:'login-error plan-error', role:'alert'},[state.planError]));
    box.appendChild(el('div',{class:'plans-grid'}, plans.map(card)));
  }
  fill();
  if(!state.plans) loadPlans().then(fill).catch(()=>{});
  return box;
}

// "Your Quarterly pass is active until 3 Apr 2027", with the latest purchase message first.
function passBanner(withLink){
  return el('div',{class:'pass-active', role:'status'},[
    state.planNotice ? el('b',{class:'pass-notice'},[state.planNotice]) : null,
    el('span',{},[icon(ICON_CHECK, 16), ' Your ', el('b',{},[state.pass.name + ' pass']), ' is active until ', el('b',{},[fmtDay(state.pass.until)]),
      '. It covers every certificate below. Another pass adds its days after that.']),
    withLink ? el('a',{href:'#plans', class:'pass-link', onclick:(e)=>{ e.preventDefault(); const t = document.getElementById('plans'); if(t) t.scrollIntoView({ behavior:'smooth' }); }},['See plans']) : null
  ]);
}

async function buyPass(plan, refresh){
  if(state.planBusy) return;
  state.planBusy = plan.code; state.planError = ''; state.planNotice = ''; refresh();
  const finish = async (message) => {
    state.planBusy = false; state.planNotice = message;
    await Promise.all([loadExams(), loadPlans()]).catch(()=>{});
    render();
    window.scrollTo(0, 0);
  };
  try{
    const data = await api('/payments/pass/checkout', { method:'POST', body:{ plan: plan.code } });
    if(data.devMode){
      await finish('Pass added. (Test mode: no payment gateway is set up on this server, so nothing was charged.)');
      return;
    }
    await loadRazorpayScript();
    state.planBusy = false; refresh();
    const rzp = new window.Razorpay({
      key: data.keyId,
      amount: data.amountPaise,
      currency: data.currency,
      name: 'CertBench',
      description: plan.name + ' pass: ' + plan.days + ' days',
      order_id: data.orderId,
      prefill: {
        name: state.currentUser ? state.currentUser.name : '',
        email: state.currentUser ? state.currentUser.email : '',
        contact: state.currentUser ? state.currentUser.mobile : ''
      },
      theme: { color: '#5b47f5' },
      handler: async function(response){
        state.planBusy = plan.code; refresh();
        try{
          const v = await api('/payments/pass/verify', { method:'POST', body:{
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature
          }});
          await finish('Payment successful.');
        }catch(err){
          state.planBusy = false;
          state.planError = err.message || 'We could not confirm the payment yet. If money was deducted, your pass turns on by itself within a few minutes.';
          refresh();
        }
      },
      modal: { ondismiss: function(){ /* closed without paying */ } }
    });
    rzp.on('payment.failed', function(){
      state.planError = 'Payment failed. Nothing was charged; please try again.';
      refresh();
    });
    rzp.open();
  }catch(err){
    state.planBusy = false;
    state.planError = err.message || 'Could not start the payment.';
    refresh();
  }
}

let razorpayScriptPromise = null;

let lastCelebratedAttemptId = null;
function celebrateSuccess(attemptId){
  if(lastCelebratedAttemptId === attemptId) return; // don't re-burst on every re-render of the same result
  lastCelebratedAttemptId = attemptId;

  const colors = ['#8b7dff', '#5b8cff', '#38bdf8', '#34d399', '#f5b04a'];
  const overlay = el('div',{class:'confetti-overlay'});
  const pieceCount = 60;
  for(let i = 0; i < pieceCount; i++){
    const piece = el('div',{class:'confetti-piece'});
    const left = Math.random() * 100;
    const duration = 2.4 + Math.random() * 1.6;
    const delay = Math.random() * 0.4;
    const color = colors[Math.floor(Math.random() * colors.length)];
    piece.style.left = left + 'vw';
    piece.style.background = color;
    piece.style.animationDuration = duration + 's';
    piece.style.animationDelay = delay + 's';
    piece.style.borderRadius = Math.random() > 0.5 ? '2px' : '50%';
    overlay.appendChild(piece);
  }
  document.body.appendChild(overlay);
  setTimeout(() => overlay.remove(), 4500);
}
function loadRazorpayScript(){
  if(window.Razorpay) return Promise.resolve();
  if(razorpayScriptPromise) return razorpayScriptPromise;
  razorpayScriptPromise = new Promise((resolve, reject)=>{
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load the payment gateway. Check your connection and try again.'));
    document.head.appendChild(s);
  });
  return razorpayScriptPromise;
}

function markExamEnrolled(slug){
  const bank = state.exams.find(b => b.slug === slug);
  if(bank) bank.enrolled = true;
  if(inCart(slug)) removeFromCart([slug]);   // bought on its own: no longer needed in the cart
}

function renderForgot(){
  const wrap = el('div',{class:'login-wrap'});
  const formCol = el('div',{class:'auth-form-col'});
  const card = el('div',{class:'login-card'},[
    el('div',{class:'login-eyebrow'},['Reset password']),
    el('h1',{},['Forgot your password?']),
    el('p',{class:'sub'},['Enter the email on your account and we’ll send a reset code.']),
  ]);

  const form = el('div',{});
  const emailField = el('div',{class:'field'},[ el('label',{for:'forgot-email'},['Email address']), el('input',{id:'forgot-email', type:'email', autocomplete:'email'}) ]);
  form.appendChild(emailField);
  const errorDiv = el('div',{class:'login-error'},[state.forgotError]);
  form.appendChild(errorDiv);
  const submitBtn = el('button',{class:'btn btn-primary', type:'button'},[state.busy ? 'Sending…' : 'Send reset code']);
  if(state.busy) submitBtn.setAttribute('disabled','disabled');
  form.appendChild(submitBtn);

  async function attemptForgot(){
    if(state.busy) return;
    const email = document.getElementById('forgot-email').value.trim();
    if(!email){ state.forgotError = 'Enter your email address.'; render(); return; }
    state.busy = true; state.forgotError=''; render();
    try{
      const data = await api('/auth/forgot-password', { method:'POST', body:{ email } });
      state.busy = false;
      state.resetEmail = email;
      state.resetToken = data.resetToken || null;
      state.resetOtp = data.devOtp || null;
      state.resetError = '';
      // Whether or not the email exists, move forward to the same next
      // screen — the server deliberately doesn't reveal which case it was.
      state.screen = 'reset';
      render();
    }catch(err){
      state.busy = false;
      state.forgotError = err.message || 'Could not send the reset code.';
      render();
    }
  }

  submitBtn.addEventListener('click', attemptForgot);
  emailField.querySelector('input').addEventListener('keydown', e=>{ if(e.key==='Enter') attemptForgot(); });

  card.appendChild(form);
  const backRow = el('p',{class:'auth-switch'},[]);
  const backLink = el('button',{class:'link-btn', type:'button'},['Back to sign in']);
  backLink.addEventListener('click', ()=>{ state.loginError=''; state.screen='login'; render(); });
  backRow.appendChild(backLink);
  card.appendChild(backRow);

  formCol.appendChild(card);
  wrap.appendChild(formCol);
  wrap.appendChild(renderAuthVisual());
  return wrap;
}

function renderReset(){
  const wrap = el('div',{class:'login-wrap'});
  const formCol = el('div',{class:'auth-form-col'});
  const card = el('div',{class:'login-card'},[
    el('div',{class:'login-eyebrow'},['Reset password']),
    el('h1',{},['Enter your reset code']),
    el('p',{class:'sub'},[`If an account exists for ${state.resetEmail}, a 6-digit code was just emailed to it.`]),
  ]);

  if(state.resetOtp){
    card.appendChild(el('div',{class:'otp-demo'},[
      el('div',{class:'otp-demo-label'},['No email provider is configured on this server']),
      el('div',{class:'otp-demo-sub'},['Here’s the code so you can keep testing:']),
      el('div',{class:'otp-demo-code'},[state.resetOtp])
    ]));
  }

  const form = el('div',{});
  const codeField = el('div',{class:'field'},[ el('label',{for:'reset-code'},['Reset code']), el('input',{id:'reset-code', type:'text', inputmode:'numeric', maxlength:'6'}) ]);
  const pwField = el('div',{class:'field'},[ el('label',{for:'reset-newpw'},['New password (8-64 chars: upper & lower case, number, special character)']), pwToggle(el('input',{id:'reset-newpw', type:'password', autocomplete:'new-password', maxlength:'64'})) ]);
  const pwConfirmField = el('div',{class:'field'},[ el('label',{for:'reset-newpw2'},['Confirm new password']), pwToggle(el('input',{id:'reset-newpw2', type:'password', autocomplete:'new-password'})) ]);
  form.appendChild(codeField);
  form.appendChild(pwField);
  form.appendChild(pwConfirmField);

  const errorDiv = el('div',{class:'login-error'},[state.resetError]);
  form.appendChild(errorDiv);
  const submitBtn = el('button',{class:'btn btn-primary', type:'button'},[state.busy ? 'Updating…' : 'Reset password']);
  if(state.busy) submitBtn.setAttribute('disabled','disabled');
  form.appendChild(submitBtn);

  async function attemptReset(){
    if(state.busy) return;
    const code = document.getElementById('reset-code').value.trim();
    const pw = document.getElementById('reset-newpw').value;
    const pw2 = document.getElementById('reset-newpw2').value;
    if(!code){ state.resetError = 'Enter the 6-digit code.'; render(); return; }
    const pwProblem = REG_RULES.password(pw);
    if(pwProblem){ state.resetError = pwProblem; render(); return; }
    if(pw !== pw2){ state.resetError = 'Passwords do not match.'; render(); return; }

    state.busy = true; state.resetError=''; render();
    try{
      await api('/auth/reset-password', { method:'POST', body:{ resetToken: state.resetToken, code, newPassword: pw } });
      state.busy = false;
      state.resetToken = null; state.resetOtp = null;
      state.loginError = '';
      state.loginNotice = 'Password updated. Sign in with your new password.';
      state.screen = 'login';
      render();
    }catch(err){
      state.busy = false;
      state.resetError = err.message || 'Could not reset your password.';
      render();
    }
  }

  submitBtn.addEventListener('click', attemptReset);

  card.appendChild(form);
  const backRow = el('p',{class:'auth-switch'},[]);
  const backLink = el('button',{class:'link-btn', type:'button'},['Back to sign in']);
  backLink.addEventListener('click', ()=>{ state.resetToken=null; state.resetOtp=null; state.loginError=''; state.screen='login'; render(); });
  backRow.appendChild(backLink);
  card.appendChild(backRow);

  formCol.appendChild(card);
  wrap.appendChild(formCol);
  wrap.appendChild(renderAuthVisual());
  return wrap;
}

function renderSelect(){
  const wrap = el('div',{class:'select-wrap'});
  const who = state.currentUser ? state.currentUser.name.split(' ')[0] : '';
  wrap.appendChild(el('div',{class:'select-head'},[
    el('h1',{},[who ? `Choose a mock exam, ${who}` : 'Choose a mock exam']),
    el('p',{},['Each exam has ' + (Math.max.apply(null, [0].concat(state.exams.map(e => e.set_count || 0))) || 5) + ' practice sets, so you can retake it with fresh questions.']),
    state.currentUser && state.currentUser.accountType && !state.currentUser.isAdmin ? (function(){
      const t = state.currentUser.accountType;
      // Switching lives in the account menu only; this line just says what is shown.
      return el('p',{class:'audience-note'},['Showing certificates for ' + ACCOUNT_TYPES[t].plural + '. You can switch from your account menu.']);
    })() : null
  ]));

  if(state.currentUser && state.pass) wrap.appendChild(passBanner(true));

  // Your progress so far: shown straight away from the last copy, then refreshed from the server.
  const progressHolder = el('div',{});
  if(state.currentUser) wrap.appendChild(progressHolder);
  function renderProgress(){
    progressHolder.innerHTML = '';
    if(!state.currentUser) return;
    progressHolder.appendChild(renderSelectProgress(state.myAttempts, state.exams));
  }

  const searchWrap = el('div',{class:'search-wrap'},[ el('span',{class:'search-icon'},[icon(ICON_SEARCH, 18)]) ]);
  const searchInput = el('input',{
    type:'text', class:'search-input',
    placeholder: state.currentUser && state.currentUser.accountType === 'student' ? 'Search exams by name…' : 'Search exams, e.g. AWS, Azure, Kubernetes…',
    value: state.examSearch || ''
  });
  searchInput.addEventListener('input', function(){
    state.examSearch = this.value;
    if(this.value.trim()) state.examCat = 'all';   // search across every category
    renderExamGrid();
  });
  searchWrap.appendChild(searchInput);
  wrap.appendChild(searchWrap);

  const selCats = categoriesIn(state.exams, b => b.short_label);
  const chipsHolder = el('div',{});
  if(selCats.length > 1) wrap.appendChild(chipsHolder);
  const gridHolder = el('div',{});
  wrap.appendChild(gridHolder);

  function renderExamGrid(){
    gridHolder.innerHTML = '';
    chipsHolder.innerHTML = '';
    const progress = examProgress(state.myAttempts);
    const practised = state.exams.filter(b => progress[b.slug]);
    if(state.examCat === 'mine' && !practised.length) state.examCat = 'all';
    if(!selCats.some(c => c.id === state.examCat) && state.examCat !== 'free' && state.examCat !== 'mine') state.examCat = 'all';
    chipsHolder.appendChild(categoryChips(selCats, state.exams.length, state.examCat, (id)=>{ state.examCat = id; renderExamGrid(); },
      { freeCount: state.exams.filter(b => !(b.price_inr_paise > 0)).length, mineCount: practised.length }));
    const q = (state.examSearch || '').trim().toLowerCase();
    let filtered = state.exams;
    if(state.examCat === 'mine') filtered = practised.slice().sort((a, b) => progress[b.slug].lastAt.localeCompare(progress[a.slug].lastAt));
    else if(state.examCat === 'free') filtered = filtered.filter(b => !(b.price_inr_paise > 0));
    else if(state.examCat !== 'all') filtered = filtered.filter(b => examCategoryId(b.short_label, b.name) === state.examCat);
    if(q) filtered = filtered.filter(bank =>
      bank.name.toLowerCase().includes(q) || bank.description.toLowerCase().includes(q) || bank.short_label.toLowerCase().includes(q)
    );

    if(!filtered.length){
      gridHolder.appendChild(el('p',{class:'no-results'},[q ? `No exams match "${state.examSearch}".` : 'No exams in this category yet.']));
      return;
    }

    // With every exam free, a "Free" label on every card says nothing.
    const everyFree = state.exams.every(b => !(b.price_inr_paise > 0));
    const grid = el('div',{class:'cert-grid'});
    filtered.forEach(bank=>{
      const isPaid = bank.price_inr_paise > 0;
      const isEnrolled = bank.enrolled || !isPaid;
      const mine = progress[bank.slug];

      const priceBadge = everyFree || (isPaid && isEnrolled) ? null : el('span',{class:'price-badge '+(isPaid ? '' : 'free')},[
        isPaid ? priceTag(bank.price_inr_paise, bank.compare_paise) : 'Free'
      ]);

      // Bought (or free): open it. Paid and not bought: everything is bought through the cart, so one
      // exam or several are paid the same way. Once added, the main button takes you to the cart.
      let actionBtn, cartToggle = null;
      if(isEnrolled){
        actionBtn = el('button',{class:'btn btn-primary'},[mine ? 'Continue practising' : 'Choose a practice set', icon(ICON_ARROW, 16)]);
        actionBtn.addEventListener('click', ()=> loadSets(bank.slug));
      } else if(inCart(bank.slug)){
        actionBtn = el('button',{class:'btn btn-primary cart-go', type:'button'},['Go to cart', icon(ICON_ARROW, 16)]);
        actionBtn.addEventListener('click', openCart);
        cartToggle = el('button',{class:'link-btn cart-toggle added', type:'button', 'aria-pressed':'true'},['In cart · Remove']);
        cartToggle.addEventListener('click', ()=>{ toggleCart(bank.slug); render(); });
      } else {
        actionBtn = el('button',{class:'btn btn-primary cart-toggle', type:'button', 'aria-pressed':'false'},
          [icon(ICON_CART, 16), 'Add to cart — ' + formatRupees(bank.price_inr_paise)]);
        actionBtn.addEventListener('click', ()=>{ toggleCart(bank.slug); render(); });
      }

      const card = el('div',{class:'cert-card', style:`--c:${safeColor(bank.color)}`},[
        el('div',{class:'cert-top-row'},[
          el('div',{class:'cert-badge'},[bank.short_label]),
          priceBadge
        ]),
        el('h3',{class:'cert-name'},[bank.name]),
        el('p',{class:'cert-desc'},[bank.description]),
        el('div',{class:'cert-meta'},[
          el('span',{},[el('b',{},[String(bank.question_count)]), 'questions']),
          el('span',{},[el('b',{},[String(bank.set_count||5)]), 'sets']),
          el('span',{},[el('b',{},[bank.duration_minutes+' min']), bank.sections && bank.sections.length ? bank.sections.length + ' timed sections' : 'time limit']),
          el('span',{},[el('b',{},[bank.pass_pct+'%']), 'to pass'])
        ]),
        mine ? renderExamProgressLine(mine, bank) : null,
        isEnrolled && isPaid ? el('div',{class:'enrolled-tag'},[
          bank.via_pass ? '✓ In your pass' : bank.access_until ? '✓ Open until ' + fmtDay(bank.access_until) : '✓ Enrolled'
        ]) : null,
        actionBtn,
        cartToggle
      ]);
      grid.appendChild(card);
    });
    gridHolder.appendChild(grid);
  }

  renderProgress();
  renderExamGrid();
  // Pricing: after the exams for someone with a pass running, otherwise before the search box.
  if(state.pass) wrap.appendChild(renderPlans());
  else wrap.insertBefore(renderPlans(), searchWrap);
  if(state.cart.length) wrap.appendChild(renderCartBar());
  if(state.currentUser){
    const forUser = state.currentUser.id;
    api('/exams/attempts/mine').then(data => {
      if(!state.currentUser || state.currentUser.id !== forUser || !progressHolder.isConnected) return;
      state.myAttempts = data.attempts || [];
      renderProgress();
      renderExamGrid();
    }).catch(()=>{});
  }
  return wrap;
}

// Per exam: how many attempts, best score, which sets were passed, and when it was last practised.
function examProgress(attempts){
  const out = {};
  (attempts || []).forEach(a => {
    const p = out[a.examSlug] || (out[a.examSlug] = { attempts:0, best:0, passedSets:{}, lastAt:'', last:null });
    p.attempts++;
    if(a.scorePct > p.best) p.best = a.scorePct;
    if(a.passed) p.passedSets[a.setNumber] = true;
    if(!p.last || (a.finishedAt || '') > p.lastAt){ p.lastAt = a.finishedAt || ''; p.last = a; }
  });
  return out;
}

function renderExamProgressLine(p, bank){
  const passed = Object.keys(p.passedSets).length;
  const sets = bank.set_count || 5;
  return el('div',{class:'cert-progress'},[
    el('div',{class:'cert-progress-text'},[
      el('span',{},['Best ', el('b',{},[p.best + '%'])]),
      el('span',{},[el('b',{},[passed + ' of ' + sets]), ' sets passed'])
    ]),
    el('div',{class:'set-bar', title:'Sets passed'},[ el('span',{style:`width:${Math.round(100 * Math.min(passed, sets) / sets)}%`}) ])
  ]);
}

// The panel above the exam list: a short summary and a button back to the exam you did last.
function renderSelectProgress(attempts, exams){
  if(!attempts || !attempts.length){
    return el('div',{class:'my-progress empty'},[
      el('div',{class:'my-progress-icon'},[icon(ICON_TROPHY, 20)]),
      el('div',{},[
        el('b',{},['Your progress will show up here']),
        el('p',{},['Pick any exam below and start with Set 1. After each attempt you’ll see your best scores and which sets you’ve passed.'])
      ])
    ]);
  }
  const progress = examProgress(attempts);
  const slugs = Object.keys(progress);
  const passedSets = slugs.reduce((n, k) => n + Object.keys(progress[k].passedSets).length, 0);
  const avg = Math.round(attempts.reduce((sum, a) => sum + a.scorePct, 0) / attempts.length);
  const last = attempts.slice().sort((a, b) => (b.finishedAt || '').localeCompare(a.finishedAt || ''))[0];
  const lastExam = exams.find(e => e.slug === last.examSlug);

  const stat = (value, label) => el('div',{class:'my-progress-stat'},[el('b',{},[String(value)]), el('span',{},[label])]);
  const historyBtn = el('button',{class:'link-btn', type:'button'},['See all my results']);
  historyBtn.addEventListener('click', loadHistory);

  let resume = null;
  if(lastExam){
    const go = el('button',{class:'btn btn-primary', type:'button'},['Continue', icon(ICON_ARROW, 16)]);
    go.addEventListener('click', ()=> loadSets(lastExam.slug));
    resume = el('div',{class:'my-progress-resume', style:`--c:${safeColor(lastExam.color)}`},[
      el('span',{class:'cert-badge'},[lastExam.short_label]),
      el('div',{class:'my-progress-resume-text'},[
        el('span',{class:'my-progress-kicker'},['Pick up where you left off']),
        el('b',{},[lastExam.name]),
        el('span',{},['Last time: Set ' + last.setNumber + ' · ' + last.scorePct + '% · ' + (last.passed ? 'passed' : 'not passed yet')])
      ]),
      go
    ]);
  }

  return el('div',{class:'my-progress'},[
    el('div',{class:'my-progress-stats'},[
      stat(slugs.length, slugs.length === 1 ? 'Exam practised' : 'Exams practised'),
      stat(passedSets, passedSets === 1 ? 'Set passed' : 'Sets passed'),
      stat(avg + '%', 'Average score'),
      historyBtn
    ]),
    resume
  ]);
}

// ---- Cart: pick several certificates and pay for them in one payment ----
// The cart is kept in this browser (per account) until checkout; the server works out the real total.
function cartKey(){ return state.currentUser ? 'certbench-cart-' + state.currentUser.id : null; }
function loadCart(){
  let list = [];
  try{ list = JSON.parse(safeGetLS(cartKey()) || '[]'); }catch(e){ list = []; }
  state.cart = Array.isArray(list) ? list.filter(x => typeof x === 'string').slice(0, 60) : [];
}
function saveCart(){ const k = cartKey(); if(k) safeSetLS(k, JSON.stringify(state.cart)); }
function inCart(slug){ return state.cart.indexOf(slug) !== -1; }
function toggleCart(slug){
  state.cart = inCart(slug) ? state.cart.filter(s => s !== slug) : state.cart.concat(slug);
  state.cartNotice = ''; state.cartError = '';
  saveCart();
}
function removeFromCart(slugs){
  state.cart = state.cart.filter(s => slugs.indexOf(s) === -1);
  saveCart();
}
// What is in the cart and can still be bought (drops exams since bought, hidden, or made free).
function cartItems(){
  const items = state.cart.map(slug => state.exams.find(e => e.slug === slug))
    .filter(e => e && e.price_inr_paise > 0 && !e.enrolled);
  if(items.length !== state.cart.length){ state.cart = items.map(e => e.slug); saveCart(); }
  return items;
}
function cartTotal(items){ return items.reduce((sum, e) => sum + e.price_inr_paise, 0); }

async function openCart(){
  state.cartError = '';
  if(!state.exams.length){ try{ await loadExams(); }catch(e){} }
  state.screen = 'cart';
  render();
}

function renderCartBar(){
  const items = cartItems();
  if(!items.length) return el('div',{});
  const btn = el('button',{class:'btn btn-primary', type:'button'},['View cart', icon(ICON_ARROW, 16)]);
  btn.addEventListener('click', openCart);
  return el('div',{class:'cart-bar', role:'region', 'aria-label':'Cart summary'},[
    el('div',{class:'cart-bar-text'},[ icon(ICON_CART, 18), el('b',{},[plural(items.length, 'certificate')]), ' in your cart · ', el('b',{},[formatRupees(cartTotal(items))]) ]),
    btn
  ]);
}

function renderCart(){
  const wrap = el('div',{class:'select-wrap cart-wrap'});
  const backBtn = el('button',{class:'back-link'},['← Back to exams']);
  backBtn.addEventListener('click', ()=>{ state.cartNotice = ''; state.screen='select'; render(); });
  wrap.appendChild(backBtn);
  wrap.appendChild(el('div',{class:'select-head'},[
    el('h1',{},['Your cart']),
    el('p',{},['Pay for all of these certificates in one payment. Each one unlocks as soon as the payment goes through.'])
  ]));
  if(state.cartNotice) wrap.appendChild(el('div',{class:'login-notice cart-notice', role:'status'},[state.cartNotice]));

  const items = cartItems();
  if(!items.length){
    const browse = el('button',{class:'btn btn-primary', type:'button'},['Browse certificates']);
    browse.addEventListener('click', ()=>{ state.cartNotice = ''; state.screen='select'; render(); });
    wrap.appendChild(el('div',{class:'cart-empty'},[
      el('div',{class:'cart-empty-icon'},[icon(ICON_CART, 28)]),
      el('h2',{},['Your cart is empty']),
      el('p',{},['Tap “Add to cart” on any paid certificate to buy several together.']),
      browse
    ]));
    return wrap;
  }

  const list = el('ul',{class:'cart-list'});
  items.forEach(e=>{
    const remove = el('button',{class:'link-btn cart-remove', type:'button', 'aria-label':'Remove ' + e.name + ' from cart'},['Remove']);
    remove.addEventListener('click', ()=>{ toggleCart(e.slug); render(); });
    list.appendChild(el('li',{class:'cart-item'},[
      el('span',{class:'cert-badge cart-badge', style:`--c:${safeColor(e.color)}`},[e.short_label]),
      el('div',{class:'cart-item-main'},[
        el('div',{class:'cart-item-name'},[e.name]),
        el('div',{class:'cart-item-meta'},[(e.set_count || 5) + ' practice sets · ' + e.question_count + ' questions each']),
        remove
      ]),
      el('div',{class:'cart-item-price'},[formatRupees(e.price_inr_paise)])
    ]));
  });

  const total = cartTotal(items);
  const payBtn = el('button',{class:'btn btn-primary cart-pay', type:'button', disabled: state.cartBusy ? 'disabled' : undefined},
    [state.cartBusy ? 'Starting payment…' : 'Pay ' + formatRupees(total)]);
  payBtn.addEventListener('click', checkoutCart);
  const clearBtn = el('button',{class:'link-btn', type:'button'},['Empty cart']);
  clearBtn.addEventListener('click', ()=>{ if(window.confirm('Remove everything from your cart?')){ state.cart = []; saveCart(); render(); } });

  wrap.appendChild(el('div',{class:'cart-layout'},[
    list,
    el('aside',{class:'cart-summary', 'aria-label':'Order summary'},[
      el('h2',{},['Order summary']),
      el('div',{class:'cart-sum-row'},[ el('span',{},[plural(items.length, 'certificate')]), el('span',{},[formatRupees(total)]) ]),
      el('div',{class:'cart-sum-row cart-sum-total'},[ el('span',{},['Total']), el('b',{},[formatRupees(total)]) ]),
      state.cartError ? el('div',{class:'login-error', role:'alert'},[state.cartError]) : null,
      payBtn,
      el('p',{class:'cart-sum-note'},['Secure payment by Razorpay: UPI, cards or netbanking.']),
      el('p',{class:'cart-sum-clear'},[clearBtn])
    ])
  ]));
  return wrap;
}

// Marks exams as bought, takes them out of the cart and shows a confirmation.
function cartDone(slugs, message){
  slugs.forEach(markExamEnrolled);
  removeFromCart(slugs);
  state.cartBusy = false; state.cartError = '';
  state.cartNotice = message;
  render();
}

async function checkoutCart(){
  if(state.cartBusy) return;
  const items = cartItems();
  if(!items.length) return;
  state.cartBusy = true; state.cartError = ''; state.cartNotice = ''; render();
  try{
    const data = await api('/payments/cart/checkout', { method:'POST', body:{ examSlugs: items.map(e => e.slug) } });
    // Anything already owned, free or no longer offered leaves the cart without being charged.
    const settled = (data.enrolledFree || []).concat(data.alreadyOwned || []);
    settled.forEach(markExamEnrolled);
    removeFromCart(settled.concat(data.unavailable || []));
    if(data.unavailable && data.unavailable.length) await loadExams().catch(()=>{});

    if(data.nothingToPay){
      cartDone([], 'Nothing to pay: everything in your cart is already unlocked.');
      return;
    }
    if(data.devMode){
      await loadExams().catch(()=>{});   // brings back each certificate's new end date
      cartDone(data.enrolled || [], 'Unlocked ' + plural((data.enrolled || []).length, 'certificate') + '. (Test mode: no payment gateway is set up on this server, so nothing was charged.)');
      return;
    }

    await loadRazorpayScript();
    state.cartBusy = false; render();
    const names = data.items.map(i => i.name);
    const rzp = new window.Razorpay({
      key: data.keyId,
      amount: data.amountPaise,
      currency: data.currency,
      name: 'CertBench',
      description: names.length === 1 ? 'Enrollment: ' + names[0] : 'Enrollment: ' + names.length + ' certificates',
      order_id: data.orderId,
      prefill: {
        name: state.currentUser ? state.currentUser.name : '',
        email: state.currentUser ? state.currentUser.email : '',
        contact: state.currentUser ? state.currentUser.mobile : ''
      },
      theme: { color: '#5b47f5' },
      handler: async function(response){
        state.cartBusy = true; render();
        try{
          const v = await api('/payments/cart/verify', { method:'POST', body:{
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature
          }});
          await loadExams().catch(()=>{});
          cartDone(v.enrolled && v.enrolled.length ? v.enrolled : data.items.map(i => i.slug), 'Payment successful. ' + plural(data.items.length, 'certificate') + ' unlocked — you can start practising now.');
        }catch(err){
          state.cartBusy = false;
          state.cartError = err.message || 'Payment verification failed. If money was deducted, contact support with your payment ID.';
          render();
        }
      },
      modal: { ondismiss: function(){ /* closed without paying: the cart stays as it was */ } }
    });
    rzp.on('payment.failed', function(){
      state.cartError = 'Payment failed. Nothing was charged; please try again.';
      render();
    });
    rzp.open();
  }catch(err){
    state.cartBusy = false;
    state.cartError = err.message || 'Could not start the payment.';
    render();
  }
}

// ---- "Rate CertBench" card for signed-in users (one review each; admins approve before it goes public) ----
function renderMyReview(){
  const box = el('section',{class:'my-review', id:'my-review', 'aria-labelledby':'my-review-title'});
  function fill(){
    box.innerHTML = '';
    if(!state.canReview && !state.myReview){ box.remove(); return; }
    const mine = state.myReview;
    let editing = !mine;
    let picked = mine ? mine.rating : 0;

    box.appendChild(el('div',{class:'my-review-head'},[
      el('h2',{id:'my-review-title'},[mine ? 'Your review of CertBench' : 'How was your practice? Rate CertBench']),
      el('p',{},[mine ? 'Thanks for rating us. You can update your review at any time.' : 'Your rating helps other learners choose. Approved 4 and 5 star reviews can appear on the CertBench home page, showing only your first name and last initial.'])
    ]));
    const body = el('div',{});
    box.appendChild(body);

    function statusPill(st){
      const map = { pending:['Waiting for approval','pending'], approved:['Approved','approved'], hidden:['Not shown publicly','hidden'] };
      const m = map[st] || map.pending;
      return el('span',{class:'review-status review-status-' + m[1]},[m[0]]);
    }

    function draw(){
      body.innerHTML = '';
      if(!editing && mine){
        body.appendChild(el('div',{class:'my-review-view'},[
          el('div',{class:'my-review-meta'},[ starRow(mine.rating, 'stars-lg'), statusPill(mine.status) ]),
          el('p',{class:'my-review-text'},[mine.comment]),
          el('div',{class:'my-review-actions'},[
            el('button',{class:'btn btn-ghost btn-sm', type:'button', onclick:()=>{ editing = true; draw(); }},['Edit review']),
            el('button',{class:'btn btn-ghost btn-sm', type:'button', onclick:async ()=>{
              if(!window.confirm('Delete your review?')) return;
              try{ await api('/reviews/mine', { method:'DELETE' }); state.myReview = null; fill(); }
              catch(e){ alert(e.message || 'Could not delete your review.'); }
            }},['Delete'])
          ])
        ]));
        return;
      }
      const err = el('div',{class:'field-error', role:'alert'});
      const starsWrap = el('div',{class:'star-input', role:'radiogroup', 'aria-label':'Your rating'});
      const labels = ['Poor','Fair','Good','Very good','Excellent'];
      const hint = el('span',{class:'star-hint'},[picked ? labels[picked-1] : 'Tap a star']);
      function paint(n){
        Array.prototype.forEach.call(starsWrap.children, (b, i)=>{ b.classList.toggle('on', i < n); });
        hint.textContent = n ? labels[n-1] : 'Tap a star';
      }
      for(let i = 1; i <= 5; i++){
        const b = el('button',{type:'button', class:'star-btn', role:'radio', 'aria-checked': String(i === picked), 'aria-label': i + ' star' + (i > 1 ? 's' : '') + ' — ' + labels[i-1]},['★']);
        b.addEventListener('click', ()=>{
          picked = i; paint(i);
          Array.prototype.forEach.call(starsWrap.children, (x, j)=> x.setAttribute('aria-checked', String(j + 1 === i)));
        });
        b.addEventListener('mouseenter', ()=> paint(i));
        b.addEventListener('mouseleave', ()=> paint(picked));
        starsWrap.appendChild(b);
      }
      paint(picked);
      const ta = el('textarea',{class:'review-input', rows:'4', maxlength:'500', placeholder:'What did you like? Did it help you prepare for your exam?', 'aria-label':'Your review'});
      ta.value = mine ? mine.comment : '';
      const count = el('span',{class:'char-count'},[ta.value.length + '/500']);
      ta.addEventListener('input', ()=>{ count.textContent = ta.value.length + '/500'; });
      const submit = el('button',{class:'btn btn-primary', type:'button'},[mine ? 'Update review' : 'Submit review']);
      submit.addEventListener('click', async ()=>{
        err.textContent = '';
        if(!picked){ err.textContent = 'Pick a rating from 1 to 5 stars.'; return; }
        if(ta.value.trim().length < 10){ err.textContent = 'Please write at least 10 characters about your experience.'; return; }
        submit.disabled = true; submit.textContent = 'Saving…';
        try{
          const d = await api('/reviews/mine', { method:'PUT', body:{ rating: picked, comment: ta.value } });
          state.myReview = d.review; fill();
          const t = document.querySelector('.my-review .my-review-meta');
          if(t) t.appendChild(el('span',{class:'review-thanks'},['Thanks! An admin will review it shortly.']));
        }catch(e){
          submit.disabled = false; submit.textContent = mine ? 'Update review' : 'Submit review';
          err.textContent = (e.fields && (e.fields.rating || e.fields.comment)) || e.message || 'Could not save your review.';
        }
      });
      body.appendChild(el('div',{class:'my-review-form'},[
        el('div',{class:'star-row'},[starsWrap, hint]),
        ta,
        el('div',{class:'my-review-foot'},[
          count, err,
          el('div',{class:'my-review-actions'},[
            mine ? el('button',{class:'btn btn-ghost btn-sm', type:'button', onclick:()=>{ editing = false; picked = mine.rating; draw(); }},['Cancel']) : null,
            submit
          ])
        ]),
        mine ? el('p',{class:'my-review-note'},['Editing sends your review back for approval.']) : null
      ]));
    }
    draw();
  }
  if(state.myReview === undefined){
    box.appendChild(el('p',{class:'my-review-loading'},['Loading your review…']));
    api('/reviews/mine').then(d => { state.myReview = d.review; state.canReview = !!d.canReview; fill(); }).catch(() => { box.remove(); });
  } else fill();
  return box;
}

async function loadSets(slug){
  try{
    const data = await api(`/exams/${slug}/sets`);
    state.setsExamSlug = slug;
    state.setsExamMeta = data.exam;
    state.availableSets = data.sets;
    state.screen = 'sets';
    render();
  }catch(err){
    if(err.status === 402){
      alert('Please enroll and complete payment before accessing this exam.');
      await loadExams();
      render();
      return;
    }
    alert(err.message || 'Could not load the practice sets for this exam.');
  }
}

function renderSets(){
  const wrap = el('div',{class:'select-wrap'});
  const meta = state.setsExamMeta;

  const backBtn = el('button',{class:'back-link'},['← Back to exams']);
  backBtn.addEventListener('click', ()=>{ state.screen='select'; render(); });
  wrap.appendChild(backBtn);

  wrap.appendChild(el('div',{class:'select-head'},[
    el('h1',{},[meta.name]),
    el('p',{},['Pick a practice set below. Each set has its own ' + (new Set(state.availableSets.map(x => x.questionCount)).size === 1 ? state.availableSets[0].questionCount + ' ' : '') + 'questions, so retaking the exam with a different set gives you fresh material to practice with.'])
  ]));
  if(meta.sections && meta.sections.length){
    wrap.appendChild(el('div',{class:'sections-info'},[
      el('p',{},['Every set has ' + meta.sections.length + ' sections, taken in this order. Each section has its own timer: when it runs out you move on to the next section automatically, and you can’t go back to a finished section.']),
      el('ol',{class:'sections-list'}, meta.sections.map(sec => el('li',{},[el('b',{},[sec.name]), ' · ' + sec.questions + ' questions · ' + sec.minutes + ' min']))),
      markingNote(meta.marking)
    ]));
  } else if(meta.marking){
    wrap.appendChild(el('div',{class:'sections-info'},[markingNote(meta.marking)]));
  }

  const grid = el('div',{class:'cert-grid'});
  state.availableSets.forEach(s=>{
    const isLocked = !!s.locked;
    const startBtn = el('button',{
      class: isLocked ? 'btn btn-ghost' : 'btn btn-primary',
      disabled: isLocked ? 'disabled' : undefined
    },[isLocked ? 'Locked' : (s.attemptCount > 0 ? 'Retake this set' : 'Start this set')]);
    if(!isLocked){
      startBtn.addEventListener('click', ()=> startExam(state.setsExamSlug, s.setNumber));
    }

    const best = s.bestScorePct !== null && s.bestScorePct !== undefined ? s.bestScorePct : null;
    const card = el('div',{class:'cert-card set-card'+(isLocked ? ' locked-card' : ''), style:`--c:${safeColor(meta.color)}`},[
      el('div',{class:'cert-top-row'},[
        el('div',{class:'cert-badge'},[`S${s.setNumber}`]),
        isLocked ? el('span',{class:'set-state locked'},[icon(ICON_LOCK, 14), 'Locked'])
          : best !== null && best >= meta.passPct ? el('span',{class:'set-state passed'},[icon(ICON_CHECK, 14), 'Passed'])
          : state.availableSets.some(x => x.locked) ? el('span',{class:'set-state open'},['Unlocked']) : null
      ]),
      el('h3',{class:'cert-name'},[`Set ${s.setNumber}`]),
      el('div',{class:'cert-meta'},[
        el('span',{},[el('b',{},[String(s.questionCount)]), 'questions']),
        el('span',{},[el('b',{},[s.bestScorePct!==null ? s.bestScorePct+'%' : '—']), 'best score']),
        el('span',{},[el('b',{},[String(s.attemptCount)]), s.attemptCount===1 ? 'attempt' : 'attempts'])
      ]),
      el('div',{class:'set-bar', title:'Best score'},[ el('span',{style:`width:${best||0}%`}), el('i',{style:`left:${meta.passPct}%`}) ]),
      isLocked ? el('p',{class:'lock-note'},[`Pass Set ${s.setNumber-1} (score ≥ ${meta.passPct}%) to unlock this set.`]) : null,
      startBtn
    ]);
    grid.appendChild(card);
  });
  wrap.appendChild(grid);
  return wrap;
}

async function loadHistory(){
  try{
    const data = await api('/exams/attempts/mine');
    state.myAttempts = data.attempts;
    state.screen = 'history';
    render();
  }catch(err){
    alert(err.message || 'Could not load your exam history.');
  }
}

function fmtDate(iso){
  if(!iso) return '—';
  const d = new Date(iso.replace(' ', 'T') + 'Z');
  if(isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year:'numeric', month:'short', day:'numeric' }) + ' '
       + d.toLocaleTimeString(undefined, { hour:'2-digit', minute:'2-digit' });
}

function renderHistory(){
  const wrap = el('div',{class:'select-wrap'});

  const backBtn = el('button',{class:'back-link'},['← Back to exams']);
  backBtn.addEventListener('click', ()=>{ state.screen='select'; render(); });
  wrap.appendChild(backBtn);

  wrap.appendChild(el('div',{class:'select-head'},[
    el('h1',{},['My results']),
    el('p',{},['Every completed attempt across every exam and practice set, most recent first.'])
  ]));

  if(!state.myAttempts.length){
    wrap.appendChild(el('p',{class:'no-results'},['You haven’t completed any exams yet. Once you finish one, it’ll show up here.']));
    return wrap;
  }

  const totalAttempts = state.myAttempts.length;
  const totalPassed = state.myAttempts.filter(a=>a.passed).length;
  const avgScore = Math.round(state.myAttempts.reduce((sum,a)=>sum+a.scorePct,0) / totalAttempts);

  wrap.appendChild(el('div',{class:'history-stats'},[
    el('div',{},[el('b',{},[String(totalAttempts)]), el('span',{},['Attempts'])]),
    el('div',{},[el('b',{},[String(totalPassed)]), el('span',{},['Passed'])]),
    el('div',{},[el('b',{},[avgScore+'%']), el('span',{},['Average score'])])
  ]));

  const table = el('div',{class:'history-table'});
  state.myAttempts.forEach(a=>{
    const row = el('div',{class:'history-row'},[
      el('div',{class:'history-cell history-exam'},[
        el('span',{class:'history-badge', style:`--c:${safeColor(a.color)}`},[a.shortLabel]),
        el('span',{},[a.examName, ' — Set ', String(a.setNumber)])
      ]),
      el('div',{class:'history-cell'},[fmtDate(a.finishedAt)]),
      el('div',{class:'history-cell history-score'},[a.marks !== null && a.marks !== undefined ? `${fmtMarks(a.marks)}/${a.maxMarks} marks (${a.scorePct}%)` : `${a.correctCount}/${a.total} (${a.scorePct}%)`]),
      el('div',{class:'history-cell'},[
        el('span',{class:'pass-tag '+(a.passed?'pass':'fail')},[a.passed ? 'PASS' : 'FAIL'])
      ])
    ]);
    table.appendChild(row);
  });
  wrap.appendChild(table);

  return wrap;
}

async function startExam(slug, setNumber){
  try{
    const data = await api(`/exams/${slug}/start`, { method:'POST', body:{ setNumber } });
    state.attemptId = data.attemptId;
    state.examMeta = data.exam;
    state.examSetNumber = data.setNumber;
    state.questions = data.questions;
    state.current = 0;
    state.answers = {};
    state.visitedIds = {};
    state.skippedIds = {};
    state.sections = buildSections(data.sections, data.questions);
    state.sectionIdx = 0;
    state.sectionNotice = '';
    state.secondsLeft = state.sections ? state.sections[0].minutes * 60 : data.exam.durationMinutes * 60;
    state.screen = 'exam';
    render();
    startTimer();
  }catch(err){
    if(err.status === 402){
      alert('Please enroll and complete payment before starting this exam.');
      await loadExams();
      state.screen = 'select';
      render();
      return;
    }
    if(err.status === 423){
      alert(err.message || 'That set is locked until you pass the previous one.');
      await loadSets(slug);
      return;
    }
    alert(err.message || 'Could not start the exam.');
  }
}

// ---- Timed sections: each section has its own clock, and a finished section can't be reopened ----
// Adds each section's question range: { name, minutes, start, end } (end exclusive).
function buildSections(list, questions){
  if(!list || !list.length) return null;
  let start = 0;
  return list.map(sec => {
    const r = { name: sec.name, minutes: sec.minutes, start, end: start + sec.questionCount };
    start = r.end;
    return r;
  }).filter(r => r.end <= questions.length);
}
function currentSection(){ return state.sections ? state.sections[state.sectionIdx] : null; }
// The questions the student can move between right now (the current section, or the whole set).
function visibleRange(){
  const sec = currentSection();
  return sec ? { start: sec.start, end: sec.end } : { start: 0, end: state.questions.length };
}
function isLastSection(){ return !state.sections || state.sectionIdx === state.sections.length - 1; }
// Moves on to the next section (when its time runs out, or the student finishes it early).
function nextSection(timedOut){
  const done = currentSection();
  state.sectionIdx++;
  const sec = currentSection();
  state.current = sec.start;
  state.secondsLeft = sec.minutes * 60;
  state.sectionNotice = timedOut ? 'Time is up for ' + done.name + '. ' + sec.name + ' has started.' : '';
  state.sectionNoticeAt = state.current;   // shown until the student moves to another question
  state.screen = 'exam';
  render();
  startTimer();
}
function sectionStrip(){
  if(!state.sections) return null;
  return el('div',{class:'section-strip', role:'list', 'aria-label':'Exam sections'}, state.sections.map((sec, i) => {
    const st = i < state.sectionIdx ? 'done' : i === state.sectionIdx ? 'current' : 'upcoming';
    return el('div',{class:'section-step ' + st, role:'listitem', 'aria-current': st === 'current' ? 'step' : undefined},[
      el('b',{},[sec.name]),
      el('span',{},[(sec.end - sec.start) + ' Qs · ' + sec.minutes + ' min' + (st === 'done' ? ' · done' : '')])
    ]);
  }));
}
function questionImage(src){
  return src ? el('img',{class:'q-image', src, alt:'Question figure', loading:'lazy'}) : null;
}

function startTimer(){
  clearInterval(state.timerHandle);
  state.timerHandle = setInterval(()=>{
    state.secondsLeft--;
    if(state.secondsLeft <= 0){
      state.secondsLeft = 0;
      clearInterval(state.timerHandle);
      if(!isLastSection()) nextSection(true);
      else submitExam();
      return;
    }
    const timerEl = document.querySelector('.timer');
    if(timerEl){
      const label = timerEl.querySelector('.time-label');
      if(label) label.textContent = fmtTime(state.secondsLeft);
      if(state.secondsLeft <= 60) timerEl.classList.add('warn');
    }
  }, 1000);
}

function questionStatus(q){
  if(state.answers[q.id] !== undefined) return 'answered';
  if(state.skippedIds[q.id]) return 'skipped';
  if(state.visitedIds[q.id]) return 'not-answered';
  return 'not-visited';
}

function goToQuestion(index){
  state.current = index;
  render();
}

// Marking schemes (e.g. VITEEE +4 / −1 / 0). Exams without one are scored by percentage correct.
function signedMarks(n){ return n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '0'; }
function fmtMarks(n){ return n < 0 ? '−' + Math.abs(n) : String(n); }   // a total, with a real minus sign
function markingText(m){
  return signedMarks(m.correct) + ' for a correct answer, ' + signedMarks(m.wrong) + ' for a wrong answer, ' +
    signedMarks(m.unanswered) + ' for one left unanswered.';
}
function markingNote(m){
  if(!m) return null;
  return el('p',{class:'marking-note'},[
    el('b',{},['Marking: ']), markingText(m),
    m.wrong < 0 ? ' Wrong answers lose marks, so leave a question blank rather than guess blindly.' : ''
  ]);
}

function timerNode(){
  const sec = currentSection();
  return el('div',{class:`timer${state.secondsLeft<=60?' warn':''}`, title: sec ? 'Time left for ' + sec.name : 'Time left'},[
    el('span',{class:'dot'}), sec ? el('span',{class:'timer-section'},[sec.name]) : null, el('span',{class:'time-label'},[fmtTime(state.secondsLeft)])
  ]);
}

function renderExam(){
  const bank = state.examMeta;
  const range = visibleRange();
  if(state.current < range.start || state.current >= range.end) state.current = range.start;
  const q = state.questions[state.current];
  const sec = currentSection();
  const shown = state.questions.slice(range.start, range.end);
  state.visitedIds[q.id] = true; // mark visited as soon as it's shown

  const wrap = el('div',{class:'exam-wrap'});

  wrap.appendChild(el('div',{class:'exam-bar'},[
    el('div',{class:'exam-title'},[el('span',{class:'exam-title-badge', style:`--c:${safeColor(bank.color)}`},[bank.shortLabel || bank.short_label || 'Exam']), el('span',{},['Now taking ', el('b',{},[bank.name]), state.examSetNumber ? ` — Set ${state.examSetNumber}` : ''])]),
    timerNode()
  ]));
  if(sec) wrap.appendChild(sectionStrip());
  if(state.sectionNotice && state.sectionNoticeAt === state.current){
    wrap.appendChild(el('div',{class:'section-notice', role:'status'},[state.sectionNotice]));
  }

  const answeredCount = shown.filter(qq => state.answers[qq.id] !== undefined).length;
  wrap.appendChild(el('div',{class:'cert-progress', title: answeredCount + ' of ' + shown.length + ' answered'},[
    el('span',{style:`width:${(answeredCount/shown.length*100).toFixed(1)}%`})
  ]));
  const layout = el('div',{class:'exam-layout'});

  // ---- left sidebar: question palette ----
  const sidebar = el('div',{class:'question-sidebar'});
  sidebar.appendChild(el('div',{class:'sidebar-heading'},[sec ? sec.name + ' questions' : 'Questions']));

  const legend = el('div',{class:'palette-legend'},[
    el('span',{},[el('i',{class:'dot-answered'}), 'Answered']),
    el('span',{},[el('i',{class:'dot-skipped'}), 'Skipped']),
    el('span',{},[el('i',{class:'dot-not-answered'}), 'Visited']),
    el('span',{},[el('i',{class:'dot-not-visited'}), 'Not visited'])
  ]);
  sidebar.appendChild(legend);

  const paletteGrid = el('div',{class:'palette-grid'});
  shown.forEach((qq,k)=>{
    const i = range.start + k;
    const status = questionStatus(qq);
    const btn = el('button',{class:`palette-item ${status}${i===state.current?' current':''}`, type:'button'},[String(k+1)]);
    btn.addEventListener('click', ()=>goToQuestion(i));
    paletteGrid.appendChild(btn);
  });
  sidebar.appendChild(paletteGrid);

  const reviewBtn = el('button',{class:'btn btn-ghost', style:'width:100%;margin-top:1rem;'},[sec && !isLastSection() ? 'Review & finish section' : 'Review & submit']);
  reviewBtn.addEventListener('click', goToReview);
  sidebar.appendChild(reviewBtn);

  const exitBtn = el('button',{class:'btn btn-danger', style:'width:100%;margin-top:.6rem;'},['Exit exam']);
  exitBtn.addEventListener('click', exitExam);
  sidebar.appendChild(exitBtn);

  layout.appendChild(sidebar);

  // ---- main question panel ----
  const body = el('div',{class:'exam-body'});
  const panel = el('div',{class:'question-panel'});
  panel.appendChild(el('div',{class:'q-index'},[(sec ? sec.name.toUpperCase() + ' · ' : '') + `QUESTION ${state.current-range.start+1} OF ${shown.length}`]));
  if(q.text) panel.appendChild(el('div',{class:'q-text'},[q.text]));
  if(q.image) panel.appendChild(questionImage(q.image));

  const optionsWrap = el('div',{class:'options'});
  q.options.forEach((opt, idx)=>{
    const selected = state.answers[q.id] === idx;
    const optBtn = el('button',{class:'option'+(selected?' selected':''), type:'button'},[
      el('span',{class:'option-mark'},[String.fromCharCode(65+idx)]),
      el('span',{},[opt])
    ]);
    optBtn.addEventListener('click', ()=>{
      state.answers[q.id] = idx;
      delete state.skippedIds[q.id]; // picking an answer un-skips it
      render();
    });
    optionsWrap.appendChild(optBtn);
  });
  panel.appendChild(optionsWrap);

  const nav = el('div',{class:'exam-nav'});
  const prevBtn = el('button',{class:'btn btn-ghost'},['Previous']);
  if(state.current === range.start){ prevBtn.setAttribute('disabled','disabled'); prevBtn.style.opacity='.4'; }
  prevBtn.addEventListener('click', ()=>{ if(state.current>range.start){ state.current--; render(); } });

  const isLast = state.current === range.end - 1;

  const skipBtn = el('button',{class:'btn btn-ghost'},['Skip question']);
  skipBtn.addEventListener('click', ()=>{
    delete state.answers[q.id];
    state.skippedIds[q.id] = true;
    if(isLast) goToReview(); else { state.current++; render(); }
  });

  const nextBtn = el('button',{class:'btn btn-primary'},[isLast ? (sec ? 'Review ' + sec.name : 'Review answers') : 'Next question']);
  nextBtn.addEventListener('click', ()=>{ if(isLast) goToReview(); else { state.current++; render(); } });

  nav.appendChild(prevBtn);
  nav.appendChild(el('div',{class:'spacer'}));
  nav.appendChild(skipBtn);
  nav.appendChild(nextBtn);
  panel.appendChild(nav);

  body.appendChild(panel);
  layout.appendChild(body);
  wrap.appendChild(layout);
  return wrap;
}

function goToReview(){
  state.screen = 'review';
  render();
}

function exitExam(){
  const ok = window.confirm('Exit this exam? Your progress on this set won’t be saved, and you can start it again later.');
  if(!ok) return;
  const slug = discardExam();
  if(slug) loadSets(slug);
  else { state.screen = 'select'; render(); }
}
// Drops the exam in progress without saving it. Returns the exam's slug.
function discardExam(){
  clearInterval(state.timerHandle);
  const slug = state.setsExamSlug || (state.examMeta && state.examMeta.slug);
  state.attemptId = null;
  state.examMeta = null;
  state.examSetNumber = null;
  state.questions = [];
  state.current = 0;
  state.answers = {};
  state.visitedIds = {};
  state.skippedIds = {};
  state.sections = null;
  state.sectionIdx = 0;
  state.sectionNotice = '';
  return slug;
}

function renderReview(){
  const bank = state.examMeta;
  const sec = currentSection();
  const range = visibleRange();
  const shown = state.questions.slice(range.start, range.end);
  const finishingSection = sec && !isLastSection();
  const wrap = el('div',{class:'exam-wrap'});

  wrap.appendChild(el('div',{class:'exam-bar'},[
    el('div',{class:'exam-title'},['Reviewing ', el('b',{},[bank.name]), state.examSetNumber ? ` — Set ${state.examSetNumber}` : '']),
    timerNode()
  ]));
  if(sec) wrap.appendChild(sectionStrip());

  const body = el('div',{class:'exam-body'});
  const panel = el('div',{class:'question-panel', style:'max-width:800px;'});

  const counts = { answered:0, skipped:0, 'not-answered':0, 'not-visited':0 };
  shown.forEach(q => counts[questionStatus(q)]++);

  panel.appendChild(el('div',{class:'q-index'},[finishingSection ? 'BEFORE YOU MOVE ON' : 'BEFORE YOU SUBMIT']));
  panel.appendChild(el('div',{class:'q-text', style:'font-size:1.15rem;'},[sec ? 'Review your ' + sec.name + ' answers' : 'Review your answers']));
  if(finishingSection){
    panel.appendChild(el('p',{class:'section-hint'},['Once you start ' + state.sections[state.sectionIdx + 1].name + ', you can’t come back to ' + sec.name + '. Time you don’t use here is not carried over.']));
  }

  panel.appendChild(el('div',{class:'review-summary'},[
    el('div',{class:'review-stat answered'},[el('b',{},[String(counts.answered)]), el('span',{},['Answered'])]),
    el('div',{class:'review-stat skipped'},[el('b',{},[String(counts.skipped)]), el('span',{},['Skipped'])]),
    el('div',{class:'review-stat not-answered'},[el('b',{},[String(counts['not-answered'])]), el('span',{},['Visited, no answer'])]),
    el('div',{class:'review-stat not-visited'},[el('b',{},[String(counts['not-visited'])]), el('span',{},['Not visited'])])
  ]));

  const missed = counts.skipped + counts['not-answered'] + counts['not-visited'];
  if(bank.marking) panel.appendChild(markingNote(bank.marking));
  if(missed > 0){
    panel.appendChild(el('div',{class:'review-warning'},[
      `You have ${missed} question${missed===1?'':'s'} without an answer. Tap any number below to go back and answer it, or submit as-is.`
    ]));
  }

  const paletteGrid = el('div',{class:'palette-grid', style:'margin:1.25rem 0 1.75rem;'});
  shown.forEach((qq,k)=>{
    const status = questionStatus(qq);
    const btn = el('button',{class:`palette-item ${status}`, type:'button'},[String(k+1)]);
    btn.addEventListener('click', ()=>{ state.current = range.start + k; state.screen = 'exam'; render(); });
    paletteGrid.appendChild(btn);
  });
  panel.appendChild(paletteGrid);

  const nav = el('div',{class:'exam-nav'});
  const backBtn = el('button',{class:'btn btn-ghost'},[sec ? '← Back to ' + sec.name : '← Back to exam']);
  backBtn.addEventListener('click', ()=>{ state.screen='exam'; render(); });
  const exitBtn = el('button',{class:'btn btn-danger'},['Exit exam']);
  exitBtn.addEventListener('click', exitExam);
  const submitBtn = el('button',{class:'btn btn-primary'},[finishingSection ? 'Finish section & start ' + state.sections[state.sectionIdx + 1].name : 'Submit exam']);
  submitBtn.addEventListener('click', ()=>{
    if(finishingSection){
      const ok = window.confirm((missed > 0 ? `You still have ${missed} question${missed===1?'':'s'} without an answer in ${sec.name}. ` : '') + `Move on to ${state.sections[state.sectionIdx + 1].name}? You can’t come back to ${sec.name}.`);
      if(ok) nextSection(false);
      return;
    }
    if(missed > 0){
      const ok = window.confirm(`You still have ${missed} question${missed===1?'':'s'} without an answer. Submit anyway?`);
      if(!ok) return;
    }
    submitExam();
  });
  nav.appendChild(backBtn);
  nav.appendChild(exitBtn);
  nav.appendChild(el('div',{class:'spacer'}));
  nav.appendChild(submitBtn);
  panel.appendChild(nav);

  body.appendChild(panel);
  wrap.appendChild(body);
  return wrap;
}

async function submitExam(){
  clearInterval(state.timerHandle);
  try{
    const data = await api(`/exams/attempts/${state.attemptId}/submit`, { method:'POST', body:{ answers: state.answers } });
    state.results = data;
    state.myReview = undefined;   // re-check: finishing a set is what unlocks rating
    state.screen = 'results';
    render();
  }catch(err){
    alert(err.message || 'Could not submit the exam.');
  }
}

// ---- "Share your score": WhatsApp, LinkedIn, X, copy link, and the phone's own share sheet ----
// The link opens /exam/<slug>, which the server sends with a link preview naming the exam.
function shareScoreText(r){
  const score = r.marking ? `${fmtMarks(r.marks)}/${r.maxMarks} marks` : `${r.scorePct}% (${r.correctCount}/${r.total})`;
  return `I scored ${score} on the free ${r.examName} mock test on CertBench${r.passed ? ' and passed!' : '.'} Try it free:`;
}
function shareExamUrl(slug){
  let origin = '';
  try{ origin = window.location.origin; }catch(e){}
  return origin + '/exam/' + encodeURIComponent(slug);
}
async function copyText(text){
  try{
    if(navigator.clipboard && navigator.clipboard.writeText){ await navigator.clipboard.writeText(text); return true; }
  }catch(e){}
  // Fallback for browsers without the clipboard API (or without permission).
  try{
    const ta = el('textarea',{readonly:'', style:'position:fixed;top:-1000px;opacity:0'});
    ta.value = text; document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  }catch(e){ return false; }
}
const SHARE_ICONS = {
  share: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>',
  whatsapp: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 11.9 11.9 0 0 0 4.6 4c1.7.7 2.4.8 3.2.7.5-.1 1.5-.6 1.8-1.2.2-.6.2-1.1.1-1.2l-.5-.2z"/></svg>',
  linkedin: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M4.98 3.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM3 9.5h4V21H3zM9.5 9.5h3.8v1.6h.1c.5-1 1.8-2 3.8-2 4 0 4.8 2.6 4.8 6V21h-4v-5.2c0-1.2 0-2.9-1.8-2.9s-2 1.4-2 2.8V21h-4z"/></svg>',
  x: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M17.8 3h3.1l-6.8 7.8 8 10.2h-6.3l-4.9-6.4L5.3 21H2.2l7.3-8.3L1.8 3h6.4l4.4 5.9zm-1.1 16.2h1.7L7.4 4.7H5.6z"/></svg>',
  link: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>'
};
function renderShareScore(r, slug){
  const text = shareScoreText(r);
  const url = shareExamUrl(slug);
  const full = text + ' ' + url;
  const note = el('p',{class:'share-note', role:'status', 'aria-live':'polite'});
  let noteTimer = null;
  function say(msg){
    note.textContent = msg;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(()=>{ note.textContent = ''; }, 4000);
  }
  function linkBtn(cls, label, ic, href, onClick){
    const a = el('a',{class:'share-btn ' + cls, href, target:'_blank', rel:'noopener noreferrer', 'aria-label':'Share on ' + label},[
      el('span',{class:'share-ic', html: ic}), label
    ]);
    if(onClick) a.addEventListener('click', onClick);
    return a;
  }
  const buttons = el('div',{class:'share-buttons'});
  // Phones (and some computers) have a built-in share sheet: offer it first.
  if(navigator.share){
    const native = el('button',{class:'share-btn share-native', type:'button'},[ el('span',{class:'share-ic', html: SHARE_ICONS.share}), 'Share…' ]);
    native.addEventListener('click', async ()=>{
      try{ await navigator.share({ title: 'My ' + r.examName + ' mock test score', text, url }); }
      catch(e){ /* closed the share sheet: nothing to do */ }
    });
    buttons.appendChild(native);
  }
  buttons.appendChild(linkBtn('share-whatsapp', 'WhatsApp', SHARE_ICONS.whatsapp,
    'https://wa.me/?text=' + encodeURIComponent(full)));
  // LinkedIn only takes a link, so copy the message too, ready to paste into the post.
  buttons.appendChild(linkBtn('share-linkedin', 'LinkedIn', SHARE_ICONS.linkedin,
    'https://www.linkedin.com/sharing/share-offsite/?url=' + encodeURIComponent(url),
    ()=>{ copyText(full).then(ok => { if(ok) say('Message copied. Paste it into your LinkedIn post.'); }); }));
  buttons.appendChild(linkBtn('share-x', 'X', SHARE_ICONS.x,
    'https://x.com/intent/post?text=' + encodeURIComponent(text) + '&url=' + encodeURIComponent(url)));
  const copy = el('button',{class:'share-btn share-copy', type:'button'},[ el('span',{class:'share-ic', html: SHARE_ICONS.link}), 'Copy link' ]);
  copy.addEventListener('click', async ()=>{
    say(await copyText(full) ? 'Copied! Paste it anywhere to share.' : 'Could not copy. Select the link above instead.');
  });
  buttons.appendChild(copy);

  return el('div',{class:'share-score'},[
    el('div',{class:'share-head'},[
      el('h3',{},['Share your score']),
      el('p',{},[r.passed ? 'Nice work! Let your friends know and challenge them to beat it.' : 'Challenge your friends to try the same free mock test.'])
    ]),
    el('p',{class:'share-preview'},[text + ' ', el('span',{class:'share-url'},[url])]),
    buttons,
    note
  ]);
}

function renderResults(){
  const r = state.results;
  const total = r.total, correctCount = r.correctCount, pct = r.scorePct, pass = r.passed;
  const incorrect = total - correctCount;
  const m = r.marking;   // a marking scheme (e.g. VITEEE +4 / −1 / 0), or null
  const circumference = 2*Math.PI*50;
  const dash = circumference * (pct/100);
  const ringColor = pass ? 'var(--success)' : 'var(--danger)';

  if(pass) celebrateSuccess(r.attemptId);

  const wrap = el('div',{class:'results-wrap'});

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS,'svg');
  svg.setAttribute('width','116'); svg.setAttribute('height','116'); svg.setAttribute('viewBox','0 0 116 116');
  const bg = document.createElementNS(svgNS,'circle');
  bg.setAttribute('cx','58'); bg.setAttribute('cy','58'); bg.setAttribute('r','50');
  bg.setAttribute('fill','none'); bg.setAttribute('stroke','var(--hairline)'); bg.setAttribute('stroke-width','10');
  const fg = document.createElementNS(svgNS,'circle');
  fg.setAttribute('cx','58'); fg.setAttribute('cy','58'); fg.setAttribute('r','50');
  fg.setAttribute('fill','none'); fg.setAttribute('stroke',ringColor); fg.setAttribute('stroke-width','10');
  fg.setAttribute('stroke-linecap', pct > 0 ? 'round' : 'butt');
  fg.setAttribute('stroke-dasharray', `${dash} ${circumference}`);
  svg.appendChild(bg); svg.appendChild(fg);

  const ring = el('div',{class:'score-ring'},[svg, el('div',{class:'pct'},[pct+'%', el('small',{},['score'])])]);
  const info = el('div',{class:'score-info'},[
    el('div',{class:'pass-tag '+(pass?'pass':'fail')},[pass ? 'PASS' : 'FAIL']),
    el('h2',{},[r.examName]),
    m ? el('p',{class:'marks-line'},[el('b',{},[fmtMarks(r.marks)]), ' / ' + r.maxMarks + ' marks']) : null,
    el('p',{},[pass ? 'You met the passing threshold for this mock exam.'
      : m ? `You needed ${r.passPct}% of the marks (${Math.ceil(r.maxMarks * r.passPct / 100)} / ${r.maxMarks}) to pass.`
      : `You did not reach the ${r.passPct}% passing threshold this time.`]),
    m ? el('div',{class:'score-stats'},[
      el('div',{},[el('b',{},[String(correctCount)]), el('span',{},['Correct (' + signedMarks(m.correct) + ' each)'])]),
      el('div',{},[el('b',{},[String(r.wrongCount)]), el('span',{},['Wrong (' + signedMarks(m.wrong) + ' each)'])]),
      el('div',{},[el('b',{},[String(r.unansweredCount)]), el('span',{},['Unanswered (' + signedMarks(m.unanswered) + ')'])]),
      el('div',{},[el('b',{},[String(total)]), el('span',{},['Questions'])])
    ]) : el('div',{class:'score-stats'},[
      el('div',{},[el('b',{},[String(correctCount)]), el('span',{},['Correct'])]),
      el('div',{},[el('b',{},[String(incorrect)]), el('span',{},['Incorrect'])]),
      el('div',{},[el('b',{},[String(total)]), el('span',{},['Total'])])
    ])
  ]);
  wrap.appendChild(el('div',{class:'score-panel ' + (pass ? 'is-pass' : 'is-fail')},[ring, info]));
  if(state.examMeta && state.examMeta.slug) wrap.appendChild(renderShareScore(r, state.examMeta.slug));
  if(r.sections && r.sections.length){
    wrap.appendChild(el('div',{class:'section-scores'}, r.sections.map(sc => {
      const withMarks = sc.marks !== undefined && sc.marks !== null;
      const sp = withMarks ? (sc.maxMarks ? Math.max(0, Math.round(sc.marks / sc.maxMarks * 100)) : 0)
                           : (sc.total ? Math.round(sc.correct / sc.total * 100) : 0);
      return el('div',{class:'section-score'},[
        el('b',{},[sc.name]),
        withMarks ? el('span',{class:'section-marks'},[fmtMarks(sc.marks) + ' / ' + sc.maxMarks + ' marks']) : null,
        el('span',{},[withMarks ? `${sc.correct} correct · ${sc.wrong} wrong · ${sc.unanswered} unanswered` : sc.correct + ' / ' + sc.total + ' correct']),
        el('div',{class:'set-bar', title: sp + '%'},[ el('span',{style:`width:${sp}%`}) ])
      ]);
    })));
  }
  wrap.appendChild(renderMyReview());

  wrap.appendChild(el('div',{class:'review-head'},[ el('h3',{},['Answer breakdown']) ]));
  let lastSection = null, n = 0;
  r.detail.forEach((d)=>{
    if(d.section && d.section !== lastSection){
      lastSection = d.section; n = 0;
      wrap.appendChild(el('h4',{class:'review-section-head'},[d.section]));
    }
    n++;
    const item = el('div',{class:'review-item '+(d.isCorrect?'correct':'incorrect')});
    item.appendChild(el('p',{class:'review-q'},[`${n}. ${d.text || ''}`]));
    if(d.image) item.appendChild(questionImage(d.image));
    const unanswered = d.selectedIndex===null||d.selectedIndex===undefined;
    const yourText = unanswered ? 'No answer selected' : d.options[d.selectedIndex];
    item.appendChild(el('div',{class:'review-row your '+(d.isCorrect?'right':'wrong')},[
      el('span',{class:'lbl'},['Your answer']), el('span',{},[yourText, d.isCorrect ? '  ✓' : '  ✗']),
      m ? el('span',{class:'q-marks'},[signedMarks(d.isCorrect ? m.correct : unanswered ? m.unanswered : m.wrong)]) : null
    ]));
    if(!d.isCorrect){
      item.appendChild(el('div',{class:'review-row correctans'},[
        el('span',{class:'lbl'},['Correct answer']), el('span',{},[d.options[d.correctIndex]])
      ]));
    }
    if(d.explanation){
      item.appendChild(el('div',{class:'review-why'},[
        el('span',{class:'lbl'},[d.isCorrect ? 'Why it’s correct' : 'Why']), el('p',{},[d.explanation])
      ]));
    }
    wrap.appendChild(item);
  });

  const actions = el('div',{class:'results-actions'},[
    el('button',{class:'btn btn-primary'},['Retake this set']),
    el('button',{class:'btn btn-ghost'},['Choose another set']),
    el('button',{class:'btn btn-ghost'},['Choose another exam']),
    el('button',{class:'btn btn-danger'},['Sign out'])
  ]);
  actions.children[0].addEventListener('click', ()=>startExam(state.examMeta.slug, state.examSetNumber));
  actions.children[1].addEventListener('click', ()=>loadSets(state.examMeta.slug));
  actions.children[2].addEventListener('click', ()=>{ state.screen='select'; render(); });
  actions.children[3].addEventListener('click', signOut);
  wrap.appendChild(actions);

  return wrap;
}

function signOut(){
  clearInterval(state.timerHandle);
  safeRemoveLS('certbench-token');
  state = Object.assign({}, state, {
    screen:'login', token:null, currentUser:null,
    setsExamSlug:null, setsExamMeta:null, availableSets:[],
    attemptId:null, examMeta:null, examSetNumber:null, questions:[], current:0, answers:{},
    visitedIds:{}, skippedIds:{}, sections:null, sectionIdx:0, sectionNotice:'',
    results:null, myAttempts:[], examSearch:'', examCat:'all', myReview:undefined, canReview:false,
    resetToken:null, resetEmail:'', resetError:'', resetOtp:null, forgotError:'', forgotNotice:'',
    loginError:'', loginNotice:'', registerError:'', regDraft:null, regVerify:null,
    cart:[], cartBusy:false, cartError:'', cartNotice:'',
    pass:null, plans:null, planBusy:false, planError:'', planNotice:''
  });
  render();
  loadLandingExams();
}

// The login ended while the site was open (it ran out, the password was changed, or it was
// signed out in another tab): show the sign-in screen with a note saying why.
function sessionEnded(){
  if(!state.currentUser) return;
  signOut();
  state.loginNotice = 'Your session has ended. Please sign in again.';
  render();
}

/* ============ BROWSER BACK / FORWARD ============ */
// Each screen gets a browser history entry, so Back moves to the previous screen inside the site
// instead of leaving it. Signing in or out replaces the entry, and Back never shows a signed-in
// screen after signing out (or the sign-in screens while signed in).
const SIGNED_OUT_SCREENS = ['landing', 'login', 'register', 'verify-reg', 'forgot', 'reset'];
function isSignedInScreen(screen){ return screen !== 'loading' && SIGNED_OUT_SCREENS.indexOf(screen) === -1; }
function isExamScreen(screen){ return screen === 'exam' || screen === 'review'; }
let restoringHistory = false;
function historyEntry(){ return { cb: state.screen, slug: state.screen === 'sets' ? state.setsExamSlug : null }; }
function recordScreenChange(prev){
  if(restoringHistory) return;
  const cur = state.screen;
  if(cur === 'loading') return;
  const replace = !prev || prev === 'loading'
    || isSignedInScreen(prev) !== isSignedInScreen(cur)   // signed in or out
    || (isExamScreen(prev) && (isExamScreen(cur) || cur === 'results'));   // inside one exam, or it was just submitted
  try{
    if(replace) window.history.replaceState(historyEntry(), '');
    else window.history.pushState(historyEntry(), '');
  }catch(e){}
}
window.addEventListener('popstate', async function(e){
  const entry = e.state;
  if(!entry || !entry.cb) return;   // not one of ours (e.g. a #section link)
  if(isExamScreen(state.screen) && !isExamScreen(entry.cb)){
    const ok = window.confirm('Leave the exam? Your answers on this set will be lost.');
    if(!ok){ try{ window.history.pushState(historyEntry(), ''); }catch(err){} return; }
    discardExam();
  }
  const signedIn = !!state.currentUser;
  let screen = entry.cb;
  if(signedIn && !isSignedInScreen(screen)) screen = 'select';
  else if(!signedIn && isSignedInScreen(screen)) screen = 'login';
  else if(isExamScreen(screen) && !isExamScreen(state.screen)) screen = entry.slug || state.setsExamSlug ? 'sets' : 'select';   // that exam is over
  else if(screen === 'results' && !state.results) screen = 'select';
  else if(screen === 'verify-reg' && !state.regVerify) screen = 'register';
  else if(screen === 'reset' && !state.resetToken) screen = 'forgot';
  restoringHistory = true;
  try{
    const slug = entry.slug || state.setsExamSlug;
    if(screen === 'sets' && slug && (slug !== state.setsExamSlug || !state.setsExamMeta)) await loadSets(slug);
    else if(screen === 'sets' && !slug){ state.screen = 'select'; render(); }
    else { state.screen = screen; render(); }
  } finally {
    restoringHistory = false;
  }
  if(state.screen !== entry.cb){ try{ window.history.replaceState(historyEntry(), ''); }catch(err){} }
});
// Reloading or closing the tab during a timed exam asks first.
window.addEventListener('beforeunload', function(e){
  if(isExamScreen(state.screen) && state.attemptId){ e.preventDefault(); e.returnValue = ''; }
});
// Signed out (or renewed) in another tab.
window.addEventListener('storage', function(e){
  if(e.key !== 'certbench-token') return;
  if(!e.newValue){ if(state.currentUser) sessionEnded(); }
  else if(state.token && e.newValue !== state.token) state.token = e.newValue;
});
// A page brought back by Back/Forward from the browser's cache: check the login is still there.
window.addEventListener('pageshow', function(e){
  if(e.persisted && state.currentUser && !safeGetLS('certbench-token')) sessionEnded();
});

/* ============ RENDER ============ */
let lastRenderedScreen = null;
function render(){
  root.innerHTML = '';
  // A new screen opens at the top, not at the scroll position of the one before it.
  const screenChanged = state.screen !== lastRenderedScreen;
  if(screenChanged) recordScreenChange(lastRenderedScreen);
  lastRenderedScreen = state.screen;
  const container = el('div',{});
  container.style.display='flex'; container.style.flexDirection='column'; container.style.minHeight='100vh';
  if(state.screen !== 'landing') container.appendChild(topbar());

  const main = el('main',{});
  if(state.screen === 'loading') main.appendChild(renderLoading());
  else if(state.screen === 'landing') main.appendChild(renderLanding());
  else if(state.screen === 'login') main.appendChild(renderLogin());
  else if(state.screen === 'register') main.appendChild(renderRegister());
  else if(state.screen === 'verify-reg') main.appendChild(renderRegVerify());
  else if(state.screen === 'forgot') main.appendChild(renderForgot());
  else if(state.screen === 'reset') main.appendChild(renderReset());
  else if(state.screen === 'select') main.appendChild(renderSelect());
  else if(state.screen === 'sets') main.appendChild(renderSets());
  else if(state.screen === 'history') main.appendChild(renderHistory());
  else if(state.screen === 'cart') main.appendChild(renderCart());
  else if(state.screen === 'exam') main.appendChild(renderExam());
  else if(state.screen === 'review') main.appendChild(renderReview());
  else if(state.screen === 'results') main.appendChild(renderResults());

  container.appendChild(main);
  if(state.screen !== 'landing'){
    container.appendChild(el('footer',{class:'app-foot'},['CertBench — practice mock exams. Not affiliated with Microsoft, AWS, or the Cloud Native Computing Foundation.']));
  }
  root.appendChild(container);
  // The chat helper (chat-widget.js) lives outside #root and shows itself only on some screens.
  window.certbenchScreen = { screen: state.screen, signedIn: !!state.currentUser };
  try{ document.dispatchEvent(new CustomEvent('certbench:screen', { detail: window.certbenchScreen })); }catch(e){}
  if(screenChanged) window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  const cu = state.currentUser;
  if(cu && !cu.accountType && !cu.isAdmin && state.screen === 'select') root.appendChild(renderAccountTypePrompt());

  if(state.screen === 'login'){ const f=document.getElementById('login-email'); if(f) f.focus(); }
  else if(state.screen === 'register'){ const f=document.getElementById('reg-name'); if(f) f.focus(); }
  else if(state.screen === 'forgot'){ const f=document.getElementById('forgot-email'); if(f) f.focus(); }
  else if(state.screen === 'reset'){ const f=document.getElementById('reset-code'); if(f) f.focus(); }
  else if(state.screen === 'verify-reg'){
    const v = state.regVerify || {};
    const bad = v.fieldErrors && (v.fieldErrors.emailCode ? 'reg-email-code' : v.fieldErrors.mobileCode ? 'reg-mobile-code' : null);
    const f = document.getElementById(bad || 'reg-email-code'); if(f) f.focus();
    // Count down the "Resend in 30s" buttons without redrawing the inputs.
    clearInterval(state.otpTickHandle);
    state.otpTickHandle = setInterval(function(){
      if(state.screen !== 'verify-reg' || !state.regVerify){ clearInterval(state.otpTickHandle); return; }
      document.querySelectorAll('.reg-resend-btn').forEach(function(btn){
        const ch = btn.getAttribute('data-channel');
        const left = Math.ceil(((state.regVerify.resendAt[ch]||0) - Date.now())/1000);
        if(left > 0){ btn.textContent = 'Resend in ' + left + 's'; btn.setAttribute('disabled','disabled'); }
        else if(btn.hasAttribute('disabled') && !state.busy){ btn.removeAttribute('disabled'); btn.textContent = ch === 'email' ? 'Resend email code' : 'Resend SMS code'; }
      });
    }, 1000);
  } else {
    clearInterval(state.otpTickHandle);
  }
}

/* ============ BOOT ============ */
function registerServiceWorker(){
  if('serviceWorker' in navigator){
    navigator.serviceWorker.register('/service-worker.js').catch(()=>{
      // Non-fatal: the app works fine without offline support, e.g. if
      // running in an environment without a secure context.
    });
  }
}

// Which logged-out screen to open first: the sign-in / sign-up links on the
// landing page open the site in a new tab at /#login or /#register.
// A shared score link opens /exam/<slug>. Remember the exam so that after signing in (or right away,
// if already signed in) the visitor lands on that exam's practice sets.
// It's kept in localStorage for a day because the landing page's sign-up links open a new tab.
const SHARED_EXAM_KEY = 'certbench-shared-exam';
function sharedExamSlugFromUrl(){
  let slug = null;
  try{
    const m = /^\/exam\/([a-z0-9-]{1,80})\/?$/i.exec(window.location.pathname || '');
    if(m){
      slug = m[1].toLowerCase();
      safeSetLS(SHARED_EXAM_KEY, JSON.stringify({ slug, at: Date.now() }));
      window.history.replaceState(null, '', '/');
    }
  }catch(e){}
  if(slug) return slug;
  try{
    const saved = JSON.parse(safeGetLS(SHARED_EXAM_KEY) || 'null');
    if(saved && saved.slug && Date.now() - saved.at < 24*60*60*1000) return saved.slug;
  }catch(e){}
  safeRemoveLS(SHARED_EXAM_KEY);
  return null;
}
// Signed in: open the remembered exam's practice sets. Returns true when it took over the screen.
async function openPendingSharedExam(){
  const slug = state.pendingExamSlug;
  if(!slug) return false;
  state.pendingExamSlug = null;
  safeRemoveLS(SHARED_EXAM_KEY);
  if(!(state.exams || []).some(e => e.slug === slug)) return false;   // not one this account can see
  await loadSets(slug);
  return state.screen === 'sets';
}
// Signed out: show that exam on the landing page (its audience, found by search) and scroll to it.
// The audience choice is saved, so the sign-up form pre-selects the matching account type.
function showPendingSharedExamOnLanding(){
  const slug = state.pendingExamSlug;
  if(!slug || state.screen !== 'landing' || !state.landingExams) return;
  const exam = state.landingExams.find(e => e.slug === slug);
  if(!exam) return;
  const aud = exam.audience === 'student' ? 'student' : 'professional';
  state.landingAudience = aud;
  safeSetLS('certbench-audience', aud);
  if(aud === 'professional'){ state.landingQuery = exam.name; state.landingCat = 'all'; }
  render();
  setTimeout(()=> scrollToId(aud === 'student' ? 'jee' : 'exams'), 50);
}

function initialLoggedOutScreen(){
  let hash = '';
  try{ hash = (window.location.hash || '').replace('#','').toLowerCase(); }catch(e){}
  // Clear the hash so a later refresh doesn't jump back to a stale screen.
  try{ if(hash) window.history.replaceState(null, '', window.location.pathname); }catch(e){}
  if(hash === 'login' || hash === 'register') return hash;
  return 'landing';
}

async function boot(){
  registerServiceWorker();
  state.pendingExamSlug = sharedExamSlugFromUrl();   // also resets the address to /
  const loggedOutScreen = initialLoggedOutScreen(); // also clears the URL hash
  const saved = safeGetLS('certbench-token');
  if(saved){
    state.token = saved;
    try{
      const me = await api('/auth/me');
      state.currentUser = me.user;
      loadCart();
      await loadExams();
      state.screen = 'select';
      if(await openPendingSharedExam()) return;
    }catch(e){
      safeRemoveLS('certbench-token');
      state.token = null;
      state.screen = loggedOutScreen;
    }
  } else {
    state.screen = loggedOutScreen;
  }
  render();
  if(state.screen === 'landing' || state.screen === 'login' || state.screen === 'register'){
    loadLandingExams().then(showPendingSharedExamOnLanding).catch(()=>{});
  }
}

boot();

})();
