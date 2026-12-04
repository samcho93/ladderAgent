// 브리지를 배포용 파일로 빌드
//   <out>/ladderagent-bridge.cjs     : 의존성까지 묶은 단일 스크립트 (macOS/Linux: node ladderagent-bridge.cjs)
//   <out>/LadderAgentBridge.exe      : Windows 단일 실행 파일 (Node SEA, 창 없는 GUI 서브시스템) — Windows 에서 빌드할 때만
// 사용: node bridge/build-exe.mjs [출력 폴더=build/download]
import { build } from 'esbuild';
import { inject } from 'postject';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const OUT = path.resolve(process.argv[2] || 'build/download');
const TMP = path.resolve('build/tmp');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });

const stripShebang = (s) => s.replace(/^(#![^\n]*\n)+/, '');

// ── 단일 스크립트 번들 ──
const bundled = path.join(TMP, 'bridge.cjs');
await build({
  entryPoints: ['bridge/server.mjs'],
  bundle: true, platform: 'node', format: 'cjs', target: 'node20',
  outfile: bundled, minify: true, legalComments: 'none',
  logLevel: 'warning',
});
const code = stripShebang(fs.readFileSync(bundled, 'utf8'));
const cjs = path.join(OUT, 'ladderagent-bridge.cjs');
fs.writeFileSync(cjs, '#!/usr/bin/env node\n' + code);
console.log('✓', path.relative(process.cwd(), cjs), (fs.statSync(cjs).size / 1024).toFixed(0) + ' KB');

if (process.platform !== 'win32') { console.log('(Windows 가 아니므로 exe 빌드는 건너뜀)'); process.exit(0); }

// ── Node SEA (단일 실행 파일) ──
const seaMain = path.join(TMP, 'sea-main.cjs'); // SEA 진입 스크립트에는 #! 줄이 없어야 함
fs.writeFileSync(seaMain, code);
const blob = path.join(TMP, 'sea-prep.blob');
const seaCfg = path.join(TMP, 'sea-config.json');
fs.writeFileSync(seaCfg, JSON.stringify({ main: seaMain, output: blob, disableExperimentalSEAWarning: true, useCodeCache: false }));
execFileSync(process.execPath, ['--experimental-sea-config', seaCfg], { stdio: 'inherit' });

const exe = path.join(OUT, 'LadderAgentBridge.exe');
fs.copyFileSync(process.execPath, exe);
await inject(exe, 'NODE_SEA_BLOB', fs.readFileSync(blob), { sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2' });

// PE 헤더의 Subsystem 을 WINDOWS_GUI(2) 로 바꿔 실행 시 콘솔 창이 뜨지 않게 한다
const buf = fs.readFileSync(exe);
const pe = buf.readUInt32LE(0x3c);
if (buf.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('PE 헤더를 찾지 못했습니다');
buf.writeUInt16LE(2, pe + 24 + 68);
fs.writeFileSync(exe, buf);
console.log('✓', path.relative(process.cwd(), exe), (fs.statSync(exe).size / 1048576).toFixed(1) + ' MB');

// 자동 업데이트용 버전 정보 (브리지가 download/version.json 을 확인한다)
const version = /BRIDGE_VERSION = '([\d.]+)'/.exec(fs.readFileSync(path.resolve('bridge/server.mjs'), 'utf8'))[1];
const exeBuf = fs.readFileSync(exe);
const manifest = { version, file: 'LadderAgentBridge.exe', size: exeBuf.length, sha256: crypto.createHash('sha256').update(exeBuf).digest('hex'), built: new Date().toISOString() };
fs.writeFileSync(path.join(OUT, 'version.json'), JSON.stringify(manifest, null, 2));
console.log('✓ version.json', version);
