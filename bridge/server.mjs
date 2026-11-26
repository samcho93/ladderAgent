#!/usr/bin/env node
// LadderAgent 로컬 브리지 — 웹 앱(브라우저)이 이 PC 의 Claude 를 쓰도록 연결합니다.
//   mode 'cli' : 설치된 Claude Code CLI(`claude -p`)를 실행 → Claude 구독 로그인/CLI 인증을 그대로 사용
//   mode 'api' : 서버 쪽 Anthropic API 키(ANTHROPIC_API_KEY 또는 `ant auth login` 프로필)로 Claude API 호출
//                → 브라우저에 API 키를 넣지 않아도 됨
//
// 실행:  npm run bridge        (기본 http://127.0.0.1:18787)
// 환경 변수: PORT, HOST, CLAUDE_BIN(claude 실행 파일 경로), ALLOWED_ORIGINS(쉼표 구분 추가 허용 출처), CLAUDE_MODEL
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = Number(process.env.PORT || 18787);
const HOST = process.env.HOST || '127.0.0.1';
const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
const ORIGINS = [
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/,
  /^https:\/\/samcho93\.github\.io$/,
  ...(process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
];
const originOk = (o) => !!o && ORIGINS.some((r) => (typeof r === 'string' ? r === o : r.test(o)));

// CLI 세션 파일이 사용자 프로젝트 폴더를 어지럽히지 않도록 전용 작업 폴더에서 실행
const WORKDIR = path.join(os.tmpdir(), 'ladderagent-bridge');
fs.mkdirSync(WORKDIR, { recursive: true });

// ───────────────── Claude CLI 위치 찾기 ─────────────────
function findClaude() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  if (process.platform !== 'win32') return 'claude';
  // Windows: npm 전역 설치는 claude.cmd 셸 래퍼 → 실제 실행 파일(claude.exe)을 직접 실행해야 인자 이스케이프가 안전.
  //   `where` 출력은 콘솔 코드페이지라 한글 사용자 경로가 깨질 수 있어 PATH 를 직접 탐색한다.
  const npmExe = (dir) => path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'npm'));
  dirs.push(path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.claude', 'local'));
  for (const d of dirs) {
    for (const c of [path.join(d, 'claude.exe'), npmExe(d)]) { try { if (fs.existsSync(c)) return c; } catch { /* */ } }
  }
  return 'claude.exe';
}
const CLAUDE = findClaude();

function cliVersion() {
  try { return execFileSync(CLAUDE, ['--version'], { encoding: 'utf8', timeout: 60000 }).trim(); } catch { return null; }
}

function runCli({ system, schema, prompt, sessionId, effort = 'medium' }) {
  return new Promise((resolve, reject) => {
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
    const child = spawn(CLAUDE, args, { cwd: WORKDIR, windowsHide: true, env: { ...process.env } });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { child.kill(); reject(new Error('Claude CLI 응답 시간 초과 (10분)')); }, 600000);
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`Claude CLI 를 실행하지 못했습니다 (${CLAUDE}): ${e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      let j;
      try { j = JSON.parse(out); } catch { return reject(new Error(`Claude CLI 출력 해석 실패 (종료 코드 ${code}): ${(err || out).slice(0, 400)}`)); }
      if (j.is_error) return reject(new Error(`Claude CLI 오류: ${j.result || j.subtype || err.slice(0, 300)}`));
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

// ───────────────── HTTP ─────────────────
let cliInfo = null; // { version } 캐시
const readBody = (req) => new Promise((resolve, reject) => {
  let b = ''; req.on('data', (d) => { b += d; if (b.length > 2e6) req.destroy(); });
  req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { reject(e); } });
});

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
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  if (origin && !originOk(origin)) return send(403, { ok: false, error: `허용되지 않은 출처: ${origin}` });

  try {
    if (req.method === 'GET' && req.url === '/health') {
      if (!cliInfo) cliInfo = { version: cliVersion() };
      return send(200, { ok: true, name: 'ladderagent-bridge', model: MODEL, cli: { available: !!cliInfo.version, version: cliInfo.version, bin: CLAUDE }, api: { configured: apiConfigured() } });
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
    send(404, { ok: false, error: 'not found' });
  } catch (e) {
    console.error(e);
    send(500, { ok: false, error: String(e?.message || e) });
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`포트 ${PORT} 이(가) 이미 사용 중입니다. 다른 포트로 실행하세요: PORT=18788 npm run bridge (앱 설정의 브리지 주소도 변경)`);
  else console.error(e);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const v = cliVersion(); cliInfo = { version: v };
  console.log(`LadderAgent 브리지: http://${HOST}:${PORT}`);
  console.log(`  Claude CLI : ${v ? `${v} (${CLAUDE})` : '찾지 못함 — CLAUDE_BIN 으로 경로 지정'}`);
  console.log(`  Claude API : ${apiConfigured() ? '자격 증명 있음' : '없음 (ANTHROPIC_API_KEY 또는 ant auth login)'}`);
  console.log(`  모델       : ${MODEL}`);
});
