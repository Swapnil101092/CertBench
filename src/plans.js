// Plans: what students can buy (table `plans`, seeded by the plans_and_passes migration).
//   single      one certificate for `days` days, at price_paise (compare_paise shown struck through)
//   quarterly, half_yearly, yearly   a pass: every certificate for the account's type for `days` days
// Prices and lengths are edited in Admin → Plans; a plan that is not active is not sold.
const db = require('./db');

const SINGLE = 'single';

function describe(p){
  return {
    code: p.code, name: p.name, kind: p.kind,
    pricePaise: p.price_paise, comparePaise: p.compare_paise || null,
    days: p.days, active: p.active === 1, sortOrder: p.sort_order
  };
}

async function all(){
  return (await db.prepare('SELECT * FROM plans ORDER BY sort_order, code').all()).map(describe);
}
async function get(code){
  if(typeof code !== 'string') return null;
  const row = await db.prepare('SELECT * FROM plans WHERE code = ?').get(code);
  return row ? describe(row) : null;
}
// The per-test plan, or null when it is switched off (exams then sell at their own saved price).
async function single(){
  const p = await get(SINGLE);
  return p && p.active ? p : null;
}

// Admin edit. Returns { errors } or { plan }.
async function update(code, input){
  const plan = await get(code);
  if(!plan) return { notFound: true };
  const errors = {};
  const rupees = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 100000 ? Math.round(v * 100) : undefined;
  const out = {};
  if('price' in input){ out.price_paise = rupees(input.price); if(out.price_paise === undefined) errors.price = 'Enter a price from ₹1 to ₹1,00,000.'; }
  if('comparePrice' in input){
    if(input.comparePrice === null || input.comparePrice === '' || input.comparePrice === 0) out.compare_paise = null;
    else { out.compare_paise = rupees(input.comparePrice); if(out.compare_paise === undefined) errors.comparePrice = 'Enter a price, or leave it empty.'; }
  }
  if('days' in input){ if(Number.isInteger(input.days) && input.days >= 1 && input.days <= 3660) out.days = input.days; else errors.days = 'Enter a number of days from 1 to 3660.'; }
  if('active' in input){ if(typeof input.active === 'boolean') out.active = input.active ? 1 : 0; else errors.active = 'Must be on or off.'; }
  if('name' in input){ const n = typeof input.name === 'string' ? input.name.trim() : ''; if(n && n.length <= 40) out.name = n; else errors.name = 'Give it a name (up to 40 characters).'; }
  const price = out.price_paise !== undefined ? out.price_paise : plan.pricePaise;
  const compare = 'compare_paise' in out ? out.compare_paise : plan.comparePaise;
  if(!errors.comparePrice && compare && compare <= price) errors.comparePrice = 'The struck-through price must be higher than the price.';
  if(Object.keys(errors).length) return { errors };
  const keys = Object.keys(out);
  if(keys.length){
    await db.prepare(`UPDATE plans SET ${keys.map(k => k + ' = ?').join(', ')}, updated_at = now() WHERE code = ?`).run(...keys.map(k => out[k]), code);
  }
  return { plan: await get(code) };
}

module.exports = { SINGLE, all, get, single, update };
