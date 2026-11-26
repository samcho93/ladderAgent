// 런그 트리 → 그리드 배치 (GX Works 스타일: 왼쪽 모선 → 접점 → 오른쪽 출력열)
import type { Leaf, Node, Rung, Coil } from './model';

export interface PlacedLeaf { x: number; y: number; leaf: Leaf; branchId?: string }
export interface PlacedCoil { x: number; y: number; coil: Coil; branchId: string }
export interface HWire { x1: number; x2: number; y: number }
export interface VWire { x: number; y1: number; y2: number }
export interface RungLayout { w: number; h: number; leaves: PlacedLeaf[]; coils: PlacedCoil[]; h_: HWire[]; v: VWire[]; condW: number }

interface Box { w: number; h: number; leaves: PlacedLeaf[]; h_: HWire[]; v: VWire[] }

function lay(n: Node | null, x: number, y: number, branchId?: string): Box {
  if (!n) return { w: 0, h: 1, leaves: [], h_: [], v: [] };
  if (n.k === 'c') return { w: 1, h: 1, leaves: [{ x, y, leaf: n, branchId }], h_: [], v: [] };
  const res: Box = { w: 0, h: 0, leaves: [], h_: [], v: [] };
  if (n.k === 's') {
    let cx = x;
    for (const it of n.items) {
      const b = lay(it, cx, y, branchId);
      res.leaves.push(...b.leaves); res.h_.push(...b.h_); res.v.push(...b.v);
      cx += b.w; res.h = Math.max(res.h, b.h);
    }
    res.w = cx - x;
    return res;
  }
  // 병렬
  const boxes: Box[] = [];
  let cy = y;
  for (const it of n.items) { const b = lay(it, x, cy, branchId); boxes.push(b); cy += b.h; }
  res.w = Math.max(...boxes.map((b) => b.w));
  res.h = cy - y;
  let rowY = y;
  for (const b of boxes) {
    res.leaves.push(...b.leaves); res.h_.push(...b.h_); res.v.push(...b.v);
    if (b.w < res.w) res.h_.push({ x1: x + b.w, x2: x + res.w, y: rowY });
    rowY += b.h;
  }
  const lastY = y + res.h - boxes[boxes.length - 1].h;
  res.v.push({ x, y1: y, y2: lastY }, { x: x + res.w, y1: y, y2: lastY });
  return res;
}

/** coilCol: 출력 코일이 놓이는 열(전체 프로그램 공통) */
export function layoutRung(r: Rung, coilCol: number): RungLayout {
  const c = lay(r.cond, 0, 0);
  const out: RungLayout = { w: coilCol + 1, h: Math.max(1, c.h), leaves: [...c.leaves], coils: [], h_: [...c.h_], v: [...c.v], condW: c.w };
  let y = 0;
  const branchYs: number[] = [];
  for (const b of r.outs) {
    const bb = lay(b.cond, c.w, y, b.id);
    out.leaves.push(...bb.leaves); out.h_.push(...bb.h_); out.v.push(...bb.v);
    if (c.w + bb.w < coilCol) out.h_.push({ x1: c.w + bb.w, x2: coilCol, y });
    out.coils.push({ x: coilCol, y, coil: b.out, branchId: b.id });
    branchYs.push(y);
    y += Math.max(1, bb.h);
  }
  if (branchYs.length > 1) out.v.push({ x: c.w, y1: 0, y2: branchYs[branchYs.length - 1] });
  out.h = Math.max(out.h, y);
  return out;
}

export function nodeWidth(n: Node | null): number { return lay(n, 0, 0).w; }

export function requiredCoilCol(rungs: Rung[], min = 8): number {
  let w = min;
  for (const r of rungs) {
    const cw = nodeWidth(r.cond);
    for (const b of r.outs) w = Math.max(w, cw + nodeWidth(b.cond) + 1);
    w = Math.max(w, cw + 1);
  }
  return w;
}
