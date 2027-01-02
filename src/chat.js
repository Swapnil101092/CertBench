// "Ask CertBench" chat helper on the home page and the exam dashboard.
//
// With ANTHROPIC_API_KEY set, questions are answered by Claude (a small, fast model) with the live
// exam list and the site's rules in its instructions. Without a key, or when the AI is not reachable,
// the same bubble answers from the free FAQ below, so the site never pays anything until a key is added.
//
// Cost control: each visitor gets a daily number of AI answers (Admin -> Site settings), each IP address
// a few times that, and the whole site a daily total. Past any of those, answers come from the FAQ.
const crypto = require('crypto');
const db = require('./db');
const settings = require('./settings');
const Marking = require('./marking');

// Table: chat_usage (prisma/schema.prisma): AI answers per day, per visitor / IP hash and 'site'.

const MODEL = process.env.CHAT_MODEL || 'claude-haiku-5-5';
const SITE_DAILY_MAX = Math.max(1, Number(process.env.CHAT_SITE_DAILY_MAX) || 1500);   // AI answers per day, whole site
const IP_MULTIPLIER = 5;            // people sharing one connection (a college, an office) get 5x one visitor's limit
const MAX_TURNS = 10;               // earlier messages the browser may send back for context
const MAX_CHARS = 500;              // per message
const SALT = process.env.JWT_SECRET || 'certbench-chat';
const ID_RE = /^[A-Za-z0-9-]{16,64}$/;

function aiConfigured(){ return !!String(process.env.ANTHROPIC_API_KEY || '').trim(); }

function todayIST(now = Date.now()){
  return new Date(now + 330 * 60 * 1000).toISOString().slice(0, 10);
}
const hash = (s) => crypto.createHash('sha256').update(SALT + ':' + s).digest('hex').slice(0, 32);

const getCount = db.prepare('SELECT count FROM chat_usage WHERE day = ? AND who = ?');
const bump = db.prepare('INSERT INTO chat_usage (day, who, count) VALUES (?, ?, 1) ON CONFLICT(day, who) DO UPDATE SET count = chat_usage.count + 1');
const prune = db.prepare('DELETE FROM chat_usage WHERE day < ? AND who <> ?');   // keeps the daily site totals
let lastPruned = '';

async function used(day, who){ const r = await getCount.get(day, who); return r ? r.count : 0; }

// How many AI answers this visitor has left today, and whether the IP / site totals still allow one.
async function allowance(visitorId, ip){
  const day = todayIST();
  const limit = await settings.chatDailyLimit();
  const mine = await used(day, 'v:' + hash(visitorId));
  const ipUsed = await used(day, 'ip:' + hash(ip || ''));
  const site = await used(day, 'site');
  const left = Math.max(0, limit - mine);
  return { day, limit, left, ok: left > 0 && ipUsed < limit * IP_MULTIPLIER && site < SITE_DAILY_MAX };
}
async function recordUse(day, visitorId, ip){
  await db.transaction(async () => {
    await bump.run(day, 'v:' + hash(visitorId));
    await bump.run(day, 'ip:' + hash(ip || ''));
    await bump.run(day, 'site');
  })();
  if(lastPruned !== day){
    // Keep only today's per-visitor rows (nothing personal is kept); the site totals stay for the admin panel.
    await prune.run(day, 'site');
    lastPruned = day;
  }
}
function aiAnswersToday(){ return used(todayIST(), 'site'); }   // a promise

// ---------------------------------------------------------------- what the helper knows
async function examList(){
  const exams = (await db.prepare(`
    SELECT e.slug, e.name, e.duration_minutes, e.pass_pct, e.audience, e.marking, e.price_inr_paise,
           (SELECT COALESCE(MAX(c), 0) FROM (SELECT COUNT(*) AS c FROM questions WHERE exam_id = e.id AND active = 1 GROUP BY set_number) s) AS per_set,
           (SELECT COUNT(DISTINCT set_number) FROM questions WHERE exam_id = e.id AND active = 1) AS sets
    FROM exams e WHERE e.active = 1 ORDER BY e.id
  `).all());
  const allFree = await settings.allFree();
  return exams.map(e => ({ ...e, marking: Marking.parse(e.marking), price: allFree ? 0 : e.price_inr_paise }));
}

function rupees(paise){ return paise > 0 ? '₹' + Math.round(paise / 100) : 'free'; }

function examLine(e){
  const m = e.marking ? `marks +${e.marking.correct} correct / ${e.marking.wrong} wrong / ${e.marking.unanswered} unanswered` : `pass at ${e.pass_pct}%`;
  const who = e.audience === 'student' ? 'Student' : 'IT Professional';
  return `- ${e.name} [${who}]: ${e.sets} practice sets of ${e.per_set} questions, ${e.duration_minutes} min per set, ${m}, ${rupees(e.price)}`;
}

async function siteFacts(){
  const pub = await settings.getPublic();
  const allFree = await settings.allFree();
  const contact = pub.contact && pub.contact.enabled ? [pub.contact.email && 'email ' + pub.contact.email, pub.contact.phone && 'phone ' + pub.contact.phone].filter(Boolean).join(', ') : '';
  return { allFree, setsOpen: pub.allSetsOpen, contact };
}

async function systemPrompt(){
  const exams = await examList();
  const f = await siteFacts();
  return [
    'You are "CertBench Helper", the chat assistant on the CertBench website (certbench-production.up.railway.app).',
    'CertBench offers timed mock exams: IT certification practice (AWS, Azure, Google Cloud, Kubernetes and more) for IT Professionals, and entrance exam practice (VITEEE) for Students. Every question is an original practice question, not real exam content. CertBench is independent and not affiliated with Microsoft, AWS, Google, the CNCF or VIT.',
    '',
    'How the site works:',
    '- Sign up with name, email, mobile and a password, and choose an account type: Student (entrance exams) or IT Professional (certifications). Each type sees its own exams. Sign in with email and password only. "Forgot password" on the sign-in page sends a reset code by email.',
    f.allFree ? '- Right now every exam on CertBench is free.' : '- Paid exams: buy one certificate (pay per test, valid for a set number of days) or a pass (quarterly, half-yearly or yearly) for unlimited tests on every certificate for your account type. Pay once with Razorpay (UPI, cards, net banking); nothing renews by itself. Prices are in the Pricing section of the home page. Free exams start straight away.',
    f.setsOpen ? '- Every practice set of every exam is open from the start.' : '- Practice sets open in order: pass Set 1 to unlock Set 2, and so on (some exams open all sets).',
    '- Each set is timed. You can skip questions, mark them, jump around with the question palette and review before submitting. When time runs out, the set is submitted automatically.',
    '- Results show the score, pass or fail, and every question with the correct answer; many questions have an explanation ("Why"). History shows past attempts. Scores can be shared on WhatsApp, LinkedIn or X.',
    '- VITEEE has timed sections and marking of +4 for correct, -1 for wrong, 0 for unanswered.',
    '- The site works on phones and can be installed like an app (Add to Home Screen).',
    f.contact ? `- Contact for payments, accounts or anything else: ${f.contact}.` : '',
    '',
    `Exams available now (${exams.length}):`,
    ...exams.map(examLine),
    '',
    'Rules:',
    '- Answer in plain text, no Markdown headings or tables. Keep it short: 1 to 4 sentences, or a few "- " bullet lines. Use simple English; reply in Hindi or another language if the user writes in it.',
    '- You can also help with studying: explain concepts, a practice question the user pastes, or how to prepare for an exam on the list.',
    '- If the user says they are in the middle of a timed CertBench exam and wants the answer to a question, do not give the answer; tell them to finish the set and read the explanation on the results page. Helping after the exam is fine.',
    '- Only state facts about CertBench from this message. If you do not know something (for example a payment problem, or a refund), say so and point to the contact details. Never invent exams, prices, discounts, dates or features.',
    '- You cannot see or change anyone\'s account, payments or scores.',
    '- Stay on topic: CertBench, exams, studying and careers in these fields. Politely decline anything else.'
  ].filter(s => s !== '').join('\n');
}

// ---------------------------------------------------------------- free FAQ answers
async function faqEntries(){
  const f = await siteFacts();
  return [
    { keys: ['sign up', 'signup', 'register', 'create account', 'new account', 'join', 'account type', 'student or', 'professional'],
      answer: 'Tap "Sign up" at the top of the home page. Enter your name, email, mobile and a password, then pick Student (entrance exams like VITEEE) or IT Professional (IT certifications). Confirm the code we email you and you are in.' },
    { keys: ['sign in', 'signin', 'log in', 'login', 'username', 'cannot login', "can't login"],
      answer: 'Sign in with your email address and password. Forgot the password? Use "Forgot password" on the sign-in page and we will email you a reset code.' },
    { keys: ['forgot', 'reset', 'password'],
      answer: 'On the sign-in page, choose "Forgot password", enter your email, and type the code we send you to set a new password.' },
    { keys: ['free', 'price', 'cost', 'pay', 'payment', 'paid', 'rupee', '₹', 'buy', 'cart', 'razorpay', 'upi', 'refund'],
      answer: f.allFree
        ? 'Good news: every exam on CertBench is free right now. Just sign in and start a practice set.'
        : 'Free exams start straight away. For paid ones, add them to your cart and pay once with Razorpay (UPI, cards or net banking).' + (f.contact ? ' Payment problem? Contact us: ' + f.contact + '.' : '') },
    { keys: ['set', 'sets', 'unlock', 'locked', 'practice set'],
      answer: f.setsOpen
        ? 'Each exam has several practice sets, and all of them are open from the start. Do them in any order and retake them as often as you like.'
        : 'Each exam has several practice sets. Pass Set 1 to unlock Set 2, and so on. You can retake any set.' },
    { keys: ['score', 'scoring', 'marks', 'marking', 'negative', 'pass', 'result', 'grade'],
      answer: 'IT exams show the percentage of questions you got right; each exam has its own pass mark. VITEEE uses +4 for a correct answer, -1 for a wrong one and 0 for unanswered. After you submit, the results page shows every question with the right answer and an explanation.' },
    { keys: ['time', 'timer', 'minutes', 'duration', 'how long', 'time up', 'submit'],
      answer: 'Every practice set is timed. You can skip and mark questions, jump around with the palette and review before you submit. When the timer ends, the set is submitted for you.' },
    { keys: ['viteee', 'vit', 'entrance', 'jee', 'physics', 'chemistry', 'maths', 'math'],
      answer: 'VITEEE practice is in the Student account: full-length timed sets with Physics, Chemistry, Maths, Aptitude and English sections, +4 / -1 marking, and an explanation for every question.' },
    { keys: ['explanation', 'explain', 'why', 'answer', 'answers', 'review', 'mistake'],
      answer: 'After you submit a set, the results page lists every question with your answer, the correct one, and for many questions a "Why" explanation.' },
    { keys: ['history', 'progress', 'previous', 'attempt', 'continue', 'left off'],
      answer: 'Your dashboard shows your progress on each exam and a "Pick up where you left off" shortcut. The History page lists every attempt with its score.' },
    { keys: ['share', 'whatsapp', 'linkedin', 'twitter'],
      answer: 'On the results page, use "Share your score" to post it on WhatsApp, LinkedIn or X, or copy the link.' },
    { keys: ['phone', 'mobile app', 'android', 'iphone', 'install', 'app'],
      answer: 'CertBench works in your phone\'s browser, and you can install it like an app: open the browser menu and choose "Add to Home Screen" or "Install app".' },
    { keys: ['real exam', 'dump', 'dumps', 'actual questions', 'official', 'affiliated', 'genuine'],
      answer: 'All CertBench questions are original practice questions written to cover the exam topics. They are not copies of real exam questions, and CertBench is not affiliated with Microsoft, AWS, Google, the CNCF or VIT.' },
    { keys: ['contact', 'support', 'help', 'email', 'call', 'whatsapp number', 'complaint', 'problem'],
      answer: f.contact ? 'You can reach the CertBench team at ' + f.contact + '. We will get back to you.' : 'Use the "Contact us" section on the home page to reach the CertBench team.' },
    { keys: ['exam', 'exams', 'certificate', 'certification', 'which', 'available', 'list', 'aws', 'azure', 'gcp', 'google', 'kubernetes', 'cka', 'offer'],
      answer: examsAnswer }
  ];
}

async function examsAnswer(){
  const exams = await examList();
  const it = exams.filter(e => e.audience !== 'student');
  const st = exams.filter(e => e.audience === 'student');
  const sample = it.slice(0, 6).map(e => e.name).join(', ');
  const parts = [];
  if(it.length) parts.push(`${it.length} IT certification mock exams (for IT Professional accounts), such as ${sample}${it.length > 6 ? ' and more' : ''}`);
  if(st.length) parts.push(`${st.map(e => e.name).join(', ')} for Students`);
  return parts.length ? 'CertBench has ' + parts.join(', plus ') + '. Sign up to see the full list on your dashboard.' : 'Sign up to see the exams on your dashboard.';
}

const FAQ_FALLBACK = 'I can help with signing up, prices, practice sets, timers, scoring and which exams we offer. Try one of the suggestions below, or use "Contact us" on the home page for anything else.';
const SUGGESTIONS = ['Which exams do you have?', 'Is it free?', 'How does scoring work?', 'How do I sign up?'];

function normalize(s){ return ' ' + String(s).toLowerCase().replace(/[^a-z0-9₹'\s]/g, ' ').replace(/\s+/g, ' ') + ' '; }

// The best FAQ answer for a message: the entry with the most matching keywords (whole words / phrases).
async function faqAnswer(message){
  const text = normalize(message);
  let best = null, bestScore = 0;
  for(const entry of await faqEntries()){
    let score = 0;
    for(const k of entry.keys){ if(text.includes(normalize(k))) score += k.includes(' ') ? 2 : 1; }
    if(score > bestScore){ best = entry; bestScore = score; }
  }
  if(!best) return FAQ_FALLBACK;
  return typeof best.answer === 'function' ? await best.answer() : best.answer;
}

// ---------------------------------------------------------------- the AI call
let client = null;
function anthropic(){
  if(!client){
    const Anthropic = require('@anthropic-ai/sdk');
    client = new Anthropic({ apiKey: String(process.env.ANTHROPIC_API_KEY).trim(), timeout: 20000, maxRetries: 1 });
  }
  return client;
}

async function aiAnswer(history){
  const response = await anthropic().messages.create({
    model: MODEL,
    max_tokens: 400,
    thinking: { type: 'disabled' },
    output_config: { effort: 'low' },
    system: await systemPrompt(),
    messages: history
  });
  if(response.stop_reason === 'refusal') return null;
  const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
  return text || null;
}

// Cleans what the browser sent: alternating user/assistant turns ending with the new question.
function cleanHistory(input){
  if(!input || typeof input !== 'object') return { error: 'Type a question.' };
  const message = typeof input.message === 'string' ? input.message.trim() : '';
  if(!message) return { error: 'Type a question.' };
  if(message.length > MAX_CHARS) return { error: `Keep your question under ${MAX_CHARS} characters.` };
  const past = Array.isArray(input.history) ? input.history.slice(-MAX_TURNS) : [];
  const turns = [];
  for(const t of past){
    if(!t || (t.role !== 'user' && t.role !== 'assistant') || typeof t.text !== 'string') continue;
    const text = t.text.trim().slice(0, MAX_CHARS * 2);
    if(!text) continue;
    if(turns.length && turns[turns.length - 1].role === t.role) turns[turns.length - 1].content += '\n' + text;
    else turns.push({ role: t.role, content: text });
  }
  while(turns.length && turns[0].role !== 'user') turns.shift();
  if(turns.length && turns[turns.length - 1].role === 'user') turns.pop();
  turns.push({ role: 'user', content: message });
  return { message, messages: turns };
}

// Answers one chat message. Returns { reply, mode: 'ai' | 'faq', left, suggestions? }.
async function answer(input, { ip }){
  const clean = cleanHistory(input);
  if(clean.error) return { error: clean.error };
  const visitorId = typeof input.visitorId === 'string' && ID_RE.test(input.visitorId) ? input.visitorId : 'ip-' + (ip || '');
  const faq = async (note) => ({ reply: await faqAnswer(clean.message), mode: 'faq', note: note || null, suggestions: SUGGESTIONS });

  if(!aiConfigured()) return faq();
  const a = await allowance(visitorId, ip);
  if(!a.ok) return { ...(await faq('You have used today\'s AI answers, so this one is from our quick help. The AI helper is back tomorrow.')), left: 0 };
  try{
    const reply = await aiAnswer(clean.messages);
    if(!reply) return faq();
    await recordUse(a.day, visitorId, ip);
    return { reply, mode: 'ai', left: a.left - 1 };
  }catch(err){
    console.error('[CHAT] AI answer failed, using the FAQ instead:', err && (err.status || '') , err && err.message);
    return faq();
  }
}

module.exports = { answer, faqAnswer, aiConfigured, aiAnswersToday, systemPrompt, cleanHistory, SUGGESTIONS, MODEL };
