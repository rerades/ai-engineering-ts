/**
 * Las reglas de negocio de EstimationResult: lo que el modelo no puede romper. Si las rompe, el
 * mensaje de error vuelve al modelo en el siguiente intento, así que tiene que decir qué corregir.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { DetailLevel, EstimationResult, OUT_OF_SCOPE_PREFIX, PHASE_COUNT, SessionEstimationResult } from "../app/schemas.ts";
import { FAKE_RESULT } from "./fake-provider.ts";

const errors = (value: unknown) => {
  const parsed = EstimationResult.safeParse(value);
  return parsed.success ? [] : parsed.error.issues.map(({ message }) => message);
};

test("una estimación cuyas fases suman los totales es válida", () => {
  assert.deepEqual(errors(FAKE_RESULT), []);
});

test("si las horas de las fases no suman total_hours, el error da las dos cifras", () => {
  const messages = errors({ ...FAKE_RESULT, total_hours: 90 });
  assert.equal(messages.length, 1);
  assert.match(messages[0] ?? "", /80.*total_hours.*90/);
});

test("si el coste de las fases no suma total_cost_eur, el error da las dos cifras", () => {
  const messages = errors({ ...FAKE_RESULT, total_cost_eur: 5000 });
  assert.equal(messages.length, 1);
  assert.match(messages[0] ?? "", /4000.*total_cost_eur.*5000/);
});

test(`con confianza < 30 el summary tiene que empezar por "${OUT_OF_SCOPE_PREFIX}"`, () => {
  assert.match(errors({ ...FAKE_RESULT, confidence_pct: 20 })[0] ?? "", /Out of scope:/);
  assert.deepEqual(errors({ ...FAKE_RESULT, confidence_pct: 20, summary: `${OUT_OF_SCOPE_PREFIX} falta saber qué integraciones hay.` }), []);
  assert.deepEqual(errors({ ...FAKE_RESULT, confidence_pct: 30 }), [], "30 ya no es confianza baja");
});

test("los campos y los rangos los comprueba el esquema", () => {
  assert.ok(errors({ ...FAKE_RESULT, phases: [] }).length > 0, "al menos una fase");
  assert.ok(errors({ ...FAKE_RESULT, confidence_pct: 101 }).length > 0);
  const { team: _, ...withoutTeam } = FAKE_RESULT;
  assert.ok(errors(withoutTeam).length > 0);
});

test("en el JSON Schema las fases van antes que los totales: el modelo decide las fases y luego suma", () => {
  const keys = Object.keys((z.toJSONSchema(EstimationResult) as { properties: object }).properties);
  assert.ok(keys.indexOf("phases") < keys.indexOf("total_hours"), keys.join(", "));
  assert.ok(keys.indexOf("phases") < keys.indexOf("total_cost_eur"), keys.join(", "));
});

/** Una estimación válida con n fases de 10 h. */
const withPhases = (n: number) => ({
  ...FAKE_RESULT,
  phases: Array.from({ length: n }, (_, i) => ({ name: `Fase ${i + 1}`, hours: 10, cost_eur: 500, summary: "Lo que incluye la fase." })),
  total_hours: n * 10,
  total_cost_eur: n * 500,
});

test("en un turno de sesión el número de fases tiene que caer en el rango de su nivel de detalle, con los extremos incluidos", () => {
  assert.deepEqual(PHASE_COUNT, { summary: [3, 5], medium: [5, 8], detailed: [8, 15] });
  for (const level of DetailLevel.options) {
    const schema = SessionEstimationResult[level];
    const [min, max]: readonly [number, number] = PHASE_COUNT[level];
    for (const n of [min, max]) assert.ok(schema.safeParse(withPhases(n)).success, `${level} con ${n} fases`);
    for (const n of [min - 1, max + 1]) {
      const parsed = schema.safeParse(withPhases(n));
      assert.ok(!parsed.success, `${level} con ${n} fases`);
      assert.deepEqual(
        parsed.error.issues.map(({ path }) => path),
        [["phases"]],
      );
      // Más de 15 ya lo rechaza el max(15) de EstimationResult, con su propio mensaje.
      if (n <= 15) assert.match(parsed.error.issues[0]!.message, new RegExp(`entre ${min} y ${max} fases y hay ${n}`));
    }
  }
  assert.ok(EstimationResult.safeParse(withPhases(2)).success, "/estimate no fija las fases");
});

test("un fuera de alcance no tiene que cumplir el número de fases: es una sola", () => {
  const outOfScope = { ...withPhases(1), summary: `${OUT_OF_SCOPE_PREFIX} no dice qué hay que construir.` };
  for (const level of DetailLevel.options) {
    assert.ok(SessionEstimationResult[level].safeParse({ ...outOfScope, confidence_pct: 10 }).success, level);
    assert.ok(SessionEstimationResult[level].safeParse({ ...outOfScope, confidence_pct: 40 }).success, `${level}, solo con el prefijo`);
  }
});
