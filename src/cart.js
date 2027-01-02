// Cart checkout: pay for several certificates in ONE Razorpay payment.
// The order (and what it covers) is stored here; once the payment is confirmed, each exam gets its
// own row in `enrollments` (as if bought one by one), so access checks and the admin panel's
// revenue figures work unchanged.
const db = require('./db');
const Audience = require('./audience');
const Settings = require('./settings');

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
  const isOwned = db.prepare("SELECT 1 FROM enrollments WHERE user_id = ? AND exam_id = ? AND status = 'paid'");
  const out = { toBuy: [], free: [], owned: [], unknown: [], totalPaise: 0 };
  const viewer = await Audience.viewerAudience(userId);
  for(const slug of unique){
    const exam = await getExam.get(slug);
    if(!exam){ out.unknown.push(slug); continue; }
    if(await isOwned.get(userId, exam.id)){ out.owned.push(exam); continue; }
    // Meant for the other account type (Students vs IT Professionals): treated as not available.
    if(!(await Audience.allowed(exam, userId, viewer))){ out.unknown.push(slug); continue; }
    if(!((await Settings.pricePaise(exam)) > 0)){ out.free.push(exam); continue; }
    out.toBuy.push(exam);
    out.totalPaise += exam.price_inr_paise;
  }
  return out;
}

async function createOrder(userId, orderId, exams, totalPaise, devMode){
  return db.transaction(async () => {
    const info = (await db.prepare('INSERT INTO cart_orders (user_id, gateway_order_id, amount_paise, dev_mode) VALUES (?, ?, ?, ?) RETURNING id')
      .run(userId, orderId, totalPaise, devMode ? 1 : 0));
    const add = db.prepare('INSERT INTO cart_order_items (cart_order_id, exam_id, price_paise) VALUES (?, ?, ?)');
    for(const e of exams) await add.run(info.lastInsertRowid, e.id, e.price_inr_paise);
    return info.lastInsertRowid;
  })();
}

async function findOrder(userId, orderId){
  return (await db.prepare('SELECT * FROM cart_orders WHERE gateway_order_id = ? AND user_id = ?').get(orderId, userId)) || null;
}

// Marks the order paid and enrolls the user in every exam it covered (skipping any they already own).
// Returns the slugs now enrolled.
async function markPaid(order, paymentId){
  return db.transaction(async () => {
    (await db.prepare("UPDATE cart_orders SET status = 'paid', gateway_payment_id = ?, paid_at = now() WHERE id = ?")
      .run(paymentId || null, order.id));
    const items = (await db.prepare('SELECT i.exam_id, i.price_paise, e.slug FROM cart_order_items i JOIN exams e ON e.id = i.exam_id WHERE i.cart_order_id = ?').all(order.id));
    const owned = db.prepare("SELECT 1 FROM enrollments WHERE user_id = ? AND exam_id = ? AND status = 'paid'");
    const enroll = db.prepare(`INSERT INTO enrollments (user_id, exam_id, amount_paise, gateway_order_id, gateway_payment_id, status, dev_mode, paid_at)
      VALUES (?, ?, ?, ?, ?, 'paid', ?, now())`);
    for(const it of items){
      if(await owned.get(order.user_id, it.exam_id)) continue;
      await enroll.run(order.user_id, it.exam_id, it.price_paise, `${order.gateway_order_id}#${it.exam_id}`, paymentId || null, order.dev_mode);
    }
    return items.map(it => it.slug);
  })();
}

async function markFailed(order){ (await db.prepare("UPDATE cart_orders SET status = 'failed' WHERE id = ?").run(order.id)); }

module.exports = { plan, createOrder, findOrder, markPaid, markFailed, MAX_ITEMS };
