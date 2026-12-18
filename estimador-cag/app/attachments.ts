/**
 * Adjuntos de una sesión (camino B): se extrae el texto aquí y se añade a la transcripción. El modelo nunca
 * ve el fichero, así que funciona igual con cualquier proveedor; a cambio se pierden imágenes y maquetación.
 */

import { extname } from "node:path";

import mammoth from "mammoth";
import { extractText as extractPdfText, getDocumentProxy } from "unpdf";

import { errorMessage, log } from "./log.ts";

/** Una extensión que no sabemos leer (415). */
export class UnsupportedAttachmentError extends Error {
  readonly filename: string;
  constructor(filename: string) {
    super(`${filename}: solo se admiten adjuntos .pdf y .docx`);
    this.filename = filename;
    this.name = "UnsupportedAttachmentError";
  }
}

/** El fichero tiene la extensión correcta, pero no se puede leer o no tiene texto (422). */
export class AttachmentExtractionError extends Error {
  readonly filename: string;
  constructor(filename: string, reason: string) {
    super(`${filename}: ${reason}`);
    this.filename = filename;
    this.name = "AttachmentExtractionError";
  }
}

// verbosity 0: pdf.js escribe sus avisos en la consola, fuera de nuestro log JSON.
const EXTRACTORS: Record<string, (bytes: Uint8Array) => Promise<string>> = {
  ".pdf": async (bytes) => (await extractPdfText(await getDocumentProxy(bytes, { verbosity: 0 }), { mergePages: true })).text,
  ".docx": async (bytes) => (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value,
};

/** El texto del adjunto, como mucho `maxChars` caracteres. */
export async function extractText(filename: string, bytes: Uint8Array, maxChars: number): Promise<string> {
  const extract = EXTRACTORS[extname(filename).toLowerCase()];
  if (!extract) throw new UnsupportedAttachmentError(filename);
  let text: string;
  try {
    text = (await extract(bytes)).trim();
  } catch (error) {
    throw new AttachmentExtractionError(filename, `no se puede leer (${errorMessage(error)})`);
  }
  // Un PDF escaneado son imágenes: sin texto que extraer. Mejor decirlo que ignorarlo en silencio.
  if (!text) throw new AttachmentExtractionError(filename, "no tiene texto que extraer (¿es un escaneo?)");
  if (text.length > maxChars) {
    log("info", "attachment_truncated", { filename, chars: text.length, kept_chars: maxChars });
    text = text.slice(0, maxChars);
  }
  return text;
}

/** La transcripción con cada adjunto detrás, delimitado y con su nombre para que el modelo sepa de dónde sale. */
export function appendAttachments(transcript: string, attachments: readonly { filename: string; text: string }[]): string {
  return [transcript.trim(), ...attachments.map(({ filename, text }) => `--- attachment: ${filename} ---\n${text}\n--- end attachment ---`)].join("\n\n");
}
