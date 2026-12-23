// Checks that screenshots, the controls list and clicks agree with each other on a scaled display,
// for programs that Windows enlarges and for programs that draw larger themselves.
// `node bench/scaling/check.mjs [percent the display must be at]`; it moves the mouse on a visible desktop.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HELPER = path.join(HERE, '..', '..', 'build', 'otto-helper.exe');
const WANTED = Number(process.argv[2] || 0);
const COLORS = { Red: [230, 0, 0], Green: [0, 150, 0], Blue: [0, 0, 230], Purple: [150, 0, 150], Orange: [255, 140, 0] };
const WINDOWS = [
  ['unaware', 700, 500],
  ['system', 900, 600],
  ['monitor', 1300, 800],
];

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const helper = (...args) => execFileSync(HELPER, args.map(String), { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 60_000 });
const input = (pid, mode, ...actions) => helper('input', pid, Buffer.from(JSON.stringify(actions)).toString('base64'), mode).trim();

function readPng(buf) {
  const data = [];
  let w = 0;
  let h = 0;
  let channels = 3;
  for (let at = 8; at < buf.length; ) {
    const size = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + size);
    if (type === 'IHDR') {
      w = body.readUInt32BE(0);
      h = body.readUInt32BE(4);
      channels = body[9] === 6 ? 4 : 3;
    } else if (type === 'IDAT') data.push(body);
    at += size + 12;
  }
  const raw = zlib.inflateSync(Buffer.concat(data));
  const row = w * channels;
  const px = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) {
    const kind = raw[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const a = x >= channels ? px[y * row + x - channels] : 0;
      const b = y ? px[(y - 1) * row + x] : 0;
      const c = x >= channels && y ? px[(y - 1) * row + x - channels] : 0;
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][kind];
      px[y * row + x] = raw[y * (row + 1) + 1 + x] + guess;
    }
  }
  return { w, h, channels, px };
}

/** The box around every pixel of one colour. */
function find({ w, h, channels, px }, [r, g, b]) {
  const box = { left: w, top: h, right: -1, bottom: -1 };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * channels;
      if (Math.abs(px[i] - r) + Math.abs(px[i + 1] - g) + Math.abs(px[i + 2] - b) > 24) continue;
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x);
      box.top = Math.min(box.top, y);
      box.bottom = Math.max(box.bottom, y);
    }
  }
  return box.right < 0 ? null : { ...box, x: Math.round((box.left + box.right) / 2), y: Math.round((box.top + box.bottom) / 2) };
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-scaling-'));
const exe = path.join(dir, 'window.exe');
const net = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const libraries = ['System.Windows.Forms', 'System.Drawing', 'System.Xaml', 'WPF\\WindowsFormsIntegration', 'WPF\\PresentationCore', 'WPF\\PresentationFramework', 'WPF\\WindowsBase'];
execFileSync(path.join(net, 'csc.exe'), ['/nologo', '/target:winexe', `/out:${exe}`, ...libraries.map((l) => `/r:${path.join(net, l)}.dll`), path.join(HERE, 'window.cs')]);

let failed = 0;
const check = (ok, what) => {
  if (!ok) failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`);
};
const shots = process.env.SCALING_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });

for (const [kind, w, h] of WINDOWS) {
  console.log(`${kind} ${w}x${h}`);
  const log = path.join(dir, `${kind}.log`);
  const said = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  /** What the window wrote down because of `run`. */
  const after = async (run, done) => {
    const from = said().length;
    const out = run();
    for (let i = 0; i < 30 && !said().slice(from).some(done); i++) await wait(50);
    return `${said().slice(from).join('; ') || 'nothing'} (${out})`;
  };
  const child = spawn(exe, [kind, log, String(w), String(h)], { stdio: 'inherit' });
  try {
    for (let i = 0; i < 100 && !said().includes('ready'); i++) await wait(100);
    if (!said().includes('ready')) throw new Error('the test window did not open');
    await wait(500);
    const capture = helper('capture', child.pid).trim().split(/\r?\n/);
    const png = Buffer.from(capture.filter((l) => !/^[US]:/.test(l)).join(''), 'base64');
    if (shots) fs.writeFileSync(path.join(shots, `${kind}.png`), png);
    const image = readPng(png);
    const controls = helper('controls', child.pid).split(/\r?\n/).map((l) => l.split('\t'));
    for (const [name, color] of Object.entries(COLORS)) {
      const seen = find(image, color);
      check(seen, `${name} is in the ${image.w}x${image.h} screenshot${seen ? ` at ${seen.x},${seen.y}` : ''}`);
      if (!seen) continue;
      const line = controls.find((c) => c[2] === name);
      const [x, y, cw, ch] = (line?.[5] ?? '').split(' ').map(Number);
      const off = Math.max(Math.abs(x + cw / 2 - seen.x), Math.abs(y + ch / 2 - seen.y));
      check(off <= 3, `${name} is listed at ${line?.[5] ?? 'nowhere'}`);
      for (const mode of ['post', '']) {
        const got = await after(() => input(child.pid, mode, { t: 'click', x: seen.x, y: seen.y }), (l) => /clicked|missed/.test(l));
        check(got.startsWith(`clicked ${name} (`), `${mode || 'real'} click at ${seen.x},${seen.y}: ${got}`);
      }
      const got = await after(() => input(child.pid, '', { t: 'click', control: name, role: 'button', id: line?.[0] ?? '' }), (l) => /clicked|missed/.test(l));
      check(got.startsWith(`clicked ${name} (`), `click by name: ${got}`);
    }
    for (const name of ['Last', 'First', 'Modern']) {
      const got = await after(() => input(child.pid, '', { t: 'click', control: name, role: 'button', id: '' }), (l) => /clicked|missed/.test(l));
      // On a hidden desktop WPF ignores posted clicks: it asks where the real pointer is.
      if (name === 'Modern' && / post\)$/.test(got)) continue;
      check(got.startsWith(`clicked ${name} (`), `click by name: ${got}`);
    }
    const typed = await after(() => input(child.pid, '', { t: 'fill', control: 'Note', role: '', id: '', text: 'scaled' }), (l) => l === 'text scaled');
    check(/text scaled/.test(typed), `fill in Note: ${typed}`);
  } catch (e) {
    check(false, String(e.stack || e));
  } finally {
    child.kill();
  }
}

if (WANTED) {
  // Without this a display that stayed at 100% would pass everything above.
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -Name D -Namespace S -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c); [DllImport("user32.dll")] public static extern IntPtr MonitorFromPoint(long p, int f); [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr m, int t, out uint x, out uint y);'; [void][S.D]::SetThreadDpiAwarenessContext([IntPtr]-4); $x=0; $y=0; [void][S.D]::GetDpiForMonitor([S.D]::MonitorFromPoint(0,1),0,[ref]$x,[ref]$y); $x`], { encoding: 'utf8' }).trim();
  check(Number(out) === (WANTED * 96) / 100, `the display is at ${Math.round((Number(out) / 96) * 100)}%`);
}
await wait(300);
fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
