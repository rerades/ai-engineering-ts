import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { appendAttachments, AttachmentExtractionError, extractText, UnsupportedAttachmentError } from "../app/attachments.ts";
import { ATTACHMENT_PHRASE } from "../scripts/make-fixtures.ts";

const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`fixtures/${name}`, import.meta.url)));

test("extrae el texto de un PDF y de un DOCX", async () => {
  assert.equal(await extractText("anexo.pdf", await fixture("anexo.pdf"), 1000), ATTACHMENT_PHRASE);
  assert.equal(await extractText("ANEXO.DOCX", await fixture("anexo.docx"), 1000), ATTACHMENT_PHRASE);
});

test("corta el texto a maxChars", async () => {
  assert.equal(await extractText("anexo.pdf", await fixture("anexo.pdf"), 9), ATTACHMENT_PHRASE.slice(0, 9));
});

test("otra extensión es UnsupportedAttachmentError; un fichero roto, AttachmentExtractionError", async () => {
  await assert.rejects(extractText("notas.txt", new TextEncoder().encode("hola"), 1000), UnsupportedAttachmentError);
  for (const name of ["roto.pdf", "roto.docx"]) {
    await assert.rejects(extractText(name, new TextEncoder().encode("no soy lo que digo"), 1000), AttachmentExtractionError, name);
  }
});

test("appendAttachments pone cada adjunto detrás de la transcripción, con su nombre", () => {
  assert.equal(appendAttachments("Hola", []), "Hola");
  assert.equal(
    appendAttachments("Hola", [{ filename: "a.pdf", text: "uno" }]),
    "Hola\n\n--- attachment: a.pdf ---\nuno\n--- end attachment ---",
  );
});
