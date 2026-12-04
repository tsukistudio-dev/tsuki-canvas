// Dev helper: headless-Chrome screenshots of each view via the DevTools protocol. Usage: node scripts/shoot.mjs outdir view1 view2 ...
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const [out, ...views] = process.argv.slice(2);
const port = 9333, base = process.env.BASE || 'http://127.0.0.1:7861';
const chrome = spawn(process.env.CHROME || 'google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, '--window-size=1360,860', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let tgt; for (let i = 0; i < 40; i++) { try { tgt = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); if (tgt) break; } catch {} await sleep(250); }
const ws = new WebSocket(tgt.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const logs = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) pend.get(d.id)(d.result); else if (d.method === 'Runtime.exceptionThrown') logs.push('EXC ' + d.params.exceptionDetails.exception?.description?.split('\n')[0]); else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') logs.push('console.error ' + d.params.args.map((a) => a.value || a.description).join(' ')); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 1, mobile: false });
for (const v of views) {
  await send('Page.navigate', { url: `${base}/?view=${v}` });
  await sleep(2500);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`${out}/${v}.png`, Buffer.from(shot.data, 'base64'));
}
console.log(logs.length ? logs.join('\n') : 'no console errors');
ws.close(); chrome.kill(); process.exit(0);
