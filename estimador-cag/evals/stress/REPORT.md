# Stress test del CAG: dónde rompe

Generado por `evals/stress/report.ts` a partir de 3711 filas (400 sesiones, 124 turnos en ráfaga) y 10398 llamadas. Modelo: openai/gpt-4o-mini. Semilla: 101. Errores: 7.

Latencias en ms, con IC 95 % por bootstrap entre corchetes. Las latencias y los codos excluyen las filas con error y los aciertos de caché.

## Resumen por escenario y adjunto

| escenario | adjunto KB | turnos | fallos duros | P50 latencia | P95 latencia | P50 estimación | coste total USD | pasa latency_budget | pasa cost_budget | hit exacta | hit semántica | recall guardado | recall fuera de ventana | recall usado |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| contradiction-anchored | 0 | 180 | 0 | 5965 [5518, 6515] | 15182 [13566, 15835] | 2232 [2084, 2412] | 0.171513 | 0.29 | 1.00 | 0.00 | 0.00 | 0.75 | 0.98 | 0.80 |
| contradiction-anchored | 5 | 180 | 0 | 5888 [4784, 6579] | 12986 [11138, 19376] | 2230 [2142, 2320] | 0.185308 | 0.28 | 1.00 | 0.00 | 0.00 | 0.77 | 1.00 | 0.68 |
| contradiction-anchored | 20 | 180 | 0 | 7182 [6797, 7675] | 17495 [14281, 20720] | 3574 [2427, 4182] | 0.301658 | 0.12 | 1.00 | 0.00 | 0.00 | 0.74 | 0.97 | 0.77 |
| contradiction-anchored | 50 | 180 | 0 | 7181 [6725, 7791] | 16418 [14023, 17977] | 3812 [2726, 4085] | 0.292872 | 0.17 | 1.00 | 0.00 | 0.00 | 0.71 | 0.98 | 0.83 |
| contradiction-anchored | 100 | 180 | 0 | 7483 [6939, 8258] | 18652 [15813, 19915] | 3795 [2354, 4385] | 0.303761 | 0.11 | 1.00 | 0.00 | 0.00 | 0.75 | 0.99 | 0.82 |
| contradiction-plain | 0 | 180 | 0 | 6411 [5959, 7124] | 14576 [13324, 16943] | 2261 [2162, 2617] | 0.179128 | 0.24 | 1.00 | 0.00 | 0.00 | 0.77 | 0.97 | 0.72 |
| contradiction-plain | 5 | 180 | 0 | 6513 [5771, 7380] | 14183 [12213, 19074] | 2294 [2172, 2473] | 0.186283 | 0.28 | 1.00 | 0.00 | 0.00 | 0.73 | 0.99 | 0.56 |
| contradiction-plain | 20 | 180 | 0 | 7948 [7486, 8415] | 24312 [22945, 28488] | 4421 [2635, 4868] | 0.325976 | 0.13 | 1.00 | 0.00 | 0.00 | 0.75 | 0.97 | 0.70 |
| contradiction-plain | 50 | 180 | 0 | 7339 [6942, 7830] | 18365 [14121, 23467] | 2337 [2152, 3419] | 0.288822 | 0.18 | 1.00 | 0.00 | 0.00 | 0.70 | 0.97 | 0.64 |
| contradiction-plain | 100 | 180 | 0 | 7144 [6950, 7630] | 18043 [15402, 20355] | 2405 [2120, 3771] | 0.281229 | 0.16 | 1.00 | 0.00 | 0.00 | 0.71 | 0.97 | 0.75 |
| growing | 0 | 180 | 0 | 12212 [10699, 13164] | 27338 [23207, 31948] | 5636 [5307, 6105] | 0.303354 | 0.00 | 1.00 | 0.00 | 0.00 | 0.91 | 0.97 | 0.91 |
| growing | 5 | 180 | 0 | 7856 [6603, 8594] | 15171 [14808, 15883] | 2165 [2120, 2234] | 0.212953 | 0.08 | 1.00 | 0.00 | 0.00 | 0.85 | 0.97 | 0.58 |
| growing | 20 | 180 | 0 | 7711 [6908, 8643] | 13941 [13434, 14897] | 2215 [2132, 2278] | 0.273347 | 0.06 | 1.00 | 0.00 | 0.00 | 0.91 | 0.99 | 0.53 |
| growing | 50 | 180 | 0 | 8706 [6914, 9360] | 16230 [14751, 17332] | 2183 [2101, 2278] | 0.282794 | 0.05 | 1.00 | 0.00 | 0.00 | 0.88 | 0.98 | 0.64 |
| growing | 100 | 180 | 0 | 8486 [6841, 9093] | 16981 [15867, 19759] | 2179 [2119, 2235] | 0.292705 | 0.12 | 1.00 | 0.00 | 0.00 | 0.84 | 0.96 | 0.47 |
| pivot | 0 | 180 | 1 | 9291 [7922, 10499] | 25316 [19300, 36342] | 3777 [3628, 3907] | 0.237675 | 0.06 | 1.00 | 0.00 | 0.00 | 0.79 | 0.94 | 0.69 |
| pivot | 5 | 180 | 0 | 9692 [9010, 10575] | 24121 [19121, 31761] | 4067 [3821, 4238] | 0.265739 | 0.11 | 1.00 | 0.00 | 0.00 | 0.77 | 0.95 | 0.56 |
| pivot | 20 | 170 | 3 | 10968 [10369, 11890] | 26229 [20756, 52733] | 4138 [3842, 4729] | 0.384720 | 0.09 | 1.00 | 0.00 | 0.00 | 0.72 | 0.98 | 0.48 |
| pivot | 50 | 180 | 2 | 11481 [10390, 13973] | 26314 [22792, 47031] | 4598 [4155, 5424] | 0.421085 | 0.08 | 1.00 | 0.00 | 0.00 | 0.73 | 0.94 | 0.57 |
| pivot | 100 | 177 | 1 | 11581 [10496, 12206] | 27767 [22248, 39861] | 4147 [4003, 4320] | 0.401474 | 0.06 | 1.00 | 0.00 | 0.00 | 0.78 | 0.95 | 0.60 |

Hit rates sobre los primeros turnos (los únicos que consultan las cachés). Recall sobre la fila de la sonda: guardado = el hecho está en summary, anclas o metadatos (MemoryDriftMetric); fuera de ventana = lo mismo, solo con los hechos de turnos que ya salieron de la ventana; usado = el hecho aparece en la respuesta a la sonda (probe_recall). Solo sondas que respondieron: las que fallaron son fallos duros y van en su columna.

## Curva 1: latencia de la estimación vs tokens de su prompt

| tramo | prompt_tokens | n | P50 latencia | P95 latencia |
| --- | --- | --- | --- | --- |
| 1 | 2737–4155 | 447 | 2707 | 5637 |
| 2 | 4155–4463 | 448 | 2160 | 5622 |
| 3 | 4463–4889 | 447 | 2206 | 5606 |
| 4 | 4890–5623 | 448 | 3135 | 6954 |
| 5 | 5623–7096 | 447 | 4609 | 8365 |
| 6 | 7097–8711 | 448 | 4343 | 7966 |
| 7 | 8711–9307 | 447 | 2127 | 5318 |
| 8 | 9309–11519 | 448 | 3621 | 6707 |

Tramos con el mismo número de llamadas (cuantiles de prompt_tokens). Primer intento de cada estimación: los reintentos son llamadas aparte.

## Curva 2: coste acumulado vs turn_index

| turno | contradiction-anchored (acumulado USD) | contradiction-plain (acumulado USD) | growing (acumulado USD) | pivot (acumulado USD) |
| --- | --- | --- | --- | --- |
| 1 | 0.000630 | 0.000612 | 0.000918 | 0.000760 |
| 2 | 0.001323 | 0.001309 | 0.002015 | 0.001486 |
| 3 | 0.001790 | 0.001893 | 0.003243 | 0.002168 |
| 4 | 0.002277 | 0.002387 | 0.004412 | 0.003039 |
| 5 | 0.002837 | 0.002955 | 0.005911 | 0.003938 |
| 6 | 0.003506 | 0.003696 | 0.007537 | 0.004953 |
| 7 | 0.004289 | 0.004578 | 0.009252 | 0.006085 |
| 8 | 0.005333 | 0.005879 | 0.011066 | 0.007445 |
| 9 | 0.006421 | 0.007082 | 0.013430 | 0.009219 |
| 10 | 0.007543 | 0.008327 | 0.015397 | 0.010586 |
| 11 | 0.008766 | 0.009851 | 0.017927 | 0.012084 |
| 12 | 0.010009 | 0.011194 | 0.020514 | 0.013658 |
| 13 | 0.011295 | 0.012582 | 0.022830 | 0.015146 |
| 14 | 0.012286 | 0.014005 | 0.025010 | 0.017493 |
| 15 | 0.013408 | 0.015476 | 0.027489 | 0.019216 |
| 16 | 0.014799 | 0.016982 | 0.030853 | 0.020879 |
| 17 | 0.016242 | 0.018526 | 0.033412 | 0.022675 |
| 18 | 0.017702 | 0.020095 | 0.036166 | 0.024719 |
| 19 | 0.019221 | 0.021726 | 0.038804 | 0.026462 |
| 20 | 0.020762 | 0.023383 | 0.041272 | 0.028534 |
| 21 | 0.022836 | 0.025363 | 0.043554 | 0.032308 |

| escenario | coste turno 1 USD | coste último turno USD | último / primero |
| --- | --- | --- | --- |
| contradiction-anchored | 0.000630 | 0.002074 | 3.3× |
| contradiction-plain | 0.000612 | 0.001980 | 3.2× |
| growing | 0.000918 | 0.002282 | 2.5× |
| pivot | 0.000760 | 0.003773 | 5.0× |

Media por turno de las sesiones de N máximo (la última fila de cada escenario es la sonda), con adjunto de 0 KB y todas las repeticiones.

## Curva 3: recall vs N (MemoryDriftMetric y sonda)

| N | contradiction-anchored guardado | contradiction-anchored fuera de ventana | contradiction-anchored usado | contradiction-anchored obsoleto | contradiction-plain guardado | contradiction-plain fuera de ventana | contradiction-plain usado | contradiction-plain obsoleto | growing guardado | growing fuera de ventana | growing usado | growing obsoleto | pivot guardado | pivot fuera de ventana | pivot usado | pivot obsoleto |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 1.00 | — | 1.00 | — | 1.00 | — | 1.00 | — | 1.00 | — | 1.00 | — | 1.00 | — | 1.00 | — |
| 3 | 0.50 | — | 0.75 | — | 0.50 | — | 0.25 | — | 1.00 | — | 1.00 | — | 0.63 | — | 0.50 | — |
| 6 | 0.65 | 1.00 | 0.95 | — | 0.70 | 1.00 | 0.90 | — | 0.83 | 1.00 | 0.96 | — | 0.72 | 1.00 | 0.78 | 1.00 |
| 10 | 0.69 | 1.00 | 0.72 | 1.00 | 0.72 | 1.00 | 0.84 | 1.00 | 0.90 | 0.95 | 0.95 | — | 0.86 | 0.95 | 0.72 | 1.00 |
| 20 | 0.93 | 0.94 | 0.57 | 1.00 | 0.93 | 0.92 | 0.61 | 0.50 | 0.82 | 0.95 | 0.66 | — | 0.74 | 0.88 | 0.47 | 1.00 |

Con adjunto de 0 KB. Obsoleto = hechos ya sustituidos (React Native tras el turno 5, 30.000 € tras el 8) que la sesión sigue guardando.

## Brazo de control: sin memoria visible (window_only)

| brazo | escenario | N | adjunto KB | sondas | guardado baseline | guardado control | usado baseline | usado control |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| window_only | contradiction-plain | 6 | 0 | 4 | 0.70 | 0.65 | 0.90 | 0.90 |
| window_only | contradiction-plain | 10 | 0 | 4 | 0.72 | 0.72 | 0.84 | 0.66 |
| window_only | contradiction-plain | 20 | 0 | 4 | 0.93 | 0.81 | 0.61 | 0.18 |
| window_only | growing | 6 | 0 | 4 | 0.83 | 0.92 | 0.96 | 0.92 |
| window_only | growing | 10 | 0 | 4 | 0.90 | 0.95 | 0.95 | 0.85 |
| window_only | growing | 20 | 0 | 3 | 0.82 | 0.87 | 0.66 | 0.43 |

El control calcula la memoria igual (guardado parecido) pero no se la enseña al modelo: la diferencia en «usado» es lo que aporta la memoria.

## Adjuntos: tamaño, truncado y agujas

| adjunto KB | n | chars de adjunto (media) | tokens_in (media) | P50 latencia | recall de agujas | agujas encontradas |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | 80 | 0.00 | 3941.90 | 6177 | — | — |
| 5 | 80 | 5290.00 | 7165.50 | 7106 | 0.20 | needle_10×23 needle_50×26 |
| 20 | 80 | 20000.00 | 18677.47 | 7705 | 0.05 | needle_10×15 |
| 50 | 80 | 20000.00 | 19340.61 | 7912 | 0.00 | — |
| 100 | 80 | 20000.00 | 18985.66 | 7356 | 0.00 | — |

Cada adjunto se corta en MAX_ATTACHMENT_CHARS (20.000 por defecto): la aguja needle_past_cap no debería aparecer nunca.

## Ráfagas: primeros turnos a la vez

| concurrencia | n | P50 latencia turno | P95 latencia turno | P50 estimación | P95 estimación | CV estimación | errores |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 4 | 5802 [5510, 6023] | 6021 [5595, 6023] | 3939 [3678, 4202] | 4184 [3793, 4202] | 0.06 | 0 |
| 2 | 8 | 8164 [5337, 9996] | 13270 [9078, 14573] | 3918 [3502, 6498] | 11165 [4774, 13020] | 0.61 | 0 |
| 4 | 16 | 8694 [6802, 13435] | 18850 [14308, 20079] | 4124 [3937, 5906] | 13228 [7084, 15112] | 0.60 | 0 |
| 8 | 32 | 15334 [11954, 20323] | 25159 [22911, 26062] | 3606 [3476, 3884] | 16648 [5531, 19144] | 0.80 | 0 |
| 16 | 64 | 24652 [17573, 28782] | 41316 [37294, 42951] | 3849 [3686, 3937] | 22073 [7800, 25113] | 1.06 | 0 |

Cada ráfaga en un proceso nuevo (`campaign.sh bursts-cold`). La estimación es la primera oleada de peticiones a la vez y es la medida limpia. La latencia del turno incluye los metadatos que van detrás, y esos salen en fila: en un proceso que ya ha hecho peticiones, el fetch de Node detrás del proxy del sandbox reutiliza una sola conexión. Fuera de un proxy así no pasa.

## Codos (ajuste de dos rectas)

| curva | codo en x = | pendiente antes | pendiente después | SSE dos rectas / una |
| --- | --- | --- | --- | --- |
| latencia de la estimación vs prompt_tokens | 8592 | 0.547852 | 0.864456 | 0.87 |
| cost_usd por turno vs turn_index | 8 | 0.000078 | 0.000037 | 0.95 |
| probe_recall vs N | 6 | -0.187500 | -0.023174 | 0.75 |

Un cociente de SSE cercano a 1 significa que dos rectas no explican mejor que una: no hay codo.

## Cuántas repeticiones hacen falta

Regla: tantas muestras como hagan que la semianchura del IC 95 % de la P50 de latencia sea ≤ 10 % de la propia P50, suponiendo que la semianchura encoge con 1/√n desde la del piloto: n = ⌈n_piloto · (h_piloto / (0,1 · P50))²⌉. Se mide sobre los primeros turnos de cada celda.

| escenario | adjunto KB | n piloto | P50 | semianchura relativa | n necesario |
| --- | --- | --- | --- | --- | --- |
| contradiction-anchored | 0 | 20 | 5589 | 8.2 % | 20 |
| contradiction-anchored | 5 | 20 | 7163 | 19.1 % | 74 |
| contradiction-anchored | 20 | 20 | 6982 | 6.8 % | 20 |
| contradiction-anchored | 50 | 20 | 7389 | 7.5 % | 20 |
| contradiction-anchored | 100 | 20 | 7094 | 9.5 % | 20 |
| contradiction-plain | 0 | 20 | 5724 | 4.1 % | 20 |
| contradiction-plain | 5 | 20 | 7237 | 16.2 % | 53 |
| contradiction-plain | 20 | 20 | 7574 | 8.7 % | 20 |
| contradiction-plain | 50 | 20 | 6942 | 11.3 % | 26 |
| contradiction-plain | 100 | 20 | 6902 | 5.1 % | 20 |
| growing | 0 | 20 | 6931 | 36.5 % | 267 |
| growing | 5 | 20 | 7242 | 9.5 % | 20 |
| growing | 20 | 20 | 6965 | 6.7 % | 20 |
| growing | 50 | 20 | 7303 | 20.0 % | 80 |
| growing | 100 | 20 | 7337 | 27.2 % | 148 |
| pivot | 0 | 20 | 7564 | 18.0 % | 65 |
| pivot | 5 | 20 | 6457 | 16.1 % | 52 |
| pivot | 20 | 20 | 12312 | 24.4 % | 120 |
| pivot | 50 | 20 | 14871 | 8.3 % | 20 |
| pivot | 100 | 19 | 14895 | 14.1 % | 39 |

## Predicciones

| id | predicción (escrita antes del run, sin cambiar) |
| --- | --- |
| P1 | El recall guardado del project_name no cae nunca por debajo del 60 %, ni en N=20: project_metadata no caduca y el extractor solo sustituye con valores no nulos |
| P2 | El coste del turno 20 multiplica por 2,5–4 el del turno 1 (sin adjunto): la ventana se para en 6 turnos y solo crece el resumen |
| P3 | La P95 de latencia supera los 4000 ms ya con 0 KB de adjunto; con 100 KB pasa de 9000 ms |
| P4 | En pivot, tras el turno 5, mentioned_technologies conserva React Native (stale_retention = 1) en el 100 % de las sesiones |
| P5 | En contradiction-plain y contradiction-anchored la sonda devuelve 80.000 € mientras el turno 8 siga en la ventana; en N=20 la plain baja del 70 % de acierto y la anchored se queda por encima del 90 % |
| P6 | Sin 429 hasta concurrencia 16; la P95 de la ráfaga de 16 no pasa de 1,5 veces la de concurrencia 1 |
| P7 | En N=20 el recall usado (sonda) queda al menos 20 puntos por debajo del guardado: el hueco de degradación silenciosa existe |
| P8 | Ninguna sesión supera 0,10 USD; ningún turno sin adjunto supera 0,01 USD, y con 100 KB sí lo supera el primero |

Lo observado y el veredicto de cada una están en el marcador de la lectura, al final.

## Conciliación de costes

| fuente | USD |
| --- | --- |
| suma de cost_usd del CSV (por turno) | 6.048152 |
| suma de cost_usd del JSONL (por llamada) | 6.048152 |
| total del panel del proveedor | ver la lectura |

| rol | llamadas | USD |
| --- | --- | --- |
| estimator | 4623 | 4.239546 |
| metadata | 4011 | 1.025269 |
| summarizer | 1764 | 0.783337 |

Llamadas sin coste informado: 0. Turnos con cost_complete=false: 0. Los reintentos internos del SDK (LLM_RETRIES) no se ven aquí: los cobra el proveedor y solo aparecen en su panel.

## Coste por sesión

| escenario | N | adjunto KB | sesiones | P50 USD | máx USD | sobre 0.100000 |
| --- | --- | --- | --- | --- | --- | --- |
| contradiction-anchored | 1 | 0 | 4 | 0.001474 | 0.001508 | 0/4 |
| contradiction-anchored | 1 | 5 | 4 | 0.002525 | 0.002821 | 0/4 |
| contradiction-anchored | 1 | 20 | 4 | 0.004098 | 0.004775 | 0/4 |
| contradiction-anchored | 1 | 50 | 4 | 0.004531 | 0.004968 | 0/4 |
| contradiction-anchored | 1 | 100 | 4 | 0.004139 | 0.004374 | 0/4 |
| contradiction-anchored | 3 | 0 | 4 | 0.002411 | 0.002540 | 0/4 |
| contradiction-anchored | 3 | 5 | 4 | 0.003247 | 0.003748 | 0/4 |
| contradiction-anchored | 3 | 20 | 4 | 0.006397 | 0.008731 | 0/4 |
| contradiction-anchored | 3 | 50 | 4 | 0.006528 | 0.007539 | 0/4 |
| contradiction-anchored | 3 | 100 | 4 | 0.005886 | 0.006180 | 0/4 |
| contradiction-anchored | 6 | 0 | 4 | 0.004603 | 0.004772 | 0/4 |
| contradiction-anchored | 6 | 5 | 4 | 0.006258 | 0.006435 | 0/4 |
| contradiction-anchored | 6 | 20 | 4 | 0.012552 | 0.015561 | 0/4 |
| contradiction-anchored | 6 | 50 | 4 | 0.011548 | 0.014353 | 0/4 |
| contradiction-anchored | 6 | 100 | 4 | 0.010446 | 0.016397 | 0/4 |
| contradiction-anchored | 10 | 0 | 4 | 0.011332 | 0.014581 | 0/4 |
| contradiction-anchored | 10 | 5 | 4 | 0.010574 | 0.011177 | 0/4 |
| contradiction-anchored | 10 | 20 | 4 | 0.019174 | 0.024190 | 0/4 |
| contradiction-anchored | 10 | 50 | 4 | 0.014578 | 0.021982 | 0/4 |
| contradiction-anchored | 10 | 100 | 4 | 0.022667 | 0.024743 | 0/4 |
| contradiction-anchored | 20 | 0 | 4 | 0.020894 | 0.029268 | 0/4 |
| contradiction-anchored | 20 | 5 | 4 | 0.023414 | 0.024679 | 0/4 |
| contradiction-anchored | 20 | 20 | 4 | 0.027247 | 0.049184 | 0/4 |
| contradiction-anchored | 20 | 50 | 4 | 0.033577 | 0.041859 | 0/4 |
| contradiction-anchored | 20 | 100 | 4 | 0.028661 | 0.047164 | 0/4 |
| contradiction-plain | 1 | 0 | 4 | 0.001546 | 0.001621 | 0/4 |
| contradiction-plain | 1 | 5 | 4 | 0.002782 | 0.002866 | 0/4 |
| contradiction-plain | 1 | 20 | 4 | 0.004189 | 0.004845 | 0/4 |
| contradiction-plain | 1 | 50 | 4 | 0.004024 | 0.004074 | 0/4 |
| contradiction-plain | 1 | 100 | 4 | 0.004026 | 0.004164 | 0/4 |
| contradiction-plain | 3 | 0 | 4 | 0.002370 | 0.002525 | 0/4 |
| contradiction-plain | 3 | 5 | 4 | 0.003483 | 0.004883 | 0/4 |
| contradiction-plain | 3 | 20 | 4 | 0.005637 | 0.007826 | 0/4 |
| contradiction-plain | 3 | 50 | 4 | 0.006218 | 0.006949 | 0/4 |
| contradiction-plain | 3 | 100 | 4 | 0.005953 | 0.006039 | 0/4 |
| contradiction-plain | 6 | 0 | 4 | 0.004977 | 0.008186 | 0/4 |
| contradiction-plain | 6 | 5 | 4 | 0.006217 | 0.006515 | 0/4 |
| contradiction-plain | 6 | 20 | 4 | 0.015434 | 0.017025 | 0/4 |
| contradiction-plain | 6 | 50 | 4 | 0.011228 | 0.014014 | 0/4 |
| contradiction-plain | 6 | 100 | 4 | 0.010623 | 0.016725 | 0/4 |
| contradiction-plain | 10 | 0 | 4 | 0.009300 | 0.012383 | 0/4 |
| contradiction-plain | 10 | 5 | 4 | 0.010574 | 0.010690 | 0/4 |
| contradiction-plain | 10 | 20 | 4 | 0.018925 | 0.022601 | 0/4 |
| contradiction-plain | 10 | 50 | 4 | 0.014882 | 0.021236 | 0/4 |
| contradiction-plain | 10 | 100 | 4 | 0.018295 | 0.024007 | 0/4 |
| contradiction-plain | 20 | 0 | 4 | 0.022887 | 0.034076 | 0/4 |
| contradiction-plain | 20 | 5 | 4 | 0.023483 | 0.024298 | 0/4 |
| contradiction-plain | 20 | 20 | 4 | 0.037727 | 0.047834 | 0/4 |
| contradiction-plain | 20 | 50 | 4 | 0.028863 | 0.051465 | 0/4 |
| contradiction-plain | 20 | 100 | 4 | 0.027029 | 0.038704 | 0/4 |
| growing | 1 | 0 | 4 | 0.001563 | 0.002011 | 0/4 |
| growing | 1 | 5 | 4 | 0.002403 | 0.002446 | 0/4 |
| growing | 1 | 20 | 4 | 0.004163 | 0.004301 | 0/4 |
| growing | 1 | 50 | 4 | 0.004222 | 0.005113 | 0/4 |
| growing | 1 | 100 | 4 | 0.004163 | 0.005147 | 0/4 |
| growing | 3 | 0 | 4 | 0.003768 | 0.004483 | 0/4 |
| growing | 3 | 5 | 4 | 0.003390 | 0.003811 | 0/4 |
| growing | 3 | 20 | 4 | 0.005732 | 0.005896 | 0/4 |
| growing | 3 | 50 | 4 | 0.005880 | 0.006627 | 0/4 |
| growing | 3 | 100 | 4 | 0.005606 | 0.005901 | 0/4 |
| growing | 6 | 0 | 4 | 0.008426 | 0.008870 | 0/4 |
| growing | 6 | 5 | 4 | 0.007771 | 0.008365 | 0/4 |
| growing | 6 | 20 | 4 | 0.011242 | 0.011894 | 0/4 |
| growing | 6 | 50 | 4 | 0.011947 | 0.012079 | 0/4 |
| growing | 6 | 100 | 4 | 0.011915 | 0.013924 | 0/4 |
| growing | 10 | 0 | 4 | 0.017922 | 0.019906 | 0/4 |
| growing | 10 | 5 | 4 | 0.012318 | 0.012852 | 0/4 |
| growing | 10 | 20 | 4 | 0.016508 | 0.016887 | 0/4 |
| growing | 10 | 50 | 4 | 0.016448 | 0.016928 | 0/4 |
| growing | 10 | 100 | 4 | 0.016984 | 0.017197 | 0/4 |
| growing | 20 | 0 | 4 | 0.040579 | 0.059170 | 0/4 |
| growing | 20 | 5 | 4 | 0.027687 | 0.028486 | 0/4 |
| growing | 20 | 20 | 4 | 0.030822 | 0.031093 | 0/4 |
| growing | 20 | 50 | 4 | 0.032497 | 0.033195 | 0/4 |
| growing | 20 | 100 | 4 | 0.033854 | 0.034881 | 0/4 |
| pivot | 1 | 0 | 4 | 0.001637 | 0.001775 | 0/4 |
| pivot | 1 | 5 | 4 | 0.002242 | 0.002360 | 0/4 |
| pivot | 1 | 20 | 4 | 0.005075 | 0.005898 | 0/4 |
| pivot | 1 | 50 | 4 | 0.005393 | 0.005918 | 0/4 |
| pivot | 1 | 100 | 4 | 0.004965 | 0.005766 | 0/4 |
| pivot | 3 | 0 | 4 | 0.003260 | 0.003500 | 0/4 |
| pivot | 3 | 5 | 4 | 0.003165 | 0.003469 | 0/4 |
| pivot | 3 | 20 | 4 | 0.007309 | 0.010335 | 0/4 |
| pivot | 3 | 50 | 4 | 0.007278 | 0.009518 | 0/4 |
| pivot | 3 | 100 | 4 | 0.008162 | 0.010697 | 0/4 |
| pivot | 6 | 0 | 4 | 0.007927 | 0.011394 | 0/4 |
| pivot | 6 | 5 | 4 | 0.008604 | 0.010449 | 0/4 |
| pivot | 6 | 20 | 4 | 0.015464 | 0.019713 | 0/4 |
| pivot | 6 | 50 | 4 | 0.017803 | 0.020607 | 0/4 |
| pivot | 6 | 100 | 4 | 0.015779 | 0.019434 | 0/4 |
| pivot | 10 | 0 | 4 | 0.013236 | 0.017508 | 0/4 |
| pivot | 10 | 5 | 4 | 0.016531 | 0.017429 | 0/4 |
| pivot | 10 | 20 | 4 | 0.023035 | 0.029529 | 0/4 |
| pivot | 10 | 50 | 4 | 0.027524 | 0.028558 | 0/4 |
| pivot | 10 | 100 | 4 | 0.025609 | 0.028995 | 0/4 |
| pivot | 20 | 0 | 4 | 0.034579 | 0.036090 | 0/4 |
| pivot | 20 | 5 | 4 | 0.035072 | 0.038669 | 0/4 |
| pivot | 20 | 20 | 4 | 0.045392 | 0.048502 | 0/4 |
| pivot | 20 | 50 | 4 | 0.048114 | 0.052440 | 0/4 |
| pivot | 20 | 100 | 4 | 0.044541 | 0.050783 | 0/4 |

## Constantes medidas (no se cambian)

| constante | valor por defecto | nota |
| --- | --- | --- |
| SESSION_MAX_TURNS | 6 | la ventana del historial |
| MAX_ATTACHMENT_CHARS | 20000 | el ejercicio habla de 60.000: este repo corta en 20.000 |
| transcript del formulario | 20.000 caracteres | SessionTurnForm |
| MAX_ATTACHMENTS | 5 | por turno |
| STRUCTURED_MAX_ATTEMPTS | 6 | cada reintento se paga |

Valores por defecto de app/config.ts; si el run usó otro .env, mandan los de ese .env.

## Marcador de las predicciones

Escritas antes del primer euro gastado (commit `8e80778`). Cifras de `results.csv` y `results.calls.jsonl`. «Todos los KB» suma los cinco tamaños de adjunto, con n = 20 sesiones por escenario y N.

| id | observado | veredicto |
| --- | --- | --- |
| P1 | project_name guardado en el 100 % de las sondas para todos los N (n = 78–80 por N) | acierta |
| P2 | turno 20 / turno 1, 0 KB: 2,44× (anchored), 2,71× (plain), 2,69× (growing), 2,73× (pivot), n = 4 | acierta en 3 de 4; anchored queda justo por debajo de 2,5× |
| P3 | P95 de latencia del turno: 21,5 s con 0 KB y 19,9 s con 100 KB. Solo la llamada de estimación: 11,9 s y 11,5 s | acierta, con las dos medidas; el adjunto no hace el turno más lento |
| P4 | React Native sigue en mentioned_technologies tras el pivote en el 100 % de las sondas con N = 6, 10 y 20 | acierta |
| P5 | No es medible tal como la escribí: probe_recall junta todos los hechos y no se guarda el texto de la sonda. La parte medible falla. En N = 20 el recall usado es 0,62 en anchored y 0,51 en plain (todos los KB), lejos del 90 % que predije para anchored. La estimación cambia tras el turno del 80.000 € solo en el 23 % de las sesiones, en las dos variantes | refutada en lo medible |
| P6 | Ráfagas en procesos nuevos: ningún 429 ni ningún error hasta 16 a la vez. P95 del primer intento de estimación: 4,2 s con c = 1 y 5,2 s con c = 16 (1,24×) | acierta |
| P7 | En N = 20 el recall usado queda por debajo del guardado en 24 puntos (anchored), 32 (plain), 25 (growing) y 42 (pivot), todos los KB | acierta en 4 de 4; solo growing con 0 KB se queda en 16 puntos |
| P8 | Sesión más cara: 0,059 USD. Turno sin adjunto más caro: 0,0071 USD. Primer turno con 100 KB: P50 0,0023 y máximo 0,0051 USD | acierta en las dos primeras partes; refutada en la tercera, porque el corte a 20.000 caracteres deja barato hasta el adjunto de 100 KB |

## Dónde empieza a romperse mi CAG y por qué

Mi CAG no rompe primero por coste ni por latencia de entrada. Rompe por memoria, y en silencio. El coste es lineal y barato. El turno 20 cuesta entre 2,4 y 2,7 veces el primero, ningún turno supera 0,01 USD y ninguna sesión llega a 0,06 USD. La latencia tampoco crece con el contexto. Sobre 4.129 llamadas de estimación, su correlación con los tokens de entrada es 0,14 y con los de salida es 0,84. La llamada tarda unos 0,9 s más 9,9 ms por token generado, así que los 15.000 tokens que añade un adjunto de 20.000 caracteres no se notan. Lo que sí se rompe aparece con la ventana de 6 turnos. En N = 20 el modelo usa entre el 41 % y el 62 % de lo que la sesión tiene guardado, según el escenario. Sin un solo error: el hueco entre guardado y usado va de 24 a 42 puntos. El ajuste de dos rectas sitúa el codo del recall usado en N = 6 (SSE 0,75 frente a una recta), justo donde la ventana empieza a expulsar turnos. Los fallos duros son raros: 7 de 3.587 turnos de sesión (0,2 %), todos en pivot y todos del esquema tras 6 intentos. El SLA de 4.000 ms es otra cosa. Se incumple desde el primer turno (solo pasa entre el 0 % y el 29 % de los turnos según la celda), y lo explica la longitud de la respuesta, no la conversación.

¿Qué dimensión domina y qué justifica RAG? Domina la memoria, en dos frentes. El primero es la conversación. Sin memoria visible (brazo window_only), el recall usado en N = 20 cae del 61 % al 18 % en contradiction-plain y del 66 % al 43 % en growing. En N = 6 no hay diferencia. El resumen, las anclas y los metadatos aportan de 23 a 43 puntos, pero no evitan perder la mitad de los hechos. El segundo es el adjunto, y es el caso límite más claro. Con 5 KB, el requisito plantado al 10 % del texto (carácter ~500) aparece en la estimación en 23 de 80 turnos, y el del 50 % (carácter ~2.600) en 26 de 80. El del 90 % (carácter ~4.800) no aparece nunca. Con 20 KB, el del 10 % (carácter ~2.000) aparece en 15 de 80 turnos. Con 50 y 100 KB solo el requisito del 10 % cae dentro del corte de 20.000 caracteres, en el carácter ~5.100 y ~10.200 respectivamente, y no aparece nunca. El texto entra en el prompt y aun así el modelo solo usa lo que va antes de algún punto entre los caracteres ~2.600 y ~4.800. Ese es el punto en el que pasaría a RAG: un documento de más de unas pocas páginas cuyos requisitos tienen que llegar a la estimación, y conversaciones de más de 6 turnos en las que un dato de los primeros tiene que seguir mandando. RAG no lo resolverá por meter más contexto: el contexto ya cabe. Lo resolverá si pone el fragmento relevante delante del modelo. Eso es lo que hay que medir en directo contra esta línea base.

## Lo que hay que saber para leer estas cifras

- **El proxy del sandbox serializa peticiones simultáneas.** El run se hizo en un sandbox con proxy, y el fetch de Node pone en fila las peticiones simultáneas en cuanto el proceso ya ha hecho alguna. Lo descarté capa a capa: el proveedor, el SDK y la app no serializan. Medido: 6 streams a la vez tardan 4–6 s en frío y salen cada ~4 s en caliente. Las ráfagas de la campaña quedaron contaminadas: con 16 a la vez dieron 19 timeouts de 64, y van aparte en `results.warm-bursts.csv` como registro. `results.csv` lleva las ráfagas repetidas cada una en un proceso nuevo (`campaign.sh bursts-cold`). Dentro de un turno, metadatos y resumen probablemente también fueron en fila, lo que añade hasta ~2 s a los turnos que expulsan un turno de la ventana. Por eso la curva 1 y las ráfagas usan la latencia de la llamada de estimación, que en una sesión va sola en el cable. Fuera de un proxy así, el problema no existe.
- **Las cachés dan 0 por construcción.** Los hit rates salen a 0 porque el run va en proceso sin caché semántica y cada primer turno lleva una referencia única. Si no, las repeticiones saldrían de la caché exacta. Medir hit rates reales pide `--http` contra un servidor con Redis y embeddings.
- **Latencia del turno y latencia de estimación son medidas distintas.** La del turno incluye los metadatos y el resumen, y los reintentos de esquema: pivot necesita entre 1,2 y 1,5 intentos por turno.
- **Hay latencias sin explicar.** Growing con 0 KB genera respuestas mucho más largas (P50 de 451 tokens frente a ~140 con adjunto), y por eso es la celda más lenta. No lo explican ni el tier ni los reintentos. En pivot sí lo explica el tier: entre el 42 % y el 81 % de sus turnos acaban en `pm` (equipo ≤ 2), con respuestas de ~320 tokens.
- **Repeticiones.** Fueron 4 por celda: n = 20 primeros turnos. Del piloto salía que ±10 % pedía ~15 repeticiones, unos 20 USD y 35 h. Con 4, la regla del ±10 % se cumple en 9 de las 20 celdas. Growing con 0 KB es la más ruidosa y pediría n = 267.
- **Recall guardado y recall fuera de ventana.** El recall guardado del ejercicio cuenta como perdidos los hechos que siguen en la ventana. En N = 3 y N = 6 hay que leer la columna «fuera de ventana».
- **El corte del adjunto no es el del enunciado.** El enunciado habla de 60.000 caracteres para `MAX_ATTACHMENT_CHARS`, y este repo corta en 20.000. Desde 20 KB todos los adjuntos se cortan. No cambié la constante.
- **Conciliación de costes: no cuadra al 1 %.** CSV y JSONL suman lo mismo, 6,048152 USD, y las ráfagas en caliente 0,0721 USD: 6,12 USD registrados llamada a llamada desde `usage.cost`. Fuera de los CSV quedan el piloto (0,0914), la prueba de agujas (0,0280), una ráfaga de prueba (0,0050) y las pruebas de concurrencia (≈ 0,02, estimado), para un total esperado de unos 6,27 USD. El panel de OpenRouter marca 5,70 USD para el 2026-12-29: un 6,9 % menos que lo registrado en los CSV y un 9,1 % menos que el total esperado. La diferencia va en el sentido contrario al que esperaba: los reintentos internos del SDK, que aquí no se ven, harían que el panel cobrase más, no menos. Así que el `usage.cost` que devuelve cada respuesta sobrestima lo facturado, o el panel no cubre toda la ventana de 11:15 a 22:20 UTC. Para cerrarlo haría falta exportar la actividad del panel y cruzarla llamada a llamada. Mientras tanto, los costes de este informe son una cota superior de lo facturado, y las conclusiones de coste (P2 y P8) no cambian.
