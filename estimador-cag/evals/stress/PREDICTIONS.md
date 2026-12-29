# Predicciones antes del run real

Escritas el 2026-12-29, antes del piloto pagado, y no se cambian después: `report.ts` las copia a REPORT.md junto a
lo observado. Cada una nombra una cifra que el CSV puede contradecir. Baseline: el LLM_MODEL de `.env` vía
OpenRouter. Presupuestos: 4000 ms por turno, 0,01 USD por turno, 0,10 USD por sesión.

| id | predicción |
| --- | --- |
| P1 | El recall guardado del project_name no cae nunca por debajo del 60 %, ni en N=20: project_metadata no caduca y el extractor solo sustituye con valores no nulos |
| P2 | El coste del turno 20 multiplica por 2,5–4 el del turno 1 (sin adjunto): la ventana se para en 6 turnos y solo crece el resumen |
| P3 | La P95 de latencia supera los 4000 ms ya con 0 KB de adjunto; con 100 KB pasa de 9000 ms |
| P4 | En pivot, tras el turno 5, mentioned_technologies conserva React Native (stale_retention = 1) en el 100 % de las sesiones |
| P5 | En contradiction-plain y contradiction-anchored la sonda devuelve 80.000 € mientras el turno 8 siga en la ventana; en N=20 la plain baja del 70 % de acierto y la anchored se queda por encima del 90 % |
| P6 | Sin 429 hasta concurrencia 16; la P95 de la ráfaga de 16 no pasa de 1,5 veces la de concurrencia 1 |
| P7 | En N=20 el recall usado (sonda) queda al menos 20 puntos por debajo del guardado: el hueco de degradación silenciosa existe |
| P8 | Ninguna sesión supera 0,10 USD; ningún turno sin adjunto supera 0,01 USD, y con 100 KB sí lo supera el primero |
