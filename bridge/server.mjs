#!/usr/bin/env node
// LadderAgent 로컬 브리지 — 웹 앱(브라우저)이 이 PC 의 Claude 를 쓰도록 연결합니다.
//   mode 'cli' : 설치된 Claude Code CLI(`claude -p`)를 실행 → Claude 구독 로그인/CLI 인증을 그대로 사용
//   mode 'api' : 서버 쪽 Anthropic API 키(ANTHROPIC_API_KEY 또는 `ant auth login` 프로필)로 Claude API 호출
//
// 실행 방법
//   개발:   npm run bridge                       (콘솔에서 실행, 기본 http://127.0.0.1:18787)
//   배포:   LadderAgentBridge.exe 더블클릭       (Windows 단일 실행 파일, 아래 "설치 모드")
//           - %LOCALAPPDATA%\LadderAgent 에 자신을 복사하고, 로그인 시 자동 실행 + ladderagent:// 링크를 등록한 뒤
//             창 없이 백그라운드에서 실행됩니다. 이미 실행 중이면 바로 종료합니다.
//           - LadderAgentBridge.exe --uninstall  : 자동 실행·링크 등록 해제, 실행 중인 브리지 종료
//   기타 OS: node ladderagent-bridge.cjs
// 환경 변수: PORT, HOST, CLAUDE_BIN(claude 실행 파일 경로), ALLOWED_ORIGINS(쉼표 구분 추가 허용 출처), CLAUDE_MODEL
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { spawnClaude, claudeInfoSync } from './samstudy-claude.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gxStatus, gxInstall, gxExport, gxOpen, findGxWorks2 } from './gxworks.mjs';
import { startAutoUpdate, updateStatus, checkUpdate, applyUpdate } from './updater.mjs';

export const BRIDGE_VERSION = '1.7.0';   // 1.3.0: Claude CLI 연결을 SamStudy 공통 모듈로 · 1.4.0: GX Works2 .gxw 내보내기 · 1.5.0: GX Works2 에서 열기 · 1.6.0: 자동 업데이트 · 1.7.0: 템플릿 없는 기종 .gxw (같은 계열·GX Works2 새 프로젝트)
const PORT = Number(process.env.PORT || 18787);
const HOST = process.env.HOST || '127.0.0.1';
const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
const ORIGINS = [
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/,
  /^https:\/\/samcho93\.github\.io$/,
  /^https:\/\/((www|pay)\.)?irodmas\.com$/,                 // SamStudy 허브
  /^https:\/\/samstudy-pay\.[a-z0-9-]+\.workers\.dev$/,
  ...(process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
];
const originOk = (o) => !!o && ORIGINS.some((r) => (typeof r === 'string' ? r === o : r.test(o)));
// DNS 리바인딩 방지: Host 헤더가 루프백 이름일 때만 응답
const hostOk = (h) => !h || /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(h);

// 단일 실행 파일(Node SEA)로 실행 중인지: 실행 파일 이름이 node 가 아니면 배포용 exe
const IS_EXE = !/^node(\.exe)?$/i.test(path.basename(process.execPath));
const WIN = process.platform === 'win32';
const APP_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'LadderAgent');
const INSTALLED_EXE = path.join(APP_DIR, 'LadderAgentBridge.exe');
const ARGS = process.argv.slice(1).filter((a) => a.startsWith('--') || /^ladderagent:/i.test(a));

// exe 는 창 없는 GUI 프로그램이라 콘솔이 없으므로 로그를 파일로 남긴다
if (IS_EXE) {
  fs.mkdirSync(APP_DIR, { recursive: true });
  const logFile = path.join(APP_DIR, 'bridge.log');
  try { if (fs.statSync(logFile).size > 1e6) fs.truncateSync(logFile, 0); } catch { /* 없음 */ }
  const write = (lvl, a) => { try { fs.appendFileSync(logFile, `${new Date().toISOString()} ${lvl} ${a.map((x) => (x instanceof Error ? x.stack : String(x))).join(' ')}\n`); } catch { /* */ } };
  console.log = (...a) => write('INFO', a);
  console.error = (...a) => write('ERROR', a);
}

// CLI 세션 파일이 사용자 프로젝트 폴더를 어지럽히지 않도록 전용 작업 폴더에서 실행
const WORKDIR = path.join(os.tmpdir(), 'ladderagent-bridge');
fs.mkdirSync(WORKDIR, { recursive: true });

// ───────────────── Claude CLI 연결 ─────────────────
// SamStudy 공통 모듈 samstudy-claude (SamStudy 저장소 tools/samstudy-claude 의 사본):
//   SamStudy 데스크톱 앱에서 켜면 앱의 Claude 게이트웨이로, 혼자(또는 LadderAgentBridge.exe 로) 켜면 이 PC 의 claude 를 같은 규칙으로 찾아 직접 실행
// CLI 정보는 설치/로그인이 바뀔 수 있으므로 짧게만 캐시
let cliCache = { at: 0, bin: '', version: null };
function cliInfo() {
  if (Date.now() - cliCache.at < (cliCache.version ? 300000 : 15000)) return cliCache;
  const i = claudeInfoSync();
  cliCache = { at: Date.now(), bin: i.path || (i.via === 'samstudy' ? 'SamStudy 앱' : 'claude'), version: i.ok ? (i.version || '?') : null, via: i.via };
  return cliCache;
}

function runCli({ system, schema, prompt, sessionId, effort = 'medium' }) {
  return new Promise((resolve, reject) => {
    const { bin } = cliInfo();
    const args = [
      '-p', '--output-format', 'json',
      '--model', MODEL, '--effort', effort,
      '--tools', '',                 // 도구 없음: 텍스트 생성만 (셸·파일 접근 차단)
      '--strict-mcp-config',         // MCP 서버 불러오지 않음
      '--setting-sources', '',       // 사용자/프로젝트 설정·훅 무시 (빠르고 예측 가능)
      '--system-prompt', system,
      '--json-schema', JSON.stringify(schema),
    ];
    if (sessionId) args.push('--resume', sessionId);
    const child = spawnClaude(args, { cwd: WORKDIR, env: { ...process.env } });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { child.kill(); reject(new Error('Claude CLI 응답 시간 초과 (10분)')); }, 600000);
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`Claude CLI 를 실행하지 못했습니다 (${bin}): ${e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      let j;
      try { j = JSON.parse(out); } catch { return reject(new Error(`Claude CLI 출력 해석 실패 (종료 코드 ${code}): ${(err || out).slice(0, 400)}`)); }
      if (j.is_error) {
        const msg = String(j.result || j.subtype || err.slice(0, 300));
        if (/log ?in|auth|credential|401/i.test(msg)) return reject(new Error('Claude CLI 로그인이 필요합니다. 터미널에서 claude 를 실행해 로그인하세요. (' + msg.slice(0, 120) + ')'));
        return reject(new Error(`Claude CLI 오류: ${msg}`));
      }
      const data = j.structured_output ?? (() => { try { return JSON.parse(j.result); } catch { return null; } })();
      if (!data) return reject(new Error('Claude CLI 가 구조화된 결과를 반환하지 않았습니다'));
      resolve({ data, sessionId: j.session_id, costUsd: j.total_cost_usd, model: Object.keys(j.modelUsage || {})[0] || MODEL });
    });
    child.stdin.end(prompt);
  });
}

// ───────────────── 서버 쪽 Claude API ─────────────────
let anthropic = null;
async function apiClient() {
  if (anthropic) return anthropic;
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  anthropic = new Anthropic(); // ANTHROPIC_API_KEY → ANTHROPIC_AUTH_TOKEN → ant 로그인 프로필 순으로 자격 증명 확인
  return anthropic;
}
const apiConfigured = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE || fs.existsSync(path.join(os.homedir(), '.config', 'anthropic')));

async function runApi({ system, schema, messages, effort = 'medium' }) {
  const client = await apiClient();
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 64000,
    system,
    thinking: { type: 'adaptive' },
    output_config: { effort, format: { type: 'json_schema', schema } },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages,
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error('요청이 거절되었습니다: ' + (msg.stop_details?.explanation || ''));
  if (msg.stop_reason === 'max_tokens') throw new Error('응답이 너무 길어 잘렸습니다');
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return { data: JSON.parse(text), assistantContent: msg.content, model: msg.model };
}

function apiErrorText(e) {
  const s = e?.status;
  if (s === 401) return '서버의 API 키가 올바르지 않습니다 (401)';
  if (s === 429) return '요청 한도 초과 (429)';
  if (s) return `API 오류 (${s}): ${e.message}`;
  if (/Could not resolve authentication|apiKey/i.test(String(e?.message))) return '브리지에 API 자격 증명이 없습니다. ANTHROPIC_API_KEY 를 설정하거나 `ant auth login` 후 다시 실행하세요.';
  return String(e?.message || e);
}

// ───────────────── 설치 (Windows exe) ─────────────────
function reg(args) { execFileSync('reg', args, { windowsHide: true, stdio: 'ignore' }); }
const isInstalledCopy = () => path.resolve(process.execPath).toLowerCase() === path.resolve(INSTALLED_EXE).toLowerCase();

function registerWindows() {
  const exe = INSTALLED_EXE;
  reg(['add', 'HKCU\\Software\\Classes\\ladderagent', '/ve', '/d', 'URL:LadderAgent Bridge', '/f']);
  reg(['add', 'HKCU\\Software\\Classes\\ladderagent', '/v', 'URL Protocol', '/d', '', '/f']);
  reg(['add', 'HKCU\\Software\\Classes\\ladderagent\\shell\\open\\command', '/ve', '/d', `"${exe}" "%1"`, '/f']);
  reg(['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'LadderAgentBridge', '/d', `"${exe}" --autostart`, '/f']);
}
function unregisterWindows() {
  for (const a of [['delete', 'HKCU\\Software\\Classes\\ladderagent', '/f'], ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'LadderAgentBridge', '/f']]) {
    try { reg(a); } catch { /* 이미 없음 */ }
  }
}

async function probe() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(2500) });
    const j = await r.json();
    return j?.name === 'ladderagent-bridge' ? j : null;
  } catch { return null; }
}
async function shutdownRunning() {
  try { await fetch(`http://127.0.0.1:${PORT}/shutdown`, { method: 'POST', signal: AbortSignal.timeout(2500) }); } catch { /* */ }
  for (let i = 0; i < 20 && (await probe()); i++) await new Promise((r) => setTimeout(r, 250));
}

/** exe 실행 시: 설치 위치로 복사·등록 후 그 사본으로 실행. true 를 돌려주면 이 프로세스는 종료해야 함 */
async function installIfNeeded() {
  if (!IS_EXE || !WIN) return false;
  if (isInstalledCopy()) { try { registerWindows(); } catch (e) { console.error('등록 실패', e); } return false; }
  // 다운로드 폴더 등에서 실행됨 → 설치 위치로 복사 (구버전이 실행 중이면 종료 후 교체)
  fs.mkdirSync(APP_DIR, { recursive: true });
  const running = await probe();
  if (running && running.version !== BRIDGE_VERSION) await shutdownRunning();
  else if (running) { registerWindows(); return true; } // 같은 버전이 이미 실행 중
  for (let i = 0; ; i++) {
    try { fs.copyFileSync(process.execPath, INSTALLED_EXE); break; } catch (e) {
      if (i >= 10) { console.error('설치 파일 복사 실패', e); return false; } // 복사 실패 시 현재 위치에서 그냥 실행
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  registerWindows();
  spawn(INSTALLED_EXE, ['--installed'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  console.log(`설치 완료: ${INSTALLED_EXE}`);
  return true;
}

async function uninstall() {
  await shutdownRunning();
  if (WIN) unregisterWindows();
  // 실행 파일 자신은 실행 중이라 바로 지울 수 없음 → 잠시 뒤 지우는 명령을 남긴다
  if (WIN && fs.existsSync(APP_DIR)) {
    spawn('cmd.exe', ['/c', `ping 127.0.0.1 -n 3 >nul & rmdir /s /q "${APP_DIR}"`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
  console.log('LadderAgent 브리지 제거 완료');
}

// ───────────────── HTTP ─────────────────
const readBody = (req) => new Promise((resolve, reject) => {
  let b = ''; req.on('data', (d) => { b += d; if (b.length > 2e6) req.destroy(); });
  req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { reject(e); } });
});

function health() {
  const c = cliInfo();
  return {
    ok: true, name: 'ladderagent-bridge', version: BRIDGE_VERSION, model: MODEL, platform: process.platform,
    installed: IS_EXE && isInstalledCopy(),
    cli: { available: !!c.version, version: c.version, bin: c.bin },
    api: { configured: apiConfigured() },
    update: (({ enabled, latest, available, phase, received, total, error }) => ({ enabled, latest, available, phase, received, total, error }))(updateStatus()),
    gxworks: { ...(({ installed, version, cpus }) => ({ installed, version, cpus }))(gxStatus()), gxworks2: findGxWorks2() },
  };
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  const cors = {
    'Access-Control-Allow-Origin': originOk(origin) ? origin : 'null',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Private-Network': 'true', // HTTPS 페이지 → localhost 접근 (Chrome Private Network Access)
    Vary: 'Origin',
  };
  const send = (code, body) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
  if (!hostOk(req.headers.host)) return send(403, { ok: false, error: 'invalid host' });
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  if (origin && !originOk(origin)) return send(403, { ok: false, error: `허용되지 않은 출처: ${origin}` });

  try {
    if (req.method === 'GET' && req.url === '/health') return send(200, health());
    if (req.method === 'POST' && req.url === '/shutdown') {
      send(200, { ok: true });
      console.log('종료 요청');
      setTimeout(() => process.exit(0), 150);
      return;
    }
    if (req.method === 'POST' && req.url === '/generate') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(415, { ok: false, error: 'application/json 만 허용' });
      const body = await readBody(req);
      const { mode, system, schema } = body;
      if (!system || !schema) return send(400, { ok: false, error: 'system, schema 가 필요합니다' });
      const t0 = Date.now();
      if (mode === 'cli') {
        if (typeof body.prompt !== 'string') return send(400, { ok: false, error: 'prompt 가 필요합니다' });
        const r = await runCli({ system, schema, prompt: body.prompt, sessionId: body.sessionId, effort: body.effort });
        console.log(`[cli] ${((Date.now() - t0) / 1000).toFixed(1)}s  $${(r.costUsd ?? 0).toFixed(4)}  session=${r.sessionId}`);
        return send(200, { ok: true, ...r });
      }
      if (mode === 'api') {
        if (!Array.isArray(body.messages)) return send(400, { ok: false, error: 'messages 가 필요합니다' });
        try {
          const r = await runApi({ system, schema, messages: body.messages, effort: body.effort });
          console.log(`[api] ${((Date.now() - t0) / 1000).toFixed(1)}s`);
          return send(200, { ok: true, ...r });
        } catch (e) { return send(502, { ok: false, error: apiErrorText(e) }); }
      }
      return send(400, { ok: false, error: "mode 는 'cli' 또는 'api'" });
    }
    // 브리지 자동 업데이트: GET 상태 · POST 확인 후 새 버전이 있으면 받아서 교체
    if (req.method === 'GET' && req.url === '/update') return send(200, { ok: true, ...updateStatus() });
    if (req.method === 'POST' && req.url === '/update') {
      if (!updateStatus().enabled) return send(400, { ok: false, error: '설치된 브리지(exe)에서만 자동 업데이트할 수 있습니다' });
      const s = await checkUpdate();
      if (!s.available) return send(200, { ok: true, updated: false, ...updateStatus() });
      applyUpdate().catch(() => {});
      return send(202, { ok: true, updating: true, from: BRIDGE_VERSION, to: s.latest });
    }
    // GX Works2 프로젝트(.gxw) 내보내기 (GXWorks Agent)
    if (req.method === 'GET' && req.url === '/gxworks/status') return send(200, { ok: true, ...gxStatus() });
    if (req.method === 'POST' && req.url === '/gxworks/install') return send(200, { ok: true, ...gxInstall() });
    if (req.method === 'POST' && req.url === '/gxworks/open') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(415, { ok: false, error: 'application/json 만 허용' });
      const body = await readBody(req);
      if (typeof body.il !== 'string') return send(400, { ok: false, error: 'il 이 필요합니다' });
      try { return send(200, { ok: true, ...(await gxOpen({ il: body.il, comments: body.comments, cpu: body.cpu, name: body.name })) }); }
      catch (e) { return send(e.code === 'NOT_INSTALLED' ? 409 : 500, { ok: false, code: e.code, error: String(e?.message || e) }); }
    }
    if (req.method === 'POST' && req.url === '/gxworks/export') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(415, { ok: false, error: 'application/json 만 허용' });
      const body = await readBody(req);
      if (typeof body.il !== 'string') return send(400, { ok: false, error: 'il 이 필요합니다' });
      try { return send(200, { ok: true, ...(await gxExport({ il: body.il, comments: body.comments, cpu: body.cpu })) }); }
      catch (e) { return send(e.code === 'NOT_INSTALLED' ? 409 : 500, { ok: false, code: e.code, error: String(e?.message || e) }); }
    }
    send(404, { ok: false, error: 'not found' });
  } catch (e) {
    console.error(e);
    send(500, { ok: false, error: String(e?.message || e) });
  }
});

async function main() {
  if (ARGS.includes('--uninstall') || ARGS.some((a) => /^ladderagent:[/]*uninstall/i.test(a))) { await uninstall(); process.exit(0); }
  if (await installIfNeeded()) process.exit(0);
  const running = await probe();
  if (running) {
    if (running.version === BRIDGE_VERSION || !IS_EXE) { console.log(`이미 실행 중입니다 (v${running.version}, 포트 ${PORT})`); process.exit(0); }
    await shutdownRunning(); // 구버전 교체
  }
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`포트 ${PORT} 이(가) 이미 다른 프로그램에서 사용 중입니다. PORT 환경 변수로 다른 포트를 지정하고 앱 설정의 브리지 주소도 바꾸세요.`);
    else console.error(e);
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    startAutoUpdate({ version: BRIDGE_VERSION, appDir: APP_DIR, enabled: IS_EXE && WIN && isInstalledCopy() });
    const h = health();
    console.log(`LadderAgent 브리지 v${BRIDGE_VERSION}: http://${HOST}:${PORT}${IS_EXE ? ` (${process.execPath})` : ''}`);
    console.log(`  Claude CLI : ${h.cli.version ? `${h.cli.version} (${h.cli.bin})` : '찾지 못함 — Claude Code 설치 또는 CLAUDE_BIN 지정'}`);
    console.log(`  Claude API : ${h.api.configured ? '자격 증명 있음' : '없음 (ANTHROPIC_API_KEY 또는 ant auth login)'}`);
    console.log(`  모델       : ${MODEL}`);
  });
}
main();
