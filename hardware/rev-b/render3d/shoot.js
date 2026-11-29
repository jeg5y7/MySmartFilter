// Screenshot the three.js VRML viewer from several angles.
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = __dirname;
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.wrl': 'model/vrml' };

const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(req.url.split('?')[0]).replace(/^\//, '') || 'view.html');
  fs.readFile(p, (err, data) => {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': mime[path.extname(p)] || 'application/octet-stream' });
    res.end(data);
  });
});

const VIEWS = [
  ['iso-top', 'az=-50&el=35&zoom=1.05'],
  ['iso-top2', 'az=130&el=40&zoom=1.05'],
  ['top', 'az=-90&el=88&zoom=1.1'],
  ['side', 'az=-90&el=12&zoom=1.1'],
];

(async () => {
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const browser = await chromium.launch({
    executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
  for (const [name, q] of VIEWS) {
    await page.goto(`http://localhost:${port}/view.html?${q}`);
    await page.waitForFunction('window.renderDone || window.renderError', null, { timeout: 60000 });
    const err = await page.evaluate('window.renderError');
    if (err) { console.error('RENDER ERROR:', err); process.exit(1); }
    await page.screenshot({ path: path.join(root, `shot-${name}.png`) });
    console.log('shot', name);
  }
  await browser.close();
  server.close();
})();
