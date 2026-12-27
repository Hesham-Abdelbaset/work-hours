const base = process.env.PREVIEW_URL || 'https://work-hours-preview.itsheco3.workers.dev';
async function check(path, expected, init = {}) {
  const response = await fetch(new URL(path, base), {...init, signal: AbortSignal.timeout(30000)});
  await response.arrayBuffer();
  if (response.status !== expected) throw new Error(path + ': expected HTTP ' + expected + ', received ' + response.status);
  console.log('PASS ' + path + ' -> HTTP ' + response.status);
}
function unknownLengthBody(size) {
  let sent = 0;
  return new ReadableStream({pull(controller) {
    if (sent >= size) return controller.close();
    const count = Math.min(8192, size - sent);
    controller.enqueue(new Uint8Array(count).fill(65));
    sent += count;
  }});
}
const oversizedBuffered = (size, headers = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: Buffer.alloc(size, 65)
});

const oversized = (size, headers = {}) => ({method:'POST',headers:{'content-type':'application/json',...headers},body:unknownLengthBody(size),duplex:'half'});
await check('/',200);
await check('/welcome.html',200);
await check('/settings.html',200);
await check('/api/account/me',401);
await check('/api/reminders/config',200);
await check('/api/license/status?deviceId=preview-smoke-device-identifier-123',401);
await check('/api/account/logout',403,{method:'POST',headers:{origin:'https://attacker.invalid','content-type':'application/json'},body:'{}'});
await check('/api/admin/verify-code',403,{method:'POST',headers:{origin:'https://attacker.invalid','content-type':'application/json'},body:'{}'});
await check('/api/license/activate',403,{method:'POST',headers:{origin:'https://attacker.invalid','content-type':'application/json'},body:'{}'});
await check('/api/backup',403,{method:'POST',headers:{origin:'https://attacker.invalid','content-type':'application/json'},body:'{}'});
await check('/api/paddle/claim',403,{method:'POST',headers:{origin:'https://attacker.invalid','content-type':'application/json'},body:'{}'});
await check('/api/account/request-code',413,oversized(8193));
await check('/api/reminders/subscribe',413,oversized(16*1024+1));
await check('/api/license/activate',413,oversized(64*1024+1));
await check('/api/admin/verify-code',413,oversized(128*1024+1,{origin:base}));
console.log('PASS: all Preview smoke tests.');


