// Cart checkout: pay for several certificates in ONE Razorpay payment.
// The order (and what it covers) is stored here; once the payment is confirmed, each exam gets its
// own row in `enrollments` (as if bought one by one), so access checks and the admin panel's
// revenue figures work unchanged.
const db = require('./db');
const Audience = require('./audience');
const Settings = require('./settings');
const Access = require('./access');

// Tables: cart_orders and cart_order_items (prisma/schema.prisma).

const MAX_ITEMS = 60;

// Works out what a checkout of these exam slugs contains, using the prices in the database (never
// the browser's). Returns { error } or { toBuy, free, owned, unknown, totalPaise }.
async function plan(userId, slugs){
  if(!Array.isArray(slugs) || !slugs.length) return { error: 'Your cart is empty.' };
  const unique = Array.from(new Set(slugs.filter(s => typeof s === 'string' && s.length <= 80)));
  if(!unique.length) return { error: 'Your cart is empty.' };
  if(unique.length > MAX_ITEMS) return { error: `You can check out at most ${MAX_ITEMS} certificates at once.` };

  const getExam = db.prepare('SELECT * FROM exams WHERE slug = ? AND active = 1');
  const out = { toBuy: [], free: [], owned: [], unknown: [], totalPaise: 0 };
  const viewer = await Audience.viewerAudience(userId);
  // A running pass already covers every certificate for the account's type.
  const pass = await Access.activePass(userId);
  for(const slug of unique){
    const exam = await getExam.get(slug);
    if(!exam){ out.unknown.push(slug); continue; }
    if(await Access.activeEnrollment(userId, exam.id)){ out.owned.push(exam); continue; }
    // Meant for the other account type (Students vs IT Professionals): treated as not available.
    if(!(await Audience.allowed(exam, userId, viewer))){ out.unknown.push(slug); continue; }
    const price = await Settings.pricePaise(exam);
    if(!(price > 0)){ out.free.push(exam); continue; }
    if(pass && (!viewer || exam.audience === viewer)){ out.owned.push(exam); continue; }
    out.toBuy.push({ ...exam, price_paise: price });
    out.totalPaise += price;
  }
  return out;
}

async function createOrder(userId, orderId, exams, totalPaise, devMode){
  return db.transaction(async () => {
    const info = (await db.prepare('INSERT INTO cart_orders (user_id, gateway_order_id, amount_paise, dev_mode) VALUES (?, ?, ?, ?) RETURNING id')
      .run(userId, orderId, totalPaise, devMode ? 1 : 0));
    const add = db.prepare('INSERT INTO cart_order_items (cart_order_id, exam_id, price_paise) VALUES (?, ?, ?)');
    for(const e of exams) await add.run(info.lastInsertRowid, e.id, e.price_paise);
    return info.lastInsertRowid;
  })();
}

async function findOrder(userId, orderId){
  return (await db.prepare('SELECT * FROM cart_orders WHERE gateway_order_id = ? AND user_id = ?').get(orderId, userId)) || null;
}

module.exports = { plan, createOrder, findOrder, MAX_ITEMS };
