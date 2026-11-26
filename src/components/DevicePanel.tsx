// 시뮬레이션 패널: 버튼·램프·실린더 같은 2D 기구를 I/O 에 연결해 래더를 시험한다.
//   - 조작 기구(버튼/스위치/비상정지/센서)는 입력 X 를 만든다 (b접점 배선이면 반전)
//   - 출력 Y 는 램프·부저·모터·실린더 솔레노이드를 구동한다
//   - 실린더는 행정 시간에 따라 움직이고 전진끝/후진끝 센서 입력을 만든다
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { IOEntry } from '../ladder/model';
import type { Monitor } from './LadderEditor';
import { DEVICE_TYPES, autoDevices, newDevice, type Device, type DeviceType, type LampColor } from '../sim/devices';

interface Props {
  devices: Device[];
  io: IOEntry[];
  onChange: (d: Device[], label: string) => void;
  monitor: Monitor | null;
  running: boolean;
  setInput: (addr: string, v: boolean) => void;
  resetKey: number;
}

const LAMP: Record<LampColor, string> = { red: '#ef4444', green: '#22c55e', yellow: '#facc15', white: '#f8fafc', blue: '#3b82f6' };
const OPERATORS: DeviceType[] = ['pushbutton', 'selector', 'estop', 'sensor'];
const GAP = 8, SNAP = 8, EST_H = 124;
const cardW = (d: Device) => (d.type.startsWith('cylinder') ? 200 : 112);
const hasPos = (d: Device) => typeof d.px === 'number' && typeof d.py === 'number';

/** 위치가 없는 기구는 기존 기구 아래에 흐름 배치 */
export function layoutDevices(ds: Device[], width: number): Record<string, { x: number; y: number }> {
  const out: Record<string, { x: number; y: number }> = {};
  let bottom = 0;
  for (const d of ds) if (hasPos(d)) { out[d.id] = { x: d.px!, y: d.py! }; bottom = Math.max(bottom, d.py! + EST_H); }
  let x = GAP, y = bottom ? bottom + GAP : GAP;
  for (const d of ds) {
    if (hasPos(d)) continue;
    const w = cardW(d);
    if (x > GAP && x + w > width - GAP) { x = GAP; y += EST_H + GAP; }
    out[d.id] = { x, y };
    x += w + GAP;
  }
  return out;
}

export default function DevicePanel({ devices, io, onChange, monitor, running, setInput, resetKey }: Props) {
  const [op, setOp] = useState<Record<string, boolean>>({});   // 조작 상태 (눌림/켜짐)
  const [pos, setPos] = useState<Record<string, number>>({});  // 실린더 위치 0~1
  const [edit, setEdit] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null);
  const [width, setWidth] = useState(800);
  const [canvasH, setCanvasH] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const sent = useRef<Record<string, boolean>>({});
  const live = useRef({ devices, monitor, running, op, pos, setInput });
  live.current = { devices, monitor, running, op, pos, setInput };

  const bit = (a: string) => !!(a && live.current.monitor && live.current.monitor[a]);

  /** 기구 상태 → 입력 X 값 계산 후 바뀐 것만 전송 */
  const sync = () => {
    const { devices: ds, op: o, pos: p, setInput: si } = live.current;
    const want: Record<string, boolean> = {};
    for (const d of ds) {
      if (OPERATORS.includes(d.type) && d.x) want[d.x] = !!o[d.id] !== d.nc;
      if (d.type.startsWith('cylinder')) {
        const v = p[d.id] ?? 0;
        if (d.x_fwd) want[d.x_fwd] = v >= 0.98;
        if (d.x_back) want[d.x_back] = v <= 0.02;
      }
    }
    for (const [a, v] of Object.entries(want)) if (sent.current[a] !== v) { sent.current[a] = v; si(a, v); }
  };

  // 실린더 물리 (40ms)
  useEffect(() => {
    let last = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now(); const dt = (now - last) / 1000; last = now;
      const { devices: ds, running: run, pos: p } = live.current;
      let changed = false; const next = { ...p };
      for (const d of ds) {
        if (!d.type.startsWith('cylinder')) continue;
        const cur = p[d.id] ?? 0;
        const a = run && bit(d.y), b = run && bit(d.y2);
        const target = d.type === 'cylinder_single' ? (a ? 1 : 0) : a && !b ? 1 : b && !a ? 0 : cur; // 복동: 양쪽 OFF 면 위치 유지
        if (target !== cur) {
          const step = dt / Math.max(0.1, d.stroke || 1);
          next[d.id] = target > cur ? Math.min(1, cur + step) : Math.max(0, cur - step);
          changed = true;
        }
      }
      if (changed) { live.current.pos = next; setPos(next); }
      sync();
    }, 40);
    return () => window.clearInterval(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // RESET / 기구 변경 시 초기 상태 반영 (b접점 입력, 후진끝 센서 등)
  useEffect(() => { setOp({}); setPos({}); live.current.op = {}; live.current.pos = {}; sent.current = {}; sync(); }, [resetKey]); // eslint-disable-line
  useEffect(() => { sent.current = {}; sync(); }, [devices]); // eslint-disable-line

  const press = (d: Device, v: boolean) => { const o = { ...live.current.op, [d.id]: v }; live.current.op = o; setOp(o); sync(); };
  const upd = (id: string, patch: Partial<Device>) => onChange(devices.map((d) => (d.id === id ? { ...d, ...patch } : d)), '기구 편집');
  const addrList = (t: 'IN' | 'OUT' | 'D') => io.filter((e) => (t === 'D' ? e.type === 'D' || e.type === 'C' : e.type === t));

  const nameOf = (a: string) => io.find((e) => e.addr === a)?.name || '';
  const addrTag = (a: string, on: boolean) => a ? <span className={'dtag' + (on ? ' on' : '')} title={nameOf(a)}>{a}</span> : null;

  // 패널 폭 추적 (자동 배치 줄바꿈)
  useEffect(() => {
    const el = bodyRef.current; if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    const onWin = () => setWidth(el.clientWidth);
    ro.observe(el); onWin(); window.addEventListener('resize', onWin);
    return () => { ro.disconnect(); window.removeEventListener('resize', onWin); };
  }, [collapsed]);

  const place = layoutDevices(devices, width);
  const at = (d: Device) => (drag && drag.id === d.id ? drag : place[d.id]);

  // 캔버스 높이 = 가장 아래 기구의 바닥
  useLayoutEffect(() => {
    let h = 0;
    for (const d of devices) { const el = cardRefs.current[d.id]; const p = at(d); if (el && p) h = Math.max(h, p.y + el.offsetHeight); }
    if (h + GAP !== canvasH) setCanvasH(h + GAP);
    const w = bodyRef.current?.clientWidth; // ResizeObserver 가 늦게 오는 경우 대비
    if (w && w !== width) setWidth(w);
  });

  /** 기구 드래그: 조작부(버튼·스위치)와 편집 입력칸은 제외, 4px 이상 움직여야 이동으로 본다 */
  const startDrag = (e: React.PointerEvent, d: Device) => {
    if (e.button !== 0) return;
    const t = e.target as Element;
    if (t.closest('select,input,button,label,textarea') || (!edit && t.closest('.dsvg.op'))) return;
    const p0 = place[d.id]; const sx = e.clientX, sy = e.clientY;
    let moved = false, cur = p0;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      cur = { x: Math.max(0, Math.round((p0.x + dx) / SNAP) * SNAP), y: Math.max(0, Math.round((p0.y + dy) / SNAP) * SNAP) };
      setDrag({ id: d.id, ...cur });
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
      setDrag(null);
      if (!moved) return;
      // 처음 옮길 때 나머지 기구도 현재 자리에 고정
      onChange(devices.map((x) => (x.id === d.id ? { ...x, px: cur.x, py: cur.y } : hasPos(x) ? x : { ...x, px: place[x.id].x, py: place[x.id].y })), '기구 위치 이동');
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    e.preventDefault();
  };

  const render = (d: Device) => {
    const o = !!op[d.id];
    switch (d.type) {
      case 'pushbutton': return (
        <svg viewBox="0 0 80 70" className="dsvg op"
          onPointerDown={(e) => { if (edit) return; try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* 캡처 불가 */ } press(d, true); }}
          onPointerUp={() => press(d, false)} onPointerCancel={() => press(d, false)}>
          <rect x="18" y="12" width="44" height="44" rx="8" className="bezel" />
          <circle cx="40" cy="34" r={o ? 15 : 17} fill={LAMP[d.color]} stroke="#0003" strokeWidth="2" style={{ filter: o ? 'brightness(0.8)' : undefined }} />
          <text x="40" y="66" className="dsmall">{d.nc ? 'NC' : 'NO'}</text>
        </svg>);
      case 'selector': return (
        <svg viewBox="0 0 80 70" className="dsvg op" onClick={() => { if (!edit) press(d, !o); }}>
          <circle cx="40" cy="34" r="22" className="bezel" />
          <g transform={`rotate(${o ? 45 : -45} 40 34)`}><rect x="36" y="14" width="8" height="40" rx="3" fill="#334155" /><rect x="38" y="15" width="4" height="10" fill="#fff" /></g>
          <text x="14" y="12" className="dsmall">OFF</text><text x="66" y="12" className="dsmall">ON</text>
        </svg>);
      case 'estop': return (
        <svg viewBox="0 0 80 70" className="dsvg op" onClick={() => { if (!edit) press(d, !o); }}>
          <circle cx="40" cy="36" r="26" fill="#facc15" />
          <circle cx="40" cy="36" r={o ? 15 : 18} fill="#dc2626" stroke="#7f1d1d" strokeWidth="2" />
          <text x="40" y="68" className="dsmall">{o ? '눌림(래치)' : '해제'}</text>
        </svg>);
      case 'sensor': return (
        <svg viewBox="0 0 80 70" className="dsvg op" onClick={() => { if (!edit) press(d, !o); }}>
          <rect x="14" y="20" width="30" height="26" rx="4" fill="#475569" />
          <circle cx="44" cy="33" r="5" fill={o ? '#22c55e' : '#94a3b8'} />
          {o && <><rect x="52" y="22" width="16" height="22" fill="#a16207" rx="2" /><path d="M48 33 L52 33" stroke="#22c55e" strokeWidth="2" /></>}
          <text x="40" y="64" className="dsmall">{o ? '감지' : '미감지'}</text>
        </svg>);
      case 'lamp': { const on = bit(d.y); return (
        <svg viewBox="0 0 80 70" className="dsvg">
          {on && <circle cx="40" cy="32" r="27" fill={LAMP[d.color]} opacity="0.3" />}
          <circle cx="40" cy="32" r="19" fill={on ? LAMP[d.color] : '#64748b'} stroke="#0004" strokeWidth="2" style={{ filter: on ? `drop-shadow(0 0 8px ${LAMP[d.color]})` : undefined }} />
          <rect x="30" y="52" width="20" height="8" rx="2" fill="#334155" />
        </svg>); }
      case 'buzzer': { const on = bit(d.y); return (
        <svg viewBox="0 0 80 70" className="dsvg">
          <circle cx="34" cy="34" r="18" fill="#1f2937" /><circle cx="34" cy="34" r="6" fill="#4b5563" />
          {on && <g className="blinkfast" stroke="#f59e0b" strokeWidth="3" fill="none"><path d="M56 22 Q64 34 56 46" /><path d="M62 16 Q74 34 62 52" /></g>}
        </svg>); }
      case 'motor': { const f = bit(d.y), r = bit(d.y2); return (
        <svg viewBox="0 0 80 70" className="dsvg">
          <rect x="10" y="18" width="44" height="34" rx="6" fill="#2563eb" opacity="0.85" />
          <g className={f && !r ? 'spin' : r && !f ? 'spin rev' : ''} style={{ transformOrigin: '62px 35px' }}>
            <circle cx="62" cy="35" r="12" fill="#cbd5e1" stroke="#475569" />
            <path d="M62 23 L62 47 M50 35 L74 35" stroke="#475569" strokeWidth="3" />
          </g>
          <text x="32" y="40" className="dsmall light">{f && r ? '충돌!' : f ? '정회전' : r ? '역회전' : '정지'}</text>
        </svg>); }
      case 'display': { const v = live.current.monitor ? live.current.monitor['#' + d.d] : undefined; return (
        <svg viewBox="0 0 80 70" className="dsvg">
          <rect x="6" y="16" width="68" height="36" rx="4" fill="#111827" />
          <text x="70" y="42" className="seg">{v === undefined ? '----' : String(v)}</text>
        </svg>); }
      case 'cylinder_single': case 'cylinder_double': {
        const p = pos[d.id] ?? 0; const a = bit(d.y), b = bit(d.y2);
        const piston = 10 + p * 58;           // 피스톤 왼쪽 x (실린더 몸통 8~78)
        const rodEnd = 82 + p * 50;           // 로드 끝 x
        const spring = (x1: number, x2: number) => `M${x1} 35 ` + Array.from({ length: 8 }, (_, i) => `L${x1 + ((i + 0.5) * (x2 - x1)) / 8} ${i % 2 ? 28 : 42}`).join(' ') + ` L${x2} 35`;
        return (
          <svg viewBox="0 0 150 70" className="dsvg wide">
            <rect x="8" y="22" width="70" height="26" rx="3" fill="#cbd5e1" stroke="#475569" />
            {d.type === 'cylinder_single' && <path d={spring(piston + 8, 76)} stroke="#334155" strokeWidth="1.2" fill="none" />}
            <rect x={piston} y="23" width="8" height="24" fill="#475569" />
            <rect x={piston + 8} y="31" width={rodEnd - piston - 8} height="8" fill="#e2e8f0" stroke="#64748b" />
            <rect x={rodEnd} y="25" width="8" height="20" rx="2" fill="#64748b" />
            <circle cx="14" cy="15" r="4" fill={d.x_back && p <= 0.02 ? '#22c55e' : '#cbd5e1'} />
            <circle cx="72" cy="15" r="4" fill={d.x_fwd && p >= 0.98 ? '#22c55e' : '#cbd5e1'} />
            <rect x="22" y="54" width="14" height="10" fill={a ? '#f97316' : '#e2e8f0'} stroke="#64748b" />
            <text x="29" y="62" className="dsmall">{d.type === 'cylinder_single' ? 'SOL' : 'A+'}</text>
            {d.type === 'cylinder_double' && <><rect x="50" y="54" width="14" height="10" fill={b ? '#f97316' : '#e2e8f0'} stroke="#64748b" /><text x="57" y="62" className="dsmall">A-</text></>}
          </svg>);
      }
    }
  };

  const addrs = (d: Device) => {
    const m = monitor;
    const xOn = (a: string) => !!(a && sent.current[a]);
    if (OPERATORS.includes(d.type)) return addrTag(d.x, xOn(d.x));
    if (d.type.startsWith('cylinder')) return <>{addrTag(d.y, !!m?.[d.y])}{addrTag(d.y2, !!m?.[d.y2])}{d.x_back && <span className="dtag-sep">후</span>}{addrTag(d.x_back, xOn(d.x_back))}{d.x_fwd && <span className="dtag-sep">전</span>}{addrTag(d.x_fwd, xOn(d.x_fwd))}</>;
    if (d.type === 'display') return addrTag(d.d, false);
    return <>{addrTag(d.y, !!m?.[d.y])}{addrTag(d.y2, !!m?.[d.y2])}</>;
  };

  const sel = (val: string, on: (v: string) => void, t: 'IN' | 'OUT' | 'D', ph: string) => (
    <select value={val} onChange={(e) => on(e.target.value)} title={ph}>
      <option value="">{ph}: 없음</option>
      {addrList(t).map((e) => <option key={e.addr} value={e.addr}>{e.addr} {e.name}</option>)}
      {val && !addrList(t).some((e) => e.addr === val) && <option value={val}>{val}</option>}
    </select>
  );

  return (
    <div className={'device-panel' + (collapsed ? ' collapsed' : '')}>
      <div className="dp-head">
        <button className="icon" onClick={() => setCollapsed(!collapsed)} title="접기/펼치기">{collapsed ? '▸' : '▾'}</button>
        <b>시뮬레이션 패널</b>
        <span className="muted">{running ? '● RUN — 버튼·스위치를 조작하세요' : 'RUN 하면 출력이 기구를 구동합니다'}</span>
        <span className="spacer" />
        {edit && <select value="" onChange={(e) => { if (e.target.value) onChange([...devices, newDevice(e.target.value as DeviceType)], '기구 추가'); }}>
          <option value="">+ 기구 추가</option>{DEVICE_TYPES.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
        </select>}
        {devices.some(hasPos) && <button onClick={() => onChange(devices.map(({ px: _x, py: _y, ...d }) => d), '기구 자동 정렬')} title="드래그로 옮긴 위치를 지우고 차례대로 다시 배치">정렬</button>}
        <button onClick={() => { if (!devices.length || confirm('I/O 할당표로 기구를 다시 구성할까요? (현재 패널 구성은 바뀝니다)')) onChange(autoDevices(io), '기구 자동 구성'); }} title="I/O 이름으로 기구 자동 배치">자동 구성</button>
        <button className={edit ? 'primary' : ''} onClick={() => setEdit(!edit)}>{edit ? '편집 완료' : '편집'}</button>
      </div>
      {!collapsed && (
        <div className="dp-body" ref={bodyRef}>
          {!devices.length && <p className="muted pad">기구가 없습니다. [자동 구성]을 누르면 I/O 할당표의 이름(PB, 램프, 실린더 전진/후진, 센서…)으로 기구를 만듭니다.</p>}
          <div className="dp-canvas" style={{ height: canvasH }}>
          {devices.map((d) => { const p = at(d) || { x: 0, y: 0 }; return (
            <div key={d.id} ref={(el) => { cardRefs.current[d.id] = el; }} className={'dcard t-' + d.type + (drag?.id === d.id ? ' dragging' : '')}
              style={{ left: p.x, top: p.y }} onPointerDown={(e) => startDrag(e, d)}>
              {render(d)}
              <div className="dlabel" title={d.label}>{d.label}</div>
              <div className="daddr">{addrs(d)}</div>
              {edit && (
                <div className="dedit">
                  <select value={d.type} onChange={(e) => upd(d.id, { type: e.target.value as DeviceType })}>{DEVICE_TYPES.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}</select>
                  <input value={d.label} onChange={(e) => upd(d.id, { label: e.target.value })} placeholder="이름" />
                  {OPERATORS.includes(d.type) && <>{sel(d.x, (v) => upd(d.id, { x: v }), 'IN', '입력')}<label className="chk"><input type="checkbox" checked={d.nc} onChange={(e) => upd(d.id, { nc: e.target.checked })} /> b접점(NC)</label></>}
                  {['lamp', 'buzzer'].includes(d.type) && sel(d.y, (v) => upd(d.id, { y: v }), 'OUT', '출력')}
                  {d.type === 'motor' && <>{sel(d.y, (v) => upd(d.id, { y: v }), 'OUT', '정회전')}{sel(d.y2, (v) => upd(d.id, { y2: v }), 'OUT', '역회전')}</>}
                  {d.type.startsWith('cylinder') && <>
                    {sel(d.y, (v) => upd(d.id, { y: v }), 'OUT', '전진 SOL')}
                    {d.type === 'cylinder_double' && sel(d.y2, (v) => upd(d.id, { y2: v }), 'OUT', '후진 SOL')}
                    {sel(d.x_fwd, (v) => upd(d.id, { x_fwd: v }), 'IN', '전진끝')}
                    {sel(d.x_back, (v) => upd(d.id, { x_back: v }), 'IN', '후진끝')}
                    <label className="chk">행정 <input type="number" min="0.1" step="0.1" value={d.stroke ?? 1} onChange={(e) => upd(d.id, { stroke: parseFloat(e.target.value) || 1 })} />초</label>
                  </>}
                  {d.type === 'display' && sel(d.d, (v) => upd(d.id, { d: v }), 'D', '데이터')}
                  {['lamp', 'pushbutton'].includes(d.type) && <select value={d.color} onChange={(e) => upd(d.id, { color: e.target.value as LampColor })}>{(['red', 'green', 'yellow', 'white', 'blue'] as LampColor[]).map((c) => <option key={c} value={c}>{{ red: '적색', green: '녹색', yellow: '황색', white: '백색', blue: '청색' }[c]}</option>)}</select>}
                  <div className="row"><button className="danger" onClick={() => onChange(devices.filter((x) => x.id !== d.id), '기구 삭제')}>삭제</button></div>
                </div>
              )}
            </div>); })}
          </div>
        </div>
      )}
    </div>
  );
}
