/** La estadística del stress test con entradas de resultado conocido. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { bootstrapCI, coefficientOfVariation, percentile, repeatsFromPilot, shuffle, twoSegmentFit } from "../evals/stress/stats.ts";

const close = (actual: number, expected: number, epsilon = 1e-9) => assert.ok(Math.abs(actual - expected) < epsilon, `${actual} ≈ ${expected}`);

test("percentile interpola entre rangos como numpy (tipo 7)", () => {
  const values = [4, 1, 3, 2];
  close(percentile(values, 0), 1);
  close(percentile(values, 25), 1.75);
  close(percentile(values, 50), 2.5);
  close(percentile(values, 95), 3.85);
  close(percentile(values, 100), 4);
  close(percentile([7], 95), 7);
  assert.ok(Number.isNaN(percentile([], 50)));
});

test("coefficientOfVariation: desviación muestral entre la media", () => {
  close(coefficientOfVariation([2, 4, 4, 4, 5, 5, 7, 9]), Math.sqrt(32 / 7) / 5);
  close(coefficientOfVariation([3, 3, 3]), 0);
});

test("bootstrapCI: misma semilla, mismo intervalo; contiene la estimación; con datos constantes no tiene anchura", () => {
  const values = [120, 135, 150, 160, 180, 210, 250, 400, 140, 155];
  const median = (sample: readonly number[]) => percentile(sample, 50);
  const a = bootstrapCI(values, median, { seed: 7 });
  assert.deepEqual(bootstrapCI(values, median, { seed: 7 }), a);
  assert.notDeepEqual(bootstrapCI(values, median, { seed: 8 }), a);
  assert.ok(a.lo <= a.estimate && a.estimate <= a.hi, JSON.stringify(a));
  assert.deepEqual(bootstrapCI([5, 5, 5, 5], median, { seed: 1 }), { estimate: 5, lo: 5, hi: 5 });
});

test("repeatsFromPilot: un piloto estrecho basta; uno disperso pide más muestras para un IC de ±10 % en la P50", () => {
  const tight = Array.from({ length: 10 }, (_, i) => 1000 + i);
  assert.equal(repeatsFromPilot(tight, { seed: 1 }).n, 10);
  const wide = [400, 900, 1500, 2200, 600, 3000, 1200, 800, 2600, 1800];
  const plan = repeatsFromPilot(wide, { seed: 1 });
  assert.ok(plan.relativeHalfWidth > 0.1);
  assert.ok(plan.n > wide.length);
  assert.equal(plan.n, Math.ceil(wide.length * (plan.relativeHalfWidth / 0.1) ** 2));
});

test("twoSegmentFit encuentra el codo de dos rectas y mejora el error de una sola", () => {
  const points = Array.from({ length: 20 }, (_, x) => [x, x < 10 ? x : 10 + 5 * (x - 10)] as const);
  const fit = twoSegmentFit(points);
  assert.ok(fit);
  assert.equal(fit.breakpoint, 10);
  close(fit.left.slope, 1);
  close(fit.right.slope, 5);
  close(fit.sse, 0);
  assert.ok(fit.singleSse > 100);
  assert.equal(
    twoSegmentFit([
      [1, 1],
      [2, 2],
      [3, 3],
    ]),
    null,
    "con tres x no caben dos tramos de dos",
  );
});

test("shuffle: con la misma semilla, la misma permutación de los mismos elementos", () => {
  const items = Array.from({ length: 30 }, (_, i) => i);
  const a = shuffle(items, 42);
  assert.deepEqual(shuffle(items, 42), a);
  assert.notDeepEqual(a, items);
  assert.deepEqual(
    [...a].sort((x, y) => x - y),
    items,
  );
});
