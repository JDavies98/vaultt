// Runs the library service in its own process so the window never waits on it
const port = process.parentPort; let srv;
process.on('uncaughtException', e => console.error('uncaught', e.stack)); process.on('unhandledRejection', e => console.error('unhandled', e?.stack || e));
port.on('message', async ({ data: m }) => {
  if (m.start) { try { srv = await require('./index')({ ...m.start, notify: n => port.postMessage({ notify: n }) }); port.postMessage({ ready: 1, url: srv.url }); } catch (e) { port.postMessage({ fail: e.message }); } }
  else if (m.stop) { try { await srv?.stop(); } catch (e) { console.error(e.message); } process.exit(0); }
  else if (m.id) { let r = null; try { r = await srv.api[m.m](...m.a); } catch {} port.postMessage({ id: m.id, r }); }
});
