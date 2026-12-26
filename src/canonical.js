// One address for the site. When PUBLIC_URL is set (e.g. https://certbench.in), page visits that arrive on
// another host, such as www.certbench.in or the old *.up.railway.app address, get a permanent redirect there.
// API calls (/api/...) are never redirected, so payment callbacks and open tabs keep working on any host,
// and neither are local addresses or Railway's health check.
function canonicalRedirect(){
  let target = null;
  try{
    const raw = String(process.env.PUBLIC_URL || '').trim();
    if(raw) target = new URL(raw);
  }catch(e){ target = null; }
  return (req, res, next) => {
    if(!target) return next();
    if(req.method !== 'GET' && req.method !== 'HEAD') return next();
    if(req.path === '/api' || req.path.startsWith('/api/')) return next();
    const host = String(req.hostname || '').toLowerCase();
    if(!host || host === target.hostname.toLowerCase()) return next();
    if(host === 'localhost' || host === 'healthcheck.railway.app' || /^[\d.]+$/.test(host) || host.includes(':')) return next();
    res.redirect(301, target.origin + req.originalUrl);
  };
}

module.exports = { canonicalRedirect };
