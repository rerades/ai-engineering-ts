/**
 * Los adjuntos sintéticos del stress test: PDF de 5, 20, 50 y 100 KB de texto extraíble, hechos con la prosa de las
 * transcripciones reales (../fixtures) y con "agujas" (hechos inventados) a un 10, 50 y 90 % del texto y una más pasado
 * el carácter 20.000, el MAX_ATTACHMENT_CHARS por defecto: esa no debería llegar nunca al modelo.
 *
 * Deterministas: el mismo código da los mismos bytes. Los PDF no se commitean; se regeneran en out/ (gitignorado).
 *
 *   node evals/stress/fixtures/build-pdfs.ts
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import type { Fact } from "../metrics.ts";

export const ATTACHMENT_KB = [5, 20, 50, 100] as const;
export type AttachmentKb = (typeof ATTACHMENT_KB)[number];

export const OUT_DIR = new URL("out/", import.meta.url);
const TRANSCRIPTS = new URL("../../../../fixtures/", import.meta.url);
const CAP = 20_000; // MAX_ATTACHMENT_CHARS por defecto (el ejercicio dice 60.000; ver REPORT.md)

/** Un hecho escondido en el anexo: a una fracción del texto o a partir de un carácter fijo. */
export type Needle = Fact & { readonly sentence: string; readonly at: { readonly depth: number } | { readonly char: number } };

const needle = (id: string, word: string, sentence: string, at: Needle["at"]): Needle => ({ id, forms: [word], from_turn: 1, sentence, at });

// Cada aguja es un requisito que una estimación que leyó el anexo tiene que recoger (una fase o una tecnología):
// una curiosidad sin efecto en el presupuesto (un horario, un proveedor) daría 0 aunque el modelo la hubiera visto.
export const NEEDLES: readonly Needle[] = [
  needle("needle_10", "Navision", "Requisito del anexo: la aplicación tiene que sincronizar pedidos y stock con el ERP Navision que ya usa la empresa.", {
    depth: 0.1,
  }),
  needle("needle_50", "Redsys", "Requisito del anexo: los clientes pagarán las señales con tarjeta a través de la pasarela Redsys del banco.", { depth: 0.5 }),
  needle("needle_90", "Signaturit", "Requisito del anexo: los presupuestos aceptados se firman con firma electrónica de Signaturit dentro de la app.", {
    depth: 0.9,
  }),
  needle("needle_past_cap", "Verifactu", "Requisito del anexo: todas las facturas tienen que emitirse en el formato Verifactu de la Agencia Tributaria.", {
    char: CAP + 100,
  }),
];

/** Los párrafos de las diez transcripciones, en orden: la prosa de relleno. */
function paragraphs(): string[] {
  return Array.from({ length: 10 }, (_, i) => readFileSync(new URL(`transcripcion-${String(i + 1).padStart(2, "0")}.md`, TRANSCRIPTS), "utf8"))
    .flatMap((text) => text.split(/\n+/))
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * El texto del anexo de `kb` KB (kb × 1024 caracteres, más o menos un párrafo) y las agujas que caben en él. Cada
 * aguja es un párrafo propio que entra en cuanto el texto llega a su posición.
 */
export function attachmentText(kb: AttachmentKb): { text: string; needles: Needle[] } {
  const target = kb * 1024;
  const source = paragraphs();
  const pending = NEEDLES.map((n) => ({ n, offset: "depth" in n.at ? Math.round(n.at.depth * target) : n.at.char })).filter(({ offset }) => offset < target);
  const out: string[] = [];
  let length = 0;
  const push = (paragraph: string) => {
    out.push(paragraph);
    length += paragraph.length + 1;
  };
  for (let i = 0; length < target; i++) {
    while (pending[0] && length >= pending[0].offset) push((pending.shift() as (typeof pending)[number]).n.sentence);
    push(source[i % source.length] as string);
  }
  const text = out.join("\n");
  return { text, needles: NEEDLES.filter((n) => text.includes(n.sentence)) };
}

// WinAnsiEncoding: Latin-1 más estos de la tabla 0x80-0x9F. Lo demás no lo tiene Helvetica: se cambia por "?".
const WIN_ANSI_EXTRA: Record<string, number> = { "€": 0x80, "‚": 0x82, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "–": 0x96, "—": 0x97 };

/** Un string literal de PDF en WinAnsi, en ASCII puro: los bytes altos en octal y \ ( ) escapados. */
function pdfString(line: string): string {
  let out = "";
  for (const char of line) {
    const code = WIN_ANSI_EXTRA[char] ?? (char.charCodeAt(0) <= 0xff ? char.charCodeAt(0) : 0x3f);
    if (char === "\\" || char === "(" || char === ")") out += `\\${char}`;
    else if (code < 0x20 || code > 0x7e) out += `\\${code.toString(8).padStart(3, "0")}`;
    else out += String.fromCharCode(code);
  }
  return `(${out})`;
}

const LINE_CHARS = 90;
const LINES_PER_PAGE = 55;

/** Las líneas de cada página: el texto partido por palabras, sin cortar nunca una frase aguja. */
export function layout(text: string): string[][] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (NEEDLES.some(({ sentence }) => sentence === paragraph)) {
      lines.push(paragraph);
      continue;
    }
    let line = "";
    for (const word of paragraph.split(" ")) {
      if (line && line.length + 1 + word.length > LINE_CHARS) {
        lines.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    lines.push(line);
  }
  return Array.from({ length: Math.ceil(lines.length / LINES_PER_PAGE) }, (_, page) => lines.slice(page * LINES_PER_PAGE, (page + 1) * LINES_PER_PAGE));
}

/**
 * Un PDF de varias páginas en Helvetica (WinAnsi), escrito a mano como scripts/make-fixtures.ts: catálogo, páginas,
 * una fuente y un content stream sin comprimir por página. La tabla xref necesita el byte donde empieza cada objeto.
 */
export function handPdf(text: string): Buffer {
  const pages = layout(text);
  const font = 3;
  const objects: string[] = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"];
  const kids: number[] = [];
  for (const lines of pages) {
    const content = `BT /F1 10 Tf 12 TL 50 742 Td\n${lines.map((line) => `${pdfString(line)} Tj T*`).join("\n")}\nET`;
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${objects.length} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`);
    kids.push(objects.length);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((id) => `${id} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, index) => {
    const offset = out.length;
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

export const pdfPath = (kb: AttachmentKb) => new URL(`attach_${kb}kb.pdf`, OUT_DIR);

/** Escribe los cuatro PDF en out/ y devuelve sus rutas. */
export function buildPdfs(): URL[] {
  mkdirSync(OUT_DIR, { recursive: true });
  return ATTACHMENT_KB.map((kb) => {
    writeFileSync(pdfPath(kb), handPdf(attachmentText(kb).text));
    return pdfPath(kb);
  });
}

if (import.meta.main) for (const path of buildPdfs()) console.log(path.pathname);
