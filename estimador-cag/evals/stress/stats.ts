/**
 * Estadística del stress test, sin dependencias: percentiles, intervalos bootstrap con semilla, coeficiente de
 * variación, cuántas repeticiones pedir a partir de un piloto y un ajuste de dos rectas para localizar el codo.
 */

/** Generador pseudoaleatorio con semilla (mulberry32): el mismo seed da la misma secuencia. Valores en [0, 1). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates con semilla: una copia barajada, siempre la misma para el mismo seed. */
export function shuffle<T>(items: readonly T[], seed: number): T[] {
  const random = seededRandom(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** El percentil `p` (0-100) con interpolación lineal entre rangos (el tipo 7 de R, el de numpy por defecto). NaN si no hay datos. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return (sorted[lo] as number) + ((sorted[hi] as number) - (sorted[lo] as number)) * (rank - lo);
}

export const mean = (values: readonly number[]) => (values.length === 0 ? Number.NaN : values.reduce((a, b) => a + b, 0) / values.length);

/** Desviación típica muestral (n - 1). */
export function stdev(values: readonly number[]): number {
  if (values.length < 2) return Number.NaN;
  const m = mean(values);
  return Math.sqrt(values.reduce((total, value) => total + (value - m) ** 2, 0) / (values.length - 1));
}

/** Coeficiente de variación: desviación típica / media. NaN con menos de dos valores o media 0. */
export const coefficientOfVariation = (values: readonly number[]) => stdev(values) / mean(values);

export type Interval = { readonly estimate: number; readonly lo: number; readonly hi: number };

/**
 * IC del 95 % por bootstrap de percentiles: `resamples` remuestreos con reemplazo, el estadístico en cada uno, y
 * los percentiles 2,5 y 97,5 de esa distribución. Con la misma semilla da el mismo intervalo.
 */
export function bootstrapCI(
  values: readonly number[],
  statistic: (sample: readonly number[]) => number,
  { seed, resamples = 2000 }: { seed: number; resamples?: number },
): Interval {
  const estimate = statistic(values);
  if (values.length < 2) return { estimate, lo: estimate, hi: estimate };
  const random = seededRandom(seed);
  const stats = Array.from({ length: resamples }, () => statistic(Array.from(values, () => values[Math.floor(random() * values.length)] as number)));
  return { estimate, lo: percentile(stats, 2.5), hi: percentile(stats, 97.5) };
}

/**
 * La regla de repeticiones: cuántas muestras hacen falta para que la semianchura del IC 95 % de la P50 sea como
 * mucho `targetRelative` (10 % por defecto) de la propia P50. Parte de la semianchura que dio el piloto y asume que
 * encoge con 1/√n: n = ⌈n_piloto · (h_piloto / (objetivo · P50))²⌉, nunca menos que el piloto.
 */
export function repeatsFromPilot(pilot: readonly number[], { seed, targetRelative = 0.1 }: { seed: number; targetRelative?: number }) {
  const ci = bootstrapCI(pilot, (sample) => percentile(sample, 50), { seed });
  const halfWidth = (ci.hi - ci.lo) / 2;
  const target = targetRelative * ci.estimate;
  const needed = target > 0 ? Math.max(pilot.length, Math.ceil(pilot.length * (halfWidth / target) ** 2)) : Number.NaN;
  return { n: needed, pilotN: pilot.length, p50: ci.estimate, halfWidth, relativeHalfWidth: halfWidth / ci.estimate };
}

export type Line = { readonly slope: number; readonly intercept: number; readonly sse: number };

/** Mínimos cuadrados de una recta. Con todas las x iguales, pendiente 0. */
export function linearFit(points: readonly (readonly [number, number])[]): Line {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const mx = mean(xs);
  const my = mean(ys);
  const sxx = xs.reduce((total, x) => total + (x - mx) ** 2, 0);
  const slope = sxx === 0 ? 0 : points.reduce((total, [x, y]) => total + (x - mx) * (y - my), 0) / sxx;
  const intercept = my - slope * mx;
  const sse = points.reduce((total, [x, y]) => total + (y - (intercept + slope * x)) ** 2, 0);
  return { slope, intercept, sse };
}

export type Breakpoint = {
  /** La primera x del segundo tramo. */
  readonly breakpoint: number;
  readonly left: Line;
  readonly right: Line;
  readonly sse: number;
  /** El error de una sola recta: si el de dos apenas mejora, no hay codo. */
  readonly singleSse: number;
};

/**
 * Dos rectas independientes, una a cada lado de un corte, eligiendo el corte (entre x distintas) que minimiza la suma
 * de errores. Cada tramo necesita `minPerSide` valores de x distintos. null si no hay datos para dos tramos.
 */
// ponytail: tramos no continuos y búsqueda exhaustiva O(n²); vale para cientos de puntos. Pasar a una regresión
// segmentada continua si el codo tiene que caer entre dos x medidas.
export function twoSegmentFit(points: readonly (readonly [number, number])[], minPerSide = 2): Breakpoint | null {
  const sorted = [...points].sort(([a], [b]) => a - b);
  const xs = [...new Set(sorted.map(([x]) => x))];
  let best: Breakpoint | null = null;
  for (let k = minPerSide; k <= xs.length - minPerSide; k++) {
    const cut = xs[k] as number;
    const left = linearFit(sorted.filter(([x]) => x < cut));
    const right = linearFit(sorted.filter(([x]) => x >= cut));
    const sse = left.sse + right.sse;
    if (!best || sse < best.sse) best = { breakpoint: cut, left, right, sse, singleSse: 0 };
  }
  return best && { ...best, singleSse: linearFit(sorted).sse };
}
