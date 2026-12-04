// GX Works2 [새 프로젝트]의 PLC 시리즈 / PLC 타입 목록 (QCPU(Q모드) · LCPU · FXCPU)
export type CpuSeries = 'QCPU' | 'LCPU' | 'FXCPU';

export interface CpuGroup { series: CpuSeries; label: string; types: string[] }

export const CPU_GROUPS: CpuGroup[] = [
  { series: 'QCPU', label: 'QCPU (Q모드) — 베이직', types: ['Q00J', 'Q00', 'Q01'] },
  { series: 'QCPU', label: 'QCPU (Q모드) — 하이퍼포먼스', types: ['Q02(H)', 'Q06H', 'Q12H', 'Q25H'] },
  { series: 'QCPU', label: 'QCPU (Q모드) — 프로세스', types: ['Q02PH', 'Q06PH', 'Q12PH', 'Q25PH'] },
  { series: 'QCPU', label: 'QCPU (Q모드) — 이중화', types: ['Q12PRH', 'Q25PRH'] },
  {
    series: 'QCPU', label: 'QCPU (Q모드) — 유니버설',
    types: [
      'Q00UJ', 'Q00U', 'Q01U', 'Q02U',
      'Q03UD', 'Q04UDH', 'Q06UDH', 'Q10UDH', 'Q13UDH', 'Q20UDH', 'Q26UDH',
      'Q03UDE', 'Q04UDEH', 'Q06UDEH', 'Q10UDEH', 'Q13UDEH', 'Q20UDEH', 'Q26UDEH', 'Q50UDEH', 'Q100UDEH',
      'Q03UDV', 'Q04UDV', 'Q06UDV', 'Q13UDV', 'Q26UDV',
      'Q04UDPV', 'Q06UDPV', 'Q13UDPV', 'Q26UDPV',
    ],
  },
  { series: 'LCPU', label: 'LCPU', types: ['L02S', 'L02S-P', 'L02', 'L02-P', 'L06', 'L06-P', 'L26', 'L26-P', 'L26-BT', 'L26-PBT'] },
  { series: 'FXCPU', label: 'FXCPU', types: ['FX0/FX0S', 'FX0N', 'FX1', 'FX1S', 'FX1N/FX1NC', 'FX2/FX2C', 'FX2N/FX2NC', 'FX3S', 'FX3G/FX3GC', 'FX3U/FX3UC'] },
];

export const ALL_CPUS = CPU_GROUPS.flatMap((g) => g.types);
export const DEFAULT_CPU = 'Q03UDV';

const key = (s: string) => s.toUpperCase().replace(/[\s_]/g, '');

/** "Q03UDVCPU", "FX3U-32M", "fx3uc" 같은 표기를 GX Works2 PLC 타입 이름으로 바꾼다. 모르면 그대로 둔다. */
export function normalizeCpu(raw: string | undefined | null): string {
  const s = key(raw || '');
  if (!s) return DEFAULT_CPU;
  const exact = ALL_CPUS.find((c) => key(c) === s);
  if (exact) return exact;
  const noCpu = s.replace(/CPU(?=$|-)/, '');
  const hit = ALL_CPUS.find((c) => key(c) === noCpu || key(c).split('/').includes(noCpu) || (c === 'Q02(H)' && (noCpu === 'Q02' || noCpu === 'Q02H')));
  if (hit) return hit;
  // FX 형명(FX3U-32MR/ES 등) → 시리즈
  const fx = /^(FX\d[A-Z]*?)(C)?-\d+/.exec(s);
  if (fx) {
    const base = fx[1] + (fx[2] || '');
    const f = ALL_CPUS.find((c) => c.startsWith('FX') && key(c).split('/').some((p) => p === base || p === fx[1]));
    if (f) return f;
  }
  return raw!.trim();
}

export function cpuSeries(cpu: string): CpuSeries | null {
  const c = normalizeCpu(cpu);
  return CPU_GROUPS.find((g) => g.types.includes(c))?.series ?? null;
}

export const isFx = (cpu: string) => cpuSeries(cpu) === 'FXCPU' || /^FX/i.test(cpu);
