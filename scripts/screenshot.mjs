// Screenshot a page at a true viewport width through the Chrome DevTools protocol, and report elements wider than it.
// node scripts/screenshot.mjs <url> <out.png> <width> [height]
// Optional env: WAIT=ms before capture, EVAL=js to run first, BLOCK=url-pattern to hold open (shows loading states),
// THEME=light|dark (default light).
// Plain headless Chrome clamps windows to 500 px; device-metric emulation does not.
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
const [url, out, w, h = '1400'] = process.argv.slice(2)
const port = 9300 + Math.floor(Math.random() * 500)
const chrome = spawn(process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=${tmpdir()}/refundgym-shot-${port}`, 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let targets
for (let i = 0; i < 150; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break } catch { await sleep(100) } }
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r))
let id = 0; const pending = new Map()
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) } })
const send = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
await send('Emulation.setDeviceMetricsOverride', { width: +w, height: +h, deviceScaleFactor: 1, mobile: +w < 600 })
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: process.env.THEME || 'light' }] })
await send('Page.enable')
if (process.env.BLOCK) await send('Fetch.enable', { patterns: [{ urlPattern: process.env.BLOCK }] }) // matching requests stay paused: a loading state
if (process.env.LATENCY) { await send('Network.enable'); await send('Network.emulateNetworkConditions', { offline: false, latency: +process.env.LATENCY, downloadThroughput: -1, uploadThroughput: -1 }) }
await send('Page.navigate', { url })
await sleep(+(process.env.WAIT ?? 3500))
if (process.env.EVAL) { await send('Runtime.evaluate', { expression: process.env.EVAL, awaitPromise: true }); await sleep(800) }
const { result } = await send('Runtime.evaluate', { returnByValue: true, expression: `(() => {
  const vw = document.documentElement.clientWidth, out = []
  for (const el of document.querySelectorAll('body *')) { const r = el.getBoundingClientRect(); if (r.right > vw + 1 && r.width > 0) out.push(el.tagName.toLowerCase() + '.' + [...el.classList].join('.') + ' ' + Math.round(r.right)) }
  return { vw, sw: document.documentElement.scrollWidth, over: out.slice(0, 12) } })()` })
console.log(JSON.stringify(result.value))
const shot = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync(out, Buffer.from(shot.data, 'base64'))
ws.close(); chrome.kill()
