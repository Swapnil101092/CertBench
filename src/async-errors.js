// Express 4 doesn't notice when an async route handler fails (the promise is rejected, nobody
// catches it, the request hangs). This passes such errors to the normal error handler, like Express 5
// does. Required once, before any route is set up.
const Layer = require('express/lib/router/layer');

const original = Layer.prototype.handle_request;
Layer.prototype.handle_request = function(req, res, next){
  const fn = this.handle;
  if(fn.length > 3) return original.call(this, req, res, next);   // error handlers: unchanged
  try{
    const result = fn(req, res, next);
    if(result && typeof result.then === 'function') result.then(null, next);
  }catch(err){
    next(err);
  }
};
