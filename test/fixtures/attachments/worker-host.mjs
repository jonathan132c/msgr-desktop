// TEST ONLY (MSGR-14.20-DESKTOP): hosts the COMPILED media worker (dist/main/media-worker.js, unchanged) in a separate Node
// process, giving it the Electron utilityProcess `process.parentPort` shape (on('message', ({ data }) => ...), postMessage),
// so test/media-isolation.test.mjs drives the worker's parentPort branch across a real OS process boundary with structured-
// clone (`serialization: 'advanced'`) messages. It stands in for Electron's fork; the REAL utilityProcess fork is measured by
// the probe's media phase (test/probe/media.mjs). Modes (argv[2]):
//   serve: answer every request through the worker (requests that arrive before the worker loaded are queued, never lost);
//   hang:  never answer; write "received" to stderr once a request arrived (the test's signal to kill it mid-request);
//   env:   send the names of this process's environment variables once, then exit (the empty-environment measurement).
const mode = process.argv[2] ?? 'serve';
if (mode === 'env') {
  process.send({ env: Object.keys(process.env) }, () => process.disconnect());
} else {
  const registered = [], queued = [];
  let ready = false;
  const deliver = (data) => { for (const fn of registered) fn({ data }); };
  process.on('message', (data) => {
    if (mode === 'hang') { process.stderr.write('received\n'); return; }
    if (mode === 'exit') { process.disconnect(); return; }
    if (mode === 'malformed') { process.send({ v: data.v, id: data.id, ok: true, bytes: 'not pixels' }); return; }
    if (ready) deliver(data); else queued.push(data);
  });
  process.parentPort = { on: (event, fn) => { if (event === 'message') registered.push(fn); }, postMessage: (message) => { process.send(message); } };
  await import(new URL('../../../dist/main/media-worker.js', import.meta.url).href);
  ready = true;
  for (const data of queued.splice(0)) deliver(data);
}
