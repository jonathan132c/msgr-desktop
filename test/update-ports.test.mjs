// MSGR-11.55-DESKTOP: the production update fetch port (compiled dist/main/update-ports.js httpsFetch), driven through
// its injected request seam with a controlled fake response, so no network is used. Pins the overall deadline (a
// slow-drip response that never goes idle is still cut off), the idle timeout, the byte limit, 2xx-only and https-only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { httpsFetch } from '../dist/main/update-ports.js';

const url = 'https://updates.msgr.invalid/feed.json';

/** A fake node:https request: `respond` runs when the request is sent and drives the fake response. */
function fakeSend(respond) {
  const sent = [];
  const send = (target, options, onResponse) => {
    const req = new EventEmitter(); const call = { target, options, req, destroyedWith: null };
    req.destroy = (error) => {
      if (call.destroyedWith) return req;
      call.destroyedWith = error ?? new Error('destroyed');
      queueMicrotask(() => req.emit('error', call.destroyedWith));
      return req;
    };
    req.end = () => {
      const res = new EventEmitter(); res.statusCode = 200; res.headers = {}; res.complete = false; res.resume = () => {};
      call.res = res; respond({ res, req, onResponse, call });
    };
    sent.push(call); return req;
  };
  return { send, sent };
}
const answer = (chunks, { status = 200, headers = {} } = {}) => ({ res, onResponse }) => {
  res.statusCode = status; res.headers = headers; onResponse(res);
  for (const chunk of chunks) res.emit('data', Buffer.from(chunk));
  res.complete = true; res.emit('end');
};

test('a 2xx response resolves its exact bytes, requested with the idle timeout and https options', async () => {
  const { send, sent } = fakeSend(answer(['abc', 'def']));
  const bytes = await httpsFetch(1234, 60000, send)(url, 16);
  assert.ok(bytes instanceof Uint8Array); assert.deepEqual(Buffer.from(bytes), Buffer.from('abcdef'));
  // One copy (MSGR-11.55-DESKTOP): the Buffer.concat result itself, never re-copied into a fresh Uint8Array.
  assert.ok(Buffer.isBuffer(bytes), 'the body is the one Buffer.concat copy');
  assert.equal(sent.length, 1); assert.equal(sent[0].target.href, url);
  assert.equal(sent[0].options.method, 'GET'); assert.equal(sent[0].options.timeout, 1234);
});
test('a response over the limit is refused: declared up front, or streamed past it (the request is destroyed)', async () => {
  const declared = fakeSend(answer(['abc'], { headers: { 'content-length': '17' } }));
  await assert.rejects(httpsFetch(60000, 60000, declared.send)(url, 16), /fetch failed/);
  const streamed = fakeSend(answer(['0123456789', '0123456789']));
  await assert.rejects(httpsFetch(60000, 60000, streamed.send)(url, 16), /fetch failed/);
  assert.match(String(streamed.sent[0].destroyedWith), /over limit/);
});
test('a non-2xx status and an incomplete body are failures', async () => {
  for (const status of [199, 301, 404, 500]) {
    await assert.rejects(httpsFetch(60000, 60000, fakeSend(answer(['x'], { status })).send)(url, 16), /fetch failed/, String(status));
  }
  const cut = fakeSend(({ res, onResponse }) => { onResponse(res); res.emit('data', Buffer.from('ab')); res.emit('end'); });
  await assert.rejects(httpsFetch(60000, 60000, cut.send)(url, 16), /fetch failed/);
});
test('only credential-free https URLs are requested', async () => {
  const { send, sent } = fakeSend(answer(['x']));
  for (const bad of ['http://updates.msgr.invalid/feed.json', 'https://u:p@updates.msgr.invalid/feed.json', 'not a url']) {
    await assert.rejects(httpsFetch(60000, 60000, send)(bad, 16), /fetch refused/, bad);
  }
  assert.equal(sent.length, 0);
});
test('the socket idle timeout destroys the request', async () => {
  const { send, sent } = fakeSend(({ req }) => { req.emit('timeout'); });
  await assert.rejects(httpsFetch(10, 60000, send)(url, 16), /fetch failed/);
  assert.match(String(sent[0].destroyedWith), /timed out/);
});
test('a slow-drip response that never goes idle is cut off by the overall deadline', async () => {
  let drip;
  const { send, sent } = fakeSend(({ res, onResponse }) => {
    onResponse(res); // one byte every 5 ms: the idle timeout (60 s) never fires, the limit is never reached
    drip = setInterval(() => res.emit('data', Buffer.from('x')), 5);
  });
  try {
    await assert.rejects(httpsFetch(60000, 50, send)(url, 1_000_000), /fetch failed/);
    assert.equal(sent.length, 1, 'the injected request was the one cut off');
    assert.match(String(sent[0].destroyedWith), /deadline/);
  } finally { clearInterval(drip); }
});
