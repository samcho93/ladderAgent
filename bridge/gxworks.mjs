// GX Works2 프로젝트(.gxw) 내보내기 — GXWorks Agent(Arienax, AGPL-3.0) MCP 서버를 별도 프로그램으로 받아 실행한다.
//   - 패키지에 들어 있는 빈 래더 템플릿(.gxw)을 불러와 MAIN 에 니모닉과 디바이스 코멘트를 써 넣는다.
//   - GX Works2 가 없어도 오프라인으로 .gxw 를 만든다 (컴파일·코드 체크는 GX Works2 가 있을 때만 자동 실행).
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RELEASE_TAG = 'v0.4.4-20261129';   // 동작을 확인한 버전으로 고정
const ASSET = 'GXWorks-Agent-MCP-windows-x64.zip';
const ASSET_URL = `https://github.com/Arienax/gxworks-agent/releases/download/${RELEASE_TAG}/${ASSET}`;
const BASE = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'LadderAgent', 'gxworks-agent');
const PKG = path.join(BASE, 'mcp', 'GXWorks-Agent-MCP');
const EXE = process.env.GXWORKS_AGENT_EXE || path.join(PKG, 'gxworks-agent-mcp.exe');

/** 템플릿이 있는 CPU (패키지의 blank-ladder-projects 기준) */
const TEMPLATES = [
  { re: /^Q03UDV/i, cpu: 'Q03UDV', file: 'projects/Q03UDV.gxw' },
  { re: /^FX3U/i, cpu: 'FX3U/FX3UC', file: 'projects/FX3U/FX3UC.gxw' },
];

// GXWorks Agent 는 작업 폴더에 한글이 있거나 상태 폴더 경로가 길면(260자) 실패한다 → 짧은 영문 경로를 쓴다
function stateDir() {
  const cands = [path.join(process.env.SystemDrive || 'C:', path.sep, 'LadderAgent', 'gx'), path.join(os.tmpdir(), 'lagx')];
  for (const d of cands) {
    if (!/^[\x20-\x7e]+$/.test(d)) continue;
    try { fs.mkdirSync(d, { recursive: true }); fs.accessSync(d, fs.constants.W_OK); return d; } catch { /* 다음 후보 */ }
  }
  throw new Error('GX Works 작업 폴더(영문 경로)를 만들 수 없습니다. C:\\LadderAgent 폴더 쓰기 권한을 확인하세요.');
}

const st = { installing: false, received: 0, total: 0, phase: '', error: '' };

export function gxStatus() {
  let version = null;
  try { version = JSON.parse(fs.readFileSync(path.join(PKG, 'release.json'), 'utf8')).version; } catch { /* 미설치 */ }
  return {
    available: process.platform === 'win32',
    installed: fs.existsSync(EXE), version, tag: RELEASE_TAG, exe: EXE,
    installing: st.installing, phase: st.phase, received: st.received, total: st.total, error: st.error,
    cpus: TEMPLATES.map((t) => t.cpu),
    source: 'https://github.com/Arienax/gxworks-agent (AGPL-3.0)',
  };
}

/** GitHub 릴리스에서 MCP 패키지(약 370MB)를 받아 풀기 — 백그라운드로 진행, gxStatus 로 진행률 확인 */
export function gxInstall() {
  if (process.platform !== 'win32') throw new Error('GX Works 연동은 Windows 에서만 됩니다.');
  if (st.installing) return gxStatus();
  Object.assign(st, { installing: true, received: 0, total: 0, phase: '내려받는 중', error: '' });
  (async () => {
    const zip = path.join(BASE, ASSET);
    try {
      fs.mkdirSync(BASE, { recursive: true });
      const r = await fetch(ASSET_URL, { redirect: 'follow' });
      if (!r.ok || !r.body) throw new Error(`다운로드 실패 (HTTP ${r.status})`);
      st.total = Number(r.headers.get('content-length') || 0);
      const out = fs.createWriteStream(zip);
      for await (const chunk of r.body) { st.received += chunk.length; if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok)); }
      await new Promise((ok, no) => out.end((e) => (e ? no(e) : ok())));
      st.phase = '압축 푸는 중';
      fs.rmSync(path.join(BASE, 'mcp'), { recursive: true, force: true });
      fs.mkdirSync(path.join(BASE, 'mcp'), { recursive: true });
      execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', path.join(BASE, 'mcp')], { windowsHide: true, stdio: 'ignore' });
      if (!fs.existsSync(EXE)) throw new Error('압축을 풀었지만 gxworks-agent-mcp.exe 를 찾지 못했습니다');
      st.phase = '완료';
      console.log(`[gxworks] GXWorks Agent ${RELEASE_TAG} 설치: ${PKG}`);
    } catch (e) {
      st.error = String(e?.message || e); st.phase = '실패';
      console.error('[gxworks] 설치 실패', e);
    } finally {
      st.installing = false;
      removeLater(zip);
    }
  })();
  return gxStatus();
}

/** 백신 검사 등으로 잠긴 파일은 잠시 뒤 다시 지운다 */
function removeLater(file, tries = 20) {
  try { fs.rmSync(file, { force: true }); if (!fs.existsSync(file)) return; } catch { /* 잠김 */ }
  if (tries > 0) setTimeout(() => removeLater(file, tries - 1), 3000);
}
// 이전 설치에서 남은 압축 파일 정리
removeLater(path.join(BASE, ASSET), 3);

/** 패키지 안의 빈 래더 템플릿을 꺼낸다 */
function templateFor(cpu) {
  const t = TEMPLATES.find((x) => x.re.test(cpu || ''));
  if (!t) throw new Error(`${cpu} 용 .gxw 템플릿이 없습니다. 지금은 ${TEMPLATES.map((x) => x.cpu).join(', ')} 만 지원합니다.`);
  const dir = path.join(stateDir(), 'templates');
  const file = path.join(dir, t.file);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dir, { recursive: true });
    const xz = path.join(PKG, 'gxw', 'templates', 'blank-ladder-projects.zip.xz');
    execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', xz, '-C', dir], { windowsHide: true, stdio: 'ignore' });
    if (!fs.existsSync(file)) throw new Error('템플릿 .gxw 를 꺼내지 못했습니다');
  }
  return { ...t, file };
}

/** 표준 입출력 MCP 세션 (한 번의 내보내기 동안만 유지) */
class McpSession {
  constructor(cwd) {
    this.p = spawn(EXE, ['--local'], { cwd, env: { ...process.env, APPDATA: cwd }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.buf = ''; this.id = 0; this.wait = new Map(); this.err = '';
    this.p.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
        if (!line.trim()) continue;
        try { const m = JSON.parse(line); const w = this.wait.get(m.id); if (w) { this.wait.delete(m.id); w(m); } } catch { /* 로그 줄 */ }
      }
    });
    this.p.stderr.on('data', (d) => { this.err = (this.err + d).slice(-4000); });
    this.exited = new Promise((ok) => this.p.on('exit', (code) => { for (const w of this.wait.values()) w({ error: { message: `GXWorks Agent 가 종료되었습니다 (code ${code}) ${this.err.slice(-500)}` } }); this.wait.clear(); ok(); }));
    this.p.on('error', (e) => { this.err += String(e); });
  }
  req(method, params, timeoutMs = 180000) {
    return new Promise((ok, no) => {
      const id = ++this.id;
      const t = setTimeout(() => { this.wait.delete(id); no(new Error(`GXWorks Agent 응답 시간 초과 (${method})`)); }, timeoutMs);
      this.wait.set(id, (m) => { clearTimeout(t); m.error ? no(new Error(m.error.message || JSON.stringify(m.error))) : ok(m.result); });
      this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  async init() {
    await this.req('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ladderagent-bridge', version: '1' } });
    this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  }
  async call(name, args) {
    const r = await this.req('tools/call', { name, arguments: args });
    let sc = r?.structuredContent;
    if (!sc) { try { sc = JSON.parse(r?.content?.[0]?.text || '{}'); } catch { sc = {}; } }
    if (r?.isError || sc.ok === false) {
      const e = sc.error || {};
      throw new Error(`${name}: ${e.message || e.code || 'failed'}${e.details ? ' ' + JSON.stringify(e.details).slice(0, 400) : ''}`);
    }
    return sc.data ?? sc;
  }
  close() { try { this.p.stdin.end(); this.p.kill(); } catch { /* 이미 종료 */ } }
}

/** 니모닉 → GXWorks Agent 명령 레코드. 회로 설명(*)과 END 는 넣지 않는다 */
export function ilToRecords(il) {
  const out = [];
  for (const raw of String(il).split(/\r?\n/)) {
    const line = raw.replace(/^\s*\d+\s+/, '').trim();
    if (!line || line.startsWith('*') || line.startsWith(';')) continue;
    const [op, ...args] = line.split(/\s+/);
    if (/^END$/i.test(op)) continue;
    out.push({ op: op.toUpperCase(), args });
  }
  return out;
}

let queue = Promise.resolve();

/** 템플릿 .gxw 에 프로그램과 코멘트를 써 넣고 결과 파일을 돌려준다 */
export function gxExport({ il, comments, cpu }) {
  const job = queue.then(() => doExport({ il, comments, cpu }));
  queue = job.catch(() => {});
  return job;
}

async function doExport({ il, comments, cpu }) {
  if (!fs.existsSync(EXE)) throw Object.assign(new Error('GXWorks Agent 가 설치되어 있지 않습니다'), { code: 'NOT_INSTALLED' });
  const records = ilToRecords(il);
  if (!records.length) throw new Error('내보낼 명령이 없습니다');
  const tpl = templateFor(cpu);
  const cwd = stateDir();
  const s = new McpSession(cwd);
  const t0 = Date.now();
  let projectId = null;
  try {
    await s.init();
    const imp = await s.call('import_gxw_project', { path: tpl.file, program: 'MAIN' });
    projectId = imp.project_id;
    const ctx = await s.call('get_generation_context', { user_requirement: 'Insert the supplied LadderAgent program before END.', read_budget_tokens: 8000 });
    const net = ctx?.document?.current_model?.networks || [];
    const end = net.flatMap((n) => n.raw_instructions || []).find((r) => r.op === 'END');
    const device_comments = {};
    for (const [a, c] of Object.entries(comments || {})) if (a && c) device_comments[a.toUpperCase()] = String(c).slice(0, 32);
    const patch = { instruction_edits: [{ operation: 'insert_before', record_index: end ? end.record_index : 0, instructions: records }] };
    if (Object.keys(device_comments).length) patch.device_comments = device_comments;
    const r = await s.call('patch_program', { save_policy: 'checked', patch });
    const gxw = (r.artifacts || []).find((a) => a.id === 'gxw' && a.available);
    if (!gxw?.path || r.delivery?.actual_format !== 'gxw') throw new Error(`.gxw 를 만들지 못했습니다: ${r.delivery?.reason || '알 수 없는 이유'}`);
    const data = fs.readFileSync(gxw.path);
    console.log(`[gxworks] ${tpl.cpu} .gxw ${records.length}명령 ${r.program_size?.steps ?? '?'}스텝 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return {
      gxw: data.toString('base64'), size: data.length, cpu: tpl.cpu,
      instructions: records.length, steps: r.program_size?.steps ?? null,
      native: r.validation || {}, comments: Object.keys(device_comments).length,
    };
  } finally {
    s.close();
    await Promise.race([s.exited, new Promise((ok) => setTimeout(ok, 3000))]);
    if (projectId) fs.rmSync(path.join(cwd, 'gxworks-agent', 'mcp-workspace', 'projects', projectId), { recursive: true, force: true });
  }
}

// ───────────────── GX Works2 에서 열기 ─────────────────
/** GX Works2 실행 파일 (GD2.exe) 찾기: 환경 변수 → 흔한 설치 경로 */
export function findGxWorks2() {
  if (process.env.GXWORKS2_EXE && fs.existsSync(process.env.GXWORKS2_EXE)) return process.env.GXWORKS2_EXE;
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, 'C:\\Program Files (x86)', 'C:\\Program Files', 'D:\\Program Files (x86)', 'D:\\'].filter(Boolean);
  for (const r of roots) {
    for (const rel of [['MELSOFT', 'GPPW2', 'GD2.exe'], ['GPPW2', 'GD2.exe']]) {
      const p = path.join(r, ...rel);
      try { if (fs.existsSync(p)) return p; } catch { /* */ }
    }
  }
  return null;
}

/** .gxw 연결 프로그램이 등록되어 있는지 */
function gxwAssociated() {
  try { execFileSync('reg', ['query', 'HKCR\\.gxw'], { windowsHide: true, stdio: 'ignore' }); return true; } catch { return false; }
}

const safeName = (n) => (String(n || 'ladder').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 80) || 'ladder');

/** .gxw 를 만들어 문서\LadderAgent 에 저장하고 GX Works2 로 연다 (없으면 탐색기로 파일 위치 표시) */
export async function gxOpen({ il, comments, cpu, name }) {
  const r = await gxExport({ il, comments, cpu });
  const dir = path.join(os.homedir(), 'Documents', 'LadderAgent');
  fs.mkdirSync(dir, { recursive: true });
  const base = safeName(name);
  let file = path.join(dir, `${base}.gxw`);
  const data = Buffer.from(r.gxw, 'base64');
  // 같은 이름 파일이 GX Works2 에서 열려 있으면 잠겨 있으므로 번호를 붙인다
  for (let i = 2; ; i++) {
    try { fs.writeFileSync(file, data); break; } catch (e) {
      if (i > 50 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
      file = path.join(dir, `${base}_${i}.gxw`);
    }
  }
  const gx = findGxWorks2();
  let opened = 'explorer';
  if (gx) { spawn(gx, [file], { detached: true, stdio: 'ignore', windowsHide: false }).unref(); opened = 'gxworks2'; }
  else if (gxwAssociated()) { spawn('cmd.exe', ['/d', '/s', '/c', `start "" "${file}"`], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref(); opened = 'association'; }
  else spawn('explorer.exe', [`/select,${file}`], { detached: true, stdio: 'ignore' }).unref();
  console.log(`[gxworks] 열기 ${file} → ${opened}`);
  const { gxw, ...rest } = r;
  return { ...rest, path: file, opened, gxworks2: gx };
}
