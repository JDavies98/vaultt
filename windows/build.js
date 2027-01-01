const es = require('esbuild'), fs = require('fs'), path = require('path');
// mpegts.js queues events that can land after it is torn down; make those harmless
const safe = { name: 'mpegts-safe', setup(b) { b.onLoad({ filter: /mpegts\.js[\\/]dist[\\/]mpegts\.js$/ }, a => ({ contents: fs.readFileSync(a.path, 'utf8').replace(/\b(\w+)\._emitter\.emit\(/g, '$1._emitter?.emit('), loader: 'js' })); } };
(async () => {
await es.build({ plugins: [safe], entryPoints: ['src/ui/app.jsx'], bundle: true, minify: true, outfile: 'dist-ui/app.js', jsx: 'transform', jsxFactory: 'h', jsxFragment: 'Fragment', target: 'chrome140', legalComments: 'none' });
for (const f of ['index.html', 'style.css', 'inter.woff2', 'inter-ext.woff2']) fs.copyFileSync('src/ui/' + f, 'dist-ui/' + f);
fs.copyFileSync('src/logo.svg', 'dist-ui/logo.svg');
})().catch(() => process.exit(1));
