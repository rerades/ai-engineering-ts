/**
 * Calibra SEMANTIC_CACHE_THRESHOLD con el modelo de embeddings de verdad (gasta céntimos de céntimo).
 * Embebe las descripciones de abajo con EMBEDDING_MODEL y escribe la matriz de similitud coseno.
 *
 *   node scripts/calibrate-semantic.ts
 *
 * El umbral tiene que dejar las paráfrasis por encima y el falso positivo y los no relacionados por debajo.
 */

import { cosineSimilarity } from "../app/cache/store.ts";
import { openAIEmbeddings } from "../app/cache/semantic.ts";
import { getSettings } from "../app/config.ts";

// Las de la lección "Cacheo semántico de respuestas": una intención dicha de cinco maneras, el par que un umbral
// bajo confundiría (pagos con Stripe en vez de notificaciones push) y dos proyectos que no tienen nada que ver.
// Más dos reescrituras mínimas de P1, para ver qué pasa de un umbral alto.
const LONG =
  "App móvil para iOS y Android para una clínica dental: los pacientes reservan, cambian y cancelan citas, y la recepción gestiona la agenda desde un panel web. Se envía un recordatorio por notificación push antes de cada cita. Login con email o con Google.";

const DESCRIPTIONS: [label: string, text: string][] = [
  ["P1 en", "Mobile app with login, chat and push notifications"],
  ["P2 es", "Aplicación móvil con login, chat y notificaciones push"],
  ["P3 en", "App: needs auth, messaging, push notifs"],
  ["P4 en", "Mobile, login + chat + push, standard onboarding"],
  ["P5 es", "App móvil tipo WhatsApp con autenticación"],
  // Lo que un usuario real reescribe sin cambiar nada: otro orden y otra puntuación.
  ["R1 orden", "Mobile app with chat, push notifications and login"],
  ["R2 punt.", "A mobile app with login, chat, and push notifications."],
  ["FP push", "Mobile app with login, chat and push"],
  ["FP Stripe", "Mobile app with login, chat and Stripe payments"],
  // Una descripción de párrafo, como las del formulario: reescrita, y con un solo requisito cambiado.
  // En un texto largo, un requisito pesa menos que en una frase.
  ["L1 largo", LONG],
  ["L2 reesc.", "Una clínica dental necesita una app para iOS y Android donde los pacientes pidan, cambien o anulen sus citas. La recepción gestiona la agenda desde un panel web. Antes de cada cita se manda un recordatorio por notificación push. Inicio de sesión con email o Google."],
  ["L3 Stripe", LONG.replace("Se envía un recordatorio por notificación push antes de cada cita.", "Las citas se pagan por adelantado con tarjeta mediante Stripe.")],
  ["U1", "Pipeline de datos que carga las ventas diarias de 40 tiendas en BigQuery"],
  ["U2", "Web SaaS de facturación para autónomos con informes trimestrales de IVA"],
];

const { embeddings, llmTimeoutMs } = getSettings();
if (!embeddings) throw new Error("Falta OPENAI_API_KEY: los embeddings van por OPENAI_BASE_URL");
// Sin las líneas `embedding` del log: aquí solo interesa la matriz.
const embed = openAIEmbeddings({ apiKey: embeddings.apiKey, baseURL: embeddings.baseUrl, model: embeddings.model, timeoutMs: llmTimeoutMs });
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = () => true;
const vectors = await Promise.all(DESCRIPTIONS.map(([, text]) => embed(text)));
process.stdout.write = write;

const labels = DESCRIPTIONS.map(([label]) => label);
const width = Math.max(...labels.map((label) => label.length));
console.log(`${embeddings.model}, ${vectors[0]?.length} dimensiones\n`);
for (const [label, text] of DESCRIPTIONS) console.log(`${label.padEnd(width)}  ${text}`);
console.log(`\n${"".padEnd(width)}  ${labels.map((label) => label.padStart(10)).join("")}`);
for (const [row, a] of vectors.entries()) {
  const cells = vectors.map((b, column) => (column === row ? "—" : cosineSimilarity(a, b).toFixed(3)).padStart(10));
  console.log(`${labels[row]?.padEnd(width)}  ${cells.join("")}`);
}
