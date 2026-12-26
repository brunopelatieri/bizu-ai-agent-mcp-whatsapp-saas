import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api } from "@/api/app";
import { pruneOldData } from "@/jobs/maintenance";
import type { FakeProvider } from "@/lib/ai/testing";
import { buildExportFiles } from "@/lib/lgpd/export";
import type { AiAttachment, AiChatConfig } from "@/lib/schemas/ai-chat";
import { setStorageForTests } from "@/lib/storage";
import { createLocalProvider } from "@/lib/storage/providers/local";
import {
  type ChatTenant,
  chatEnv,
  chatTenant,
  chunksOf,
  codeOf,
  continueTurn,
  endChat,
  insertModel,
  script,
  send,
  settledThread,
  threadOf,
} from "./ai-chat-helpers";
import { currentDefaultModel, overrideEnv, removeTenants } from "./ai-helpers";
import { asPlatform } from "./billing-helpers";
import {
  addMember,
  APP_ORIGIN,
  call,
  callForm,
  connectOwner,
  createUser,
  type TestUser,
} from "./tenant-helpers";

/**
 * Anexos do assistente (AC9). O anexo é **da conversa**, e a conversa é da pessoa: nem o colega com
 * `file:read`, nem o owner da organização, nem outra organização o alcançam.
 */

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 1),
]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 2)]);
const WEBP = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.alloc(4),
  Buffer.from("WEBPVP8 "),
  Buffer.alloc(16, 3),
]);

/** PDF mínimo escrito à mão (objetos e xref), com `count` páginas em branco. */
function pdf(count: number): Buffer {
  const pages = Array.from({ length: count }, (_, index) => `${index + 3} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages}] /Count ${count} >>`,
    ...Array.from(
      { length: count },
      () => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
    ),
  ];
  let body = "%PDF-1.7\n";
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = body.length;
  const entries = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${entries}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

  return Buffer.from(body, "latin1");
}

type Upload = { name?: string; type?: string; content?: Buffer };

function attach(
  user: TestUser,
  threadId: string,
  { name = "foto.png", type = "image/png", content = PNG }: Upload = {},
) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(content)], name, { type }));

  return callForm("POST", `/api/ai/threads/${threadId}/attachments`, { cookie: user.cookie, form });
}

async function attached(user: TestUser, threadId: string, upload: Upload = {}): Promise<AiAttachment> {
  const response = await attach(user, threadId, upload);
  expect(response.status, await response.clone().text()).toBe(201);
  return ((await response.json()) as { attachment: AiAttachment }).attachment;
}

const download = (user: TestUser, threadId: string, fileId: string) =>
  call("GET", `/api/ai/threads/${threadId}/attachments/${fileId}`, { cookie: user.cookie });

const sendWith = (user: TestUser, threadId: string, fileIds: string[], text = "Veja o anexo") =>
  send(user.cookie, threadId, text, {
    message: { text, attachments: fileIds.map((fileId) => ({ fileId })) },
  });

/** Manda e espera o turno terminar. */
async function answered(user: TestUser, threadId: string, fileIds: string[] = [], text?: string) {
  const response = await sendWith(user, threadId, fileIds, text);
  expect(response.status, await response.clone().text()).toBe(200);
  await chunksOf(response);
  return settledThread(user.cookie, threadId);
}

type SentFile = { mediaType: string; filename?: string; data: { type: string; data?: unknown } };

/** Os arquivos que uma chamada ao modelo recebeu. */
function filesIn(provider: FakeProvider, index = provider.calls.length - 1): SentFile[] {
  return (provider.calls[index]?.options.prompt ?? []).flatMap((message) =>
    Array.isArray(message.content)
      ? (message.content.filter((part) => part.type === "file") as unknown as SentFile[])
      : [],
  );
}

const bytesOf = ({ data }: SentFile) =>
  typeof data.data === "string"
    ? Buffer.from(data.data, "base64")
    : Buffer.from(data.data as Uint8Array);

const promptText = (provider: FakeProvider) =>
  JSON.stringify(provider.calls.at(-1)?.options.prompt, (_key, value) =>
    value?.type === "file" ? { type: "file" } : value,
  );

type FileRow = {
  owner_type: string;
  owner_id: string;
  created_by: string;
  tenant_id: string;
  key: string;
};

const rowOf = async (id: string) =>
  (
    await asPlatform(
      owner,
      (tx) => tx<FileRow[]>`
        select owner_type, owner_id, created_by, tenant_id, key from file where id = ${id}
      `,
    )
  )[0];

const exists = async (id: string) => (await rowOf(id)) !== undefined;

const filesOf = async (tenantId: string) =>
  (await asPlatform(owner, (tx) => tx`select id from file where tenant_id = ${tenantId}`)).length;

const age = (id: string, hours: number) =>
  asPlatform(
    owner,
    (tx) => tx`update file set created_at = now() - ${hours} * interval '1 hour' where id = ${id}`,
  );

const storedObjects = async () =>
  (await readdir(storageDir, { recursive: true, withFileTypes: true })).filter((entry) =>
    entry.isFile(),
  ).length;

const usedThisMonth = async (user: TestUser) =>
  ((await (await call("GET", "/api/ai/config", { cookie: user.cookie })).json()) as AiChatConfig)
    .usage?.used;

async function colleague(tenant: ChatTenant) {
  const user = await createUser(owner);
  await addMember(owner, tenant.tenantId, user, "member");
  const config = (await (
    await call("GET", "/api/ai/config", { cookie: user.cookie })
  ).json()) as AiChatConfig;
  await call("POST", "/api/ai/notice", {
    cookie: user.cookie,
    body: { version: config.notice.version },
  });
  return user;
}

let owner: postgres.Sql;
let a: ChatTenant;
let b: ChatTenant;
let previousDefault: string | null;
let restoreEnv = () => {};
let storageDir: string;
let textOnlyModel: string;
let imageOnlyModel: string;

beforeAll(async () => {
  owner = connectOwner();
  storageDir = await mkdtemp(path.join(os.tmpdir(), "bizu-anexos-"));
  setStorageForTests(createLocalProvider(storageDir));
  previousDefault = await currentDefaultModel();
  await endChat(null);
  await asPlatform(owner, (tx) => tx`update ai_model set is_default = false`);
  await insertModel({ isDefault: true, label: "Vê tudo", capabilities: ["image", "pdf"] });
  textOnlyModel = (await insertModel({ label: "Só texto", capabilities: ["tools"] })).id;
  imageOnlyModel = (await insertModel({ label: "Só imagem", capabilities: ["image"] })).id;
  restoreEnv = chatEnv();
  a = await chatTenant(owner);
  b = await chatTenant(owner);
}, 60_000);

afterAll(async () => {
  restoreEnv();
  await endChat(previousDefault);
  await removeTenants(owner, [a.tenantId, b.tenantId]);
  setStorageForTests(undefined);
  await rm(storageDir, { recursive: true, force: true });
  await owner.end();
});

describe("envio do anexo", () => {
  it("grava com o dono definido no servidor, e devolve só o que a tela precisa", async () => {
    const threadId = randomUUID();
    const attachment = await attached(a.member, threadId, {
      name: "../pasta/recibo.png",
    });

    expect(attachment).toEqual({
      fileId: attachment.fileId,
      name: "recibo.png",
      mime: "image/png",
      size: PNG.length,
    });
    expect(await rowOf(attachment.fileId)).toMatchObject({
      owner_type: "ai_message",
      owner_id: threadId,
      created_by: a.member.id,
      tenant_id: a.tenantId,
    });
  });

  it("aceita JPEG, WebP e PDF; o PDF volta com o número de páginas", async () => {
    const threadId = randomUUID();
    await attached(a.member, threadId, { name: "f.jpg", type: "image/jpeg", content: JPEG });
    await attached(a.member, threadId, { name: "f.webp", type: "image/webp", content: WEBP });
    const doc = await attached(a.member, threadId, {
      name: "f.pdf",
      type: "application/pdf",
      content: pdf(3),
    });
    expect(doc.pages).toBe(3);
  });

  it.each([
    ["GIF", { name: "a.gif", type: "image/gif", content: Buffer.from("GIF89a-resto") }],
    ["texto", { name: "a.txt", type: "text/plain", content: Buffer.from("oi") }],
    ["SVG", { name: "a.svg", type: "image/svg+xml", content: Buffer.from("<svg/>") }],
    ["HTML com tipo de PNG", { content: Buffer.from("<!doctype html><script>") }],
    ["PNG com tipo de PDF", { name: "a.pdf", type: "application/pdf", content: PNG }],
  ])("recusa %s, sem guardar nada", async (_label, upload) => {
    const before = await storedObjects();
    const response = await attach(a.member, randomUUID(), upload);

    expect(response.status).toBe(415);
    expect(await codeOf(response)).toBe("UNSUPPORTED_FILE_TYPE");
    expect(await storedObjects()).toBe(before);
  });

  it("recusa o que passa de MAX_UPLOAD_MB e o arquivo vazio", async () => {
    const restore = overrideEnv({ MAX_UPLOAD_MB: 1 });
    try {
      const big = Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]);
      const response = await attach(a.member, randomUUID(), { content: big });
      expect(response.status).toBe(413);
      expect(await codeOf(response)).toBe("FILE_TOO_LARGE");
    } finally {
      restore();
    }
    expect((await attach(a.member, randomUUID(), { content: Buffer.alloc(0) })).status).toBe(400);
  });

  it("PDF que não abre é recusado, e o de mais de 20 páginas também", async () => {
    const before = await storedObjects();
    const broken = await attach(a.member, randomUUID(), {
      type: "application/pdf",
      content: Buffer.from("%PDF-1.7\nisto não é um PDF"),
    });
    expect(broken.status).toBe(415);
    expect(await codeOf(broken)).toBe("AI_ATTACHMENT_UNREADABLE");

    const long = await attach(a.member, randomUUID(), {
      type: "application/pdf",
      content: pdf(21),
    });
    expect(long.status).toBe(400);
    expect(await codeOf(long)).toBe("AI_ATTACHMENT_PAGES");
    expect(await storedObjects()).toBe(before);
  });

  it("segue as guardas da conversa: sem sessão, chat desligado e origem estranha", async () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(PNG)], "a.png", { type: "image/png" }));
    const url = `/api/ai/threads/${randomUUID()}/attachments`;

    expect((await callForm("POST", url, { form })).status).toBe(401);
    const foreign = await callForm("POST", url, {
      cookie: a.member.cookie,
      form,
      origin: "https://outro.example",
    });
    expect(foreign.status).toBe(403);

    await asPlatform(
      owner,
      (tx) => tx`update ai_tenant_setting set enabled = false where tenant_id = ${b.tenantId}`,
    );
    const off = await callForm("POST", url, { cookie: b.member.cookie, form });
    expect(off.status).toBe(403);
    expect(await codeOf(off)).toBe("AI_DISABLED");
    await asPlatform(
      owner,
      (tx) => tx`update ai_tenant_setting set enabled = true where tenant_id = ${b.tenantId}`,
    );
  });

  it("sem o aviso aceito, nada é guardado", async () => {
    const newcomer = await createUser(owner);
    await addMember(owner, a.tenantId, newcomer, "member");

    const response = await attach(newcomer, randomUUID());

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await response.json()).toMatchObject({ code: "AI_NOTICE_REQUIRED" });
    const rows = await asPlatform(
      owner,
      (tx) => tx`select 1 from file where created_by = ${newcomer.id}`,
    );
    expect(rows).toHaveLength(0);
  });

  it("limita os envios por pessoa", async () => {
    const user = await colleague(a);
    const statuses: number[] = [];
    for (let index = 0; index < 41; index += 1) {
      statuses.push((await attach(user, randomUUID())).status);
    }
    expect(statuses.slice(0, 40).every((status) => status === 201)).toBe(true);
    expect(statuses[40]).toBe(429);
  });
});

describe("isolamento", () => {
  let threadId: string;
  let fileId: string;
  let member: TestUser;

  beforeAll(async () => {
    member = await colleague(a);
    threadId = randomUUID();
    script([{ text: "vi" }]);
    fileId = (await attached(member, threadId, { name: "segredo.png" })).fileId;
    await answered(member, threadId, [fileId]);
  });

  it("o colega com file:read e file:delete recebe 404 em /api/files/:id, e o arquivo fica", async () => {
    for (const [method, user] of [
      ["GET", a.owner],
      ["DELETE", a.owner],
      ["GET", member],
    ] as const) {
      const response = await call(method, `/api/files/${fileId}`, { cookie: user.cookie });
      expect(response.status, `${method} de ${user.id}`).toBe(404);
      expect(await response.text()).not.toContain("segredo");
    }
    // Quem não tem `file:delete` nem chega à conferência do dono.
    expect((await call("DELETE", `/api/files/${fileId}`, { cookie: member.cookie })).status).toBe(403);
    expect(await exists(fileId)).toBe(true);
  });

  it("/api/files não cria arquivo com dono de conversa", async () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(PNG)], "a.png", { type: "image/png" }));
    form.set("ownerType", "ai_message");
    form.set("ownerId", threadId);
    const before = await filesOf(a.tenantId);

    const response = await callForm("POST", "/api/files", { cookie: a.owner.cookie, form });
    expect(response.status).toBe(404);
    expect(await filesOf(a.tenantId)).toBe(before);
  });

  it("quem é dono baixa pela rota do assistente, como anexo", async () => {
    const response = await download(member, threadId, fileId);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("mais ninguém baixa, nem trocando a conversa do endereço", async () => {
    const mine = randomUUID();
    script([{ text: "ok" }]);
    await answered(a.owner, mine, []);

    for (const [user, thread] of [
      [a.owner, threadId],
      [a.owner, mine],
      [a.owner, randomUUID()],
      [b.member, threadId],
      [b.owner, randomUUID()],
    ] as const) {
      expect((await download(user, thread, fileId)).status).toBe(404);
    }
    // Arquivo comum da organização não sai pela rota do assistente.
    const form = new FormData();
    form.set("file", new File([new Uint8Array(PNG)], "geral.png", { type: "image/png" }));
    const generic = await callForm("POST", "/api/files", { cookie: a.owner.cookie, form });
    const { file } = (await generic.json()) as { file: { id: string } };
    expect((await download(a.owner, mine, file.id)).status).toBe(404);
  });

  it("não se anexa à conversa de outra pessoa", async () => {
    const before = await filesOf(a.tenantId);
    const response = await attach(a.owner, threadId);
    expect(response.status).toBe(404);
    expect(await filesOf(a.tenantId)).toBe(before);
  });

  it("arquivo de outro dono é recusado no turno, sem gravar nem gastar nada", async () => {
    const provider = script([{ text: "não devia responder" }]);
    const pendingOfMember = (await attached(member, randomUUID())).fileId;
    const mine = randomUUID();
    const pendingOfOwnerElsewhere = (await attached(a.owner, randomUUID())).fileId;
    const form = new FormData();
    form.set("file", new File([new Uint8Array(PNG)], "geral.png", { type: "image/png" }));
    const generic = await callForm("POST", "/api/files", { cookie: a.owner.cookie, form });
    const genericId = ((await generic.json()) as { file: { id: string } }).file.id;
    const used = await usedThisMonth(a.owner);

    for (const id of [fileId, pendingOfMember, pendingOfOwnerElsewhere, genericId, randomUUID()]) {
      const response = await sendWith(a.owner, mine, [id]);
      expect(response.status, id).toBe(404);
    }
    expect(provider.calls).toHaveLength(0);
    expect((await call("GET", `/api/ai/threads/${mine}`, { cookie: a.owner.cookie })).status).toBe(404);
    expect(await usedThisMonth(a.owner)).toBe(used);
  });
});

describe("turno", () => {
  it("o modelo recebe os bytes; a mensagem guarda só a referência", async () => {
    const provider = script([{ text: "é um recibo" }]);
    const threadId = randomUUID();
    const image = await attached(a.member, threadId, { name: "recibo.png" });
    const doc = await attached(a.member, threadId, {
      name: "contrato.pdf",
      type: "application/pdf",
      content: pdf(2),
    });

    const thread = await answered(a.member, threadId, [image.fileId, doc.fileId]);

    const sent = filesIn(provider, 0);
    expect(sent.map(({ mediaType, filename }) => [mediaType, filename])).toEqual([
      ["image/png", "recibo.png"],
      ["application/pdf", "contrato.pdf"],
    ]);
    expect(sent.every(({ data }) => data.type === "data")).toBe(true);
    expect(bytesOf(sent[0] as SentFile)).toEqual(PNG);
    expect(thread.messages[0]?.parts).toEqual([
      { type: "file", fileId: image.fileId, filename: "recibo.png", mediaType: "image/png" },
      {
        type: "file",
        fileId: doc.fileId,
        filename: "contrato.pdf",
        mediaType: "application/pdf",
        pages: 2,
      },
      { type: "text", text: "Veja o anexo" },
    ]);
    expect(JSON.stringify(thread.messages)).not.toContain(PNG.toString("base64"));
    expect((await rowOf(image.fileId))?.owner_id).toBe(thread.messages[0]?.id);
    expect((await download(a.member, threadId, image.fileId)).status).toBe(200);
  });

  it("recusa mais de 4 anexos, repetido e chave a mais no pedido", async () => {
    script([{ text: "x" }]);
    const threadId = randomUUID();
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) ids.push((await attached(a.member, threadId)).fileId);

    expect((await sendWith(a.member, threadId, ids)).status).toBe(400);
    expect((await sendWith(a.member, threadId, [ids[0] as string, ids[0] as string])).status).toBe(400);
    const extra = await send(a.member.cookie, threadId, "oi", {
      message: { text: "oi", attachments: [{ fileId: ids[0], name: "outro.png" }] },
    });
    expect(extra.status).toBe(400);
  });

  it("a soma das páginas de PDF de uma mensagem não passa de 20", async () => {
    const provider = script([{ text: "li" }]);
    const threadId = randomUUID();
    const upload = (pages: number) =>
      attached(a.member, threadId, { type: "application/pdf", content: pdf(pages), name: "p.pdf" });
    const [twelve, eight, one] = [await upload(12), await upload(8), await upload(1)];

    const over = await sendWith(a.member, threadId, [twelve.fileId, eight.fileId, one.fileId]);
    expect(over.status).toBe(400);
    expect(await codeOf(over)).toBe("AI_ATTACHMENT_PAGES");
    expect(provider.calls).toHaveLength(0);

    await answered(a.member, threadId, [twelve.fileId, eight.fileId]);
    expect(filesIn(provider, 0)).toHaveLength(2);
  });

  it.each([
    ["imagem em modelo só de texto", () => textOnlyModel, "image/png", () => PNG],
    ["PDF em modelo só de imagem", () => imageOnlyModel, "application/pdf", () => pdf(1)],
  ])("modelo sem a capacidade não recebe o arquivo: %s", async (_label, model, type, content) => {
    const provider = script([{ text: "olá" }, { text: "não devia receber" }]);
    const threadId = randomUUID();
    await answered(a.member, threadId);
    const patched = await call("PATCH", `/api/ai/threads/${threadId}`, {
      cookie: a.member.cookie,
      body: { modelId: model() },
    });
    expect(patched.status).toBe(200);
    const { fileId } = await attached(a.member, threadId, { type, content: content() });
    const used = await usedThisMonth(a.member);

    const response = await sendWith(a.member, threadId, [fileId]);
    expect(response.status).toBe(409);
    expect(await codeOf(response)).toBe("AI_ATTACHMENT_UNSUPPORTED");
    expect(provider.calls).toHaveLength(1);
    expect((await threadOf(a.member.cookie, threadId)).messages).toHaveLength(2);
    expect(await usedThisMonth(a.member)).toBe(used);
    expect((await rowOf(fileId))?.owner_id).toBe(threadId);
  });

  it("o anexo vai no turno atual e no anterior; depois vira marcador", async () => {
    const provider = script([{ text: "um" }, { text: "dois" }, { text: "três" }]);
    const threadId = randomUUID();
    const { fileId } = await attached(a.member, threadId, { name: "nota-fiscal.png" });

    await answered(a.member, threadId, [fileId], "Primeira");
    await answered(a.member, threadId, [], "Segunda");
    expect(filesIn(provider, 1)).toHaveLength(1);

    await answered(a.member, threadId, [], "Terceira");
    expect(filesIn(provider, 2)).toHaveLength(0);
    expect(promptText(provider)).toContain("nota-fiscal.png");
    expect(promptText(provider)).toContain("anexo não reenviado");
  });

  it("o modelo trocado para um sem a capacidade recebe o marcador, também ao continuar", async () => {
    const provider = script([{ text: "um" }, { text: "segue" }]);
    const threadId = randomUUID();
    const { fileId } = await attached(a.member, threadId);
    await answered(a.member, threadId, [fileId]);
    await call("PATCH", `/api/ai/threads/${threadId}`, {
      cookie: a.member.cookie,
      body: { modelId: textOnlyModel },
    });
    // Quem grava a pendência é o servidor (confirmação, fase AC4); aqui, direto no banco.
    await asPlatform(
      owner,
      (tx) => tx`update ai_thread set pending_continue = true where id = ${threadId}`,
    );

    const again = await continueTurn(a.member.cookie, threadId);
    expect(again.status).toBe(200);
    await chunksOf(again);
    await settledThread(a.member.cookie, threadId);
    expect(filesIn(provider, 1)).toHaveLength(0);
    expect(promptText(provider)).toContain("anexo não reenviado");
  });

  it("tentar de novo na mesma conversa reaproveita o anexo já usado", async () => {
    const provider = script([{ text: "um" }, { text: "dois" }]);
    const threadId = randomUUID();
    const { fileId } = await attached(a.member, threadId);
    await answered(a.member, threadId, [fileId]);
    const before = (await rowOf(fileId))?.owner_id;

    await answered(a.member, threadId, [fileId]);
    expect(filesIn(provider, 1).length).toBeGreaterThanOrEqual(1);
    expect((await rowOf(fileId))?.owner_id).toBe(before);
  });

  it("parada no meio cobra o anexo pelo custo fixo, não pelo tamanho do arquivo", async () => {
    script([{ text: "começo", hang: true }]);
    const threadId = randomUUID();
    const big = Buffer.concat([PNG, Buffer.alloc(600 * 1024, 7)]);
    const { fileId } = await attached(a.member, threadId, { content: big });

    const response = await sendWith(a.member, threadId, [fileId]);
    expect(response.status).toBe(200);
    const body = chunksOf(response);
    await call("POST", `/api/ai/threads/${threadId}/stop`, { cookie: a.member.cookie });
    await body;
    await settledThread(a.member.cookie, threadId);

    const [usage] = await asPlatform(
      owner,
      (tx) => tx<{ input_tokens: number }[]>`
        select input_tokens::int from ai_usage where thread_id = ${threadId}
      `,
    );
    expect(usage?.input_tokens).toBeGreaterThanOrEqual(5_000);
    expect(usage?.input_tokens).toBeLessThan(20_000);
  }, 30_000);
});

describe("limpeza e LGPD", () => {
  it("apagar a conversa apaga os arquivos dela, os enviados e os que ficaram por enviar", async () => {
    script([{ text: "ok" }]);
    const threadId = randomUUID();
    const sent = await attached(a.member, threadId);
    await answered(a.member, threadId, [sent.fileId]);
    const pending = await attached(a.member, threadId);
    const keys = [(await rowOf(sent.fileId))?.key, (await rowOf(pending.fileId))?.key] as string[];
    const before = await storedObjects();

    const removed = await call("DELETE", `/api/ai/threads/${threadId}`, { cookie: a.member.cookie });
    expect(removed.status).toBe(200);
    expect([await exists(sent.fileId), await exists(pending.fileId)]).toEqual([false, false]);
    expect(await storedObjects()).toBe(before - keys.length);
  });

  it("o anexo nunca usado sai depois de 24 h, mesmo com a retenção desligada; o usado fica", async () => {
    script([{ text: "ok" }]);
    const threadId = randomUUID();
    const used = await attached(a.member, threadId);
    await answered(a.member, threadId, [used.fileId]);
    const old = await attached(a.member, randomUUID());
    const recent = await attached(a.member, randomUUID());
    await age(used.fileId, 48);
    await age(old.fileId, 25);
    await age(recent.fileId, 23);
    const before = await storedObjects();

    const restore = overrideEnv({ AI_THREAD_RETENTION_DAYS: 0 });
    try {
      await pruneOldData();
    } finally {
      restore();
    }
    expect([await exists(old.fileId), await exists(recent.fileId), await exists(used.fileId)]).toEqual([
      false,
      true,
      true,
    ]);
    expect(await storedObjects()).toBeLessThan(before);
  });

  it("a conversa vencida leva os arquivos junto", async () => {
    script([{ text: "ok" }]);
    const threadId = randomUUID();
    const { fileId } = await attached(a.member, threadId);
    await answered(a.member, threadId, [fileId]);
    await asPlatform(
      owner,
      (tx) =>
        tx`update ai_thread set last_message_at = now() - interval '181 days' where id = ${threadId}`,
    );

    await pruneOldData();
    expect(await exists(fileId)).toBe(false);
  });

  it("a exportação leva nome, tipo e tamanho dos anexos, só os da pessoa", async () => {
    script([{ text: "ok" }, { text: "ok" }]);
    const person = await colleague(a);
    const threadId = randomUUID();
    const { fileId } = await attached(person, threadId, { name: "holerite.png" });
    await answered(person, threadId, [fileId]);

    const files = await buildExportFiles({ type: "user", id: person.id });
    const data = files.find(({ name }) => name === "conversas-com-o-assistente.json")?.data.toString();
    expect(JSON.parse(data ?? "")).toMatchObject({
      conversations: [
        {
          mensagens: [
            {
              autor: "pessoa",
              anexos: [{ nome: "holerite.png", tipo: "image/png", tamanho: PNG.length }],
            },
            { autor: "assistente" },
          ],
        },
      ],
    });
  });

  it("remover a pessoa da equipe apaga os anexos dela naquela organização", async () => {
    script([{ text: "ok" }]);
    const person = await colleague(a);
    const threadId = randomUUID();
    const sent = await attached(person, threadId);
    await answered(person, threadId, [sent.fileId]);
    const pending = await attached(person, randomUUID());
    const kept = await attached(a.member, randomUUID());
    const before = await storedObjects();

    const [membership] = await owner<{ id: string }[]>`
      select id from member where user_id = ${person.id} and organization_id = ${a.tenantId}
    `;
    const removed = await api.request(`/api/team/members/${membership?.id}`, {
      method: "DELETE",
      headers: { Cookie: a.owner.cookie, Origin: APP_ORIGIN },
    });
    expect(removed.status).toBe(200);

    expect([await exists(sent.fileId), await exists(pending.fileId), await exists(kept.fileId)]).toEqual([
      false,
      false,
      true,
    ]);
    expect(await storedObjects()).toBe(before - 2);
  });
});
