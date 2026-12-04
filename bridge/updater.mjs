// 브리지 자동 업데이트
//   배포 사이트의 download/version.json 을 확인해 새 버전이 있으면 exe 를 받아(크기·SHA-256 확인) 실행한다.
//   새 exe 는 installIfNeeded() 로 실행 중인 구버전을 종료하고 설치 위치의 파일을 교체한 뒤 다시 실행된다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const UPDATE_BASE = (process.env.LADDERAGENT_UPDATE_URL || 'https://samcho93.github.io/ladderAgent/download/').replace(/\/?$/, '/');
const FIRST_CHECK_MS = 20_000;
const INTERVAL_MS = 6 * 3600_000;

const st = { enabled: false, checking: false, latest: null, available: false, phase: '', received: 0, total: 0, error: null, checkedAt: null };
let ctx = null; // { version, appDir, log }

export const verLess = (a, b) => {
  const x = String(a || '0').split('.').map(Number), y = String(b || '0').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return false;
};

export const updateStatus = () => ({ ...st, current: ctx?.version, source: UPDATE_BASE });

async function fetchManifest() {
  const r = await fetch(UPDATE_BASE + 'version.json?t=' + Date.now(), { signal: AbortSignal.timeout(15000), cache: 'no-store' });
  if (!r.ok) throw new Error(`version.json HTTP ${r.status}`);
  const m = await r.json();
  if (!/^\d+\.\d+\.\d+$/.test(m.version || '')) throw new Error('version.json 형식 오류');
  return m;
}

export async function checkUpdate() {
  if (st.checking) return updateStatus();
  st.checking = true; st.error = null;
  try {
    const m = await fetchManifest();
    st.latest = m.version; st.available = verLess(ctx.version, m.version); st.checkedAt = new Date().toISOString();
    return { ...updateStatus(), manifest: m };
  } catch (e) { st.error = String(e?.message || e); return updateStatus(); }
  finally { st.checking = false; }
}

let applying = null;
/** 새 버전을 받아 실행한다. 성공하면 새 exe 가 이 프로세스에 /shutdown 을 보내 교체한다. */
export function applyUpdate() {
  if (!st.enabled) return Promise.reject(new Error('설치된 브리지(exe)에서만 자동 업데이트할 수 있습니다'));
  if (applying) return applying;
  applying = (async () => {
    try {
      st.phase = '확인'; st.error = null;
      const r0 = await checkUpdate();
      const m = r0.manifest;
      if (!m) throw new Error(st.error || 'version.json 을 읽지 못했습니다');
      if (!verLess(ctx.version, m.version)) { st.phase = ''; return { updated: false, latest: m.version }; }
      const dir = path.join(ctx.appDir, 'update');
      fs.mkdirSync(dir, { recursive: true });
      const out = path.join(dir, `LadderAgentBridge-${m.version}.exe`);
      st.phase = '다운로드'; st.received = 0; st.total = m.size || 0;
      const r = await fetch(UPDATE_BASE + (m.file || 'LadderAgentBridge.exe') + '?v=' + m.version, { signal: AbortSignal.timeout(15 * 60_000) });
      if (!r.ok || !r.body) throw new Error(`다운로드 HTTP ${r.status}`);
      st.total = Number(r.headers.get('content-length')) || st.total;
      const hash = crypto.createHash('sha256');
      const src = Readable.fromWeb(r.body);
      src.on('data', (d) => { st.received += d.length; hash.update(d); });
      await pipeline(src, fs.createWriteStream(out));
      if (m.size && fs.statSync(out).size !== m.size) throw new Error('다운로드 크기가 맞지 않습니다');
      if (m.sha256 && hash.digest('hex') !== m.sha256.toLowerCase()) { fs.rmSync(out, { force: true }); throw new Error('SHA-256 이 맞지 않습니다'); }
      st.phase = '설치';
      ctx.log(`업데이트 실행: v${ctx.version} → v${m.version} (${out})`);
      spawn(out, ['--update'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      return { updated: true, from: ctx.version, to: m.version };
    } catch (e) {
      st.error = String(e?.message || e); st.phase = '';
      ctx.log('업데이트 실패: ' + st.error);
      throw e;
    } finally { applying = null; }
  })();
  return applying;
}

/** 설치된 exe 로 실행 중일 때만 주기적으로 확인·자동 적용 */
export function startAutoUpdate({ version, appDir, enabled, log = console.log }) {
  ctx = { version, appDir, log };
  st.enabled = !!enabled && process.env.LADDERAGENT_NO_AUTOUPDATE !== '1';
  // 지난 업데이트에서 남은 파일 정리
  try { for (const f of fs.readdirSync(path.join(appDir, 'update'))) if (!f.includes(version)) fs.rmSync(path.join(appDir, 'update', f), { force: true }); } catch { /* */ }
  if (!st.enabled) return;
  const tick = async () => {
    const s = await checkUpdate();
    if (s.available) applyUpdate().catch(() => {});
  };
  setTimeout(tick, FIRST_CHECK_MS).unref();
  setInterval(tick, INTERVAL_MS).unref();
}
