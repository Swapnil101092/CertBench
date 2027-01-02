// "Ask CertBench" chat helper: free FAQ answers without a key, AI answers (via a fake Claude API)
// with a key, a daily limit per visitor, fallback to the FAQ when the AI fails, and the admin switch.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, validUser } = require('./helpers');

const vid = (n) => 'chat-visitor-id-' + String(n).padStart(4, '0');

// A stand-in for the Claude Messages API that records what it was sent.
function fakeClaude(){
  const calls = [];
  let mode = 'ok';
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      const json = JSON.parse(body || '{}');
      calls.push({ path: req.url, key: req.headers['x-api-key'] || String(req.headers.authorization || '').replace(/^Bearer /, ''), body: json });
      if(mode === 'fail'){ res.writeHead(500, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'boom' } })); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'msg_test', type: 'message', role: 'assistant', model: json.model, stop_reason: mode === 'refusal' ? 'refusal' : 'end_turn',
        content: mode === 'refusal' ? [] : [{ type: 'text', text: 'AI says hello.' }],
        usage: { input_tokens: 10, output_tokens: 5 }
      }));
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
    url: 'http://127.0.0.1:' + server.address().port, calls, setMode: (m) => { mode = m; }, close: () => server.close()
  })));
}

test('chat: without a key, answers come from the free FAQ', async () => {
  const srv = await startServer({ ANTHROPIC_API_KEY: '' });
  try{
    const pub = (await srv.api('/settings/public')).data;
    assert.deepEqual(pub.chat, { enabled: true, ai: false });
    let r = await srv.api('/chat', { method: 'POST', body: { message: 'Is it free?', visitorId: vid(1) } });
    assert.equal(r.status, 200);
    assert.equal(r.data.mode, 'faq');
    assert.match(r.data.reply, /Razorpay|free/i);
    r = await srv.api('/chat', { method: 'POST', body: { message: 'How do I sign up for an account?', visitorId: vid(1) } });
    assert.match(r.data.reply, /Sign up/);
    r = await srv.api('/chat', { method: 'POST', body: { message: 'Which exams do you have?' } });
    assert.match(r.data.reply, /IT certification mock exams/);
    r = await srv.api('/chat', { method: 'POST', body: { message: 'zzzz qqq' } });
    assert.match(r.data.reply, /I can help with/);
    assert.ok(Array.isArray(r.data.suggestions));
  } finally { await srv.stop(); }
});

test('chat: rejects empty or very long questions', async () => {
  const srv = await startServer({ ANTHROPIC_API_KEY: '' });
  try{
    for(const body of [{}, { message: '   ' }, { message: 'x'.repeat(501) }, { message: 42 }]){
      const r = await srv.api('/chat', { method: 'POST', body });
      assert.equal(r.status, 400);
    }
  } finally { await srv.stop(); }
});

test('chat: with a key, Claude answers with the exam list, within the daily limit; failures fall back to the FAQ', async () => {
  const fake = await fakeClaude();
  const srv = await startServer({ ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: fake.url });
  try{
    const a = validUser({ username: 'chat_admin' });
    await srv.signUp(a);
    await srv.sql('UPDATE users SET is_admin = 1 WHERE username = ?', a.username);
    const admin = (await srv.api('/auth/login', { method: 'POST', body: { email: a.email, password: a.password } })).data.token;

    assert.deepEqual((await srv.api('/settings/public')).data.chat, { enabled: true, ai: true });
    let r = await srv.api('/chat', { method: 'POST', body: { message: 'Hi', visitorId: vid(2),
      history: [{ role: 'assistant', text: 'ignored greeting' }, { role: 'user', text: 'Earlier question' }, { role: 'assistant', text: 'Earlier answer' }, { role: 'system', text: 'not allowed' }] } });
    assert.equal(r.status, 200);
    assert.deepEqual([r.data.mode, r.data.reply, r.data.left], ['ai', 'AI says hello.', 19]);
    const call = fake.calls[0];
    assert.equal(call.path, '/v1/messages');
    assert.equal(call.key, 'test-key');
    assert.equal(call.body.model, 'claude-haiku-5-5');
    assert.ok(call.body.max_tokens <= 400);
    assert.match(call.body.system, /AWS Solutions Architect|Exams available now/);
    assert.match(call.body.system, /do not give the answer/);
    assert.deepEqual(call.body.messages.map(m => m.role), ['user', 'assistant', 'user'], 'history starts with the user and alternates');
    assert.equal(call.body.messages[2].content, 'Hi');

    // Daily limit: lower it to 2, so the second AI answer is the last one.
    assert.equal((await srv.api('/admin/settings', { method: 'PUT', token: admin, body: { chatDailyLimit: 2 } })).status, 200);
    r = await srv.api('/chat', { method: 'POST', body: { message: 'Again', visitorId: vid(2) } });
    assert.deepEqual([r.data.mode, r.data.left], ['ai', 0]);
    r = await srv.api('/chat', { method: 'POST', body: { message: 'Is it free?', visitorId: vid(2) } });
    assert.equal(r.data.mode, 'faq');
    assert.match(r.data.note, /today/);
    assert.equal(fake.calls.length, 2, 'no AI call past the limit');
    // Another visitor still gets AI answers.
    r = await srv.api('/chat', { method: 'POST', body: { message: 'Hello', visitorId: vid(3) } });
    assert.equal(r.data.mode, 'ai');

    // The AI failing or declining: the FAQ answers instead, and it does not count against the limit.
    fake.setMode('fail');
    r = await srv.api('/chat', { method: 'POST', body: { message: 'Is it free?', visitorId: vid(4) } });
    assert.equal(r.status, 200);
    assert.equal(r.data.mode, 'faq');
    fake.setMode('refusal');
    r = await srv.api('/chat', { method: 'POST', body: { message: 'Is it free?', visitorId: vid(4) } });
    assert.equal(r.data.mode, 'faq');
    fake.setMode('ok');
    r = await srv.api('/chat', { method: 'POST', body: { message: 'Hello', visitorId: vid(4) } });
    assert.deepEqual([r.data.mode, r.data.left], ['ai', 1]);

    const s = (await srv.api('/admin/settings', { token: admin })).data.settings;
    assert.equal(s.chatAi, true);
    assert.equal(s.chatAiAnswersToday, 4);
    assert.equal(s.chatDailyLimit, 2);
    assert.equal((await srv.api('/admin/settings', { method: 'PUT', token: admin, body: { chatDailyLimit: 0 } })).status, 400);

    // Admin switch off: the bubble disappears and the endpoint refuses.
    await srv.api('/admin/settings', { method: 'PUT', token: admin, body: { chatEnabled: false } });
    assert.deepEqual((await srv.api('/settings/public')).data.chat, { enabled: false, ai: false });
    assert.equal((await srv.api('/chat', { method: 'POST', body: { message: 'Hi', visitorId: vid(5) } })).status, 403);
  } finally { await srv.stop(); fake.close(); }
});
