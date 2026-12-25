import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMemoryProvider } from "@/lib/email/providers/memory";
import { setEmailProviderForTests } from "@/lib/email/send";
import { createMemoryEmailStore } from "@/lib/email/store";
import {
  assistantWorld,
  CLAUDE,
  connect,
  connectionById,
  dropPlans,
  fakeTransport,
  renew,
} from "./mcp-helpers";
import { cleanUp, connectOwner } from "./tenant-helpers";

/** O aviso de que um aplicativo passou a agir em nome da pessoa. */

const mail = createMemoryProvider();
let owner: postgres.Sql;

const connected = () => mail.sent.filter((sent) => sent.tags?.template === "assistant-connected");

beforeAll(async () => {
  owner = connectOwner();
  await fakeTransport();
  setEmailProviderForTests(mail);
});

afterAll(async () => {
  setEmailProviderForTests(undefined);
  await cleanUp(owner);
  await dropPlans(owner);
  await owner.end();
});

describe("e-mail assistant-connected", () => {
  it("vai para a pessoa quando a conexão passa a valer, uma vez só, sem dado da chamada", async () => {
    const world = await assistantWorld(owner, "Organização do Aviso");
    const before = connected().length;
    const { request, tokens } = await connect(CLAUDE, world.person.cookie, {
      tenantId: world.tenant.id,
    });

    const sent = connected().slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(world.person.email);
    expect(sent[0].text).toContain("Organização do Aviso");
    expect(sent[0].text).toContain("claude.ai");
    expect(sent[0].text).toContain("/app/configuracoes/assistentes");
    for (const secret of [tokens.access_token, tokens.refresh_token, request.verifier]) {
      expect(`${sent[0].text}${sent[0].html}`).not.toContain(secret);
    }

    // Renovar o token não é conectar de novo.
    expect((await renew(CLAUDE, tokens.refresh_token)).status).toBe(200);
    expect(connected()).toHaveLength(before + 1);
  });

  it("falha no envio não desfaz a conexão", async () => {
    const world = await assistantWorld(owner);
    const store = createMemoryEmailStore();
    store.createMessage = () => Promise.reject(new Error("fora do ar"));
    setEmailProviderForTests(mail, { store });
    try {
      const { connectionId } = await connect(CLAUDE, world.person.cookie, {
        tenantId: world.tenant.id,
      });
      expect((await connectionById(owner, connectionId)).status).toBe("active");
    } finally {
      setEmailProviderForTests(mail);
    }
  });
});
