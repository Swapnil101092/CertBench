// Link previews for shared links (WhatsApp, LinkedIn, X, Telegram...).
// Those apps don't run JavaScript, so the page's <head> must already hold the Open Graph tags.
// The home page gets the site-wide preview; /exam/<slug> (the link the "Share your score"
// button shares) gets a preview that names the exam.
const fs = require('fs');
const path = require('path');
const db = require('./db');

const INDEX_FILE = path.join(__dirname, '..', 'public', 'index.html');
const MARKER = '<!-- share-meta -->';
const SITE_TITLE = 'CertBench — Free Mock Tests for IT Certifications and VITEEE';
const SITE_DESC = 'Timed mock exams with instant results and answer explanations for AWS, Azure, Google Cloud, Kubernetes, ISTQB, VITEEE and more. Practice free on CertBench.';

let indexCache = null;
function indexHtml(){
  // Read once in production; re-read in development so edits to index.html show up.
  if(indexCache && process.env.NODE_ENV === 'production') return indexCache;
  indexCache = fs.readFileSync(INDEX_FILE, 'utf8');
  return indexCache;
}

function esc(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}

// The site's public address. PUBLIC_URL wins when set (e.g. a custom domain); otherwise the request's own host.
function siteOrigin(req){
  const fixed = String(process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if(fixed) return fixed;
  return req.protocol + '://' + req.get('host');
}

async function findExam(slug){
  if(!/^[a-z0-9-]{1,80}$/i.test(String(slug || ''))) return null;
  return (await db.prepare('SELECT slug, name, description FROM exams WHERE slug = ? AND active = 1').get(slug)) || null;
}

function metaTags({ title, description, url, image }){
  return [
    `<meta name="description" content="${esc(description)}">`,
    `<link rel="canonical" href="${esc(url)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="CertBench">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:url" content="${esc(url)}">`,
    `<meta property="og:image" content="${esc(image)}">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="CertBench — free mock tests">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(title)}">`,
    `<meta name="twitter:description" content="${esc(description)}">`,
    `<meta name="twitter:image" content="${esc(image)}">`
  ].join('\n');
}

// The page for a request: index.html with the right preview tags (and <title>) filled in.
function renderIndex(req, exam){
  const origin = siteOrigin(req);
  const image = origin + '/og-image.jpg';
  let title = SITE_TITLE, description = SITE_DESC, url = origin + '/';
  if(exam){
    title = `Free ${exam.name} mock test — CertBench`;
    description = (exam.description ? String(exam.description).trim().replace(/\s+/g, ' ') + ' ' : '') +
      'Take a timed practice set free and see your score instantly.';
    if(description.length > 280) description = description.slice(0, 277).replace(/\s+\S*$/, '') + '…';
    url = origin + '/exam/' + encodeURIComponent(exam.slug);
  }
  return indexHtml()
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`)
    .replace(MARKER, metaTags({ title, description, url, image }));
}

module.exports = { renderIndex, findExam, siteOrigin };
