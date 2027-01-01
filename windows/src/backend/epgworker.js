const { workerData: d, parentPort } = require('worker_threads');
const S = require('./db')(d.dir, Buffer.from(d.key, 'hex')), log = (...a) => parentPort.postMessage(a.map(String)); require('./net').setUA(d.ua);
require('./epg')(S, require('./sources')(S, log), log, () => {}).work(d.only).catch(e => log('epg', e.message)).finally(() => { S.close(); process.exit(0); });
