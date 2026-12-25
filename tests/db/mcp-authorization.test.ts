import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "@/lib/env";
import { resetAuthForTests } from "@/lib/auth/server";
import { APP_ORIGIN, addMember, call, cleanUp, connectOwner, createRole, createUser } from "./tenant-helpers";
import {
  answer,
  approve,
  assertion,
  assistantWorld,
  authorizeRequest,
  CHATGPT,
  CLAUDE,
  CLAUDE_CODE,
  claimsOf,
  connect,
  connectionById,
  connectionsOf,
  documents,
  dropClients,
  dropPlans,
  enableAssistants,
  exchange,
  fetched,
  form,
  ISSUER,
  memberOf,
  mcp,
  openAuthorize,
  RESOURCE,
  raw,
  renew,
  signedRequest,
  fakeTransport,
  givePlan,
  vouchPhone,
  type World,
} from "./mcp-helpers";

/** OAuth dos assistentes: descoberta, autorização com tela, troca do código e renovação. */

let owner: postgres.Sql;
let world: World;

beforeAll(async () => {
  owner = connectOwner();
  await fakeTransport();
  world = await assistantWorld(owner);
});

afterAll(async () => {
  await cleanUp(owner);
  await dropPlans(owner);
  await owner.end();
});

const json = async (response: Response) => (await response.json()) as Record<string, unknown>;

describe("descoberta", () => {
  it.each(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/api/mcp"])(
    "%s descreve o recurso",
    async (path) => {
      const response = await raw("GET", path);
      expect(response.status).toBe(200);
      const body = await json(response);

      expect(body.resource).toBe(RESOURCE);
      expect(body.authorization_servers).toEqual([ISSUER]);
      expect(body.scopes_supported).toEqual(["mcp:read", "mcp:write", "mcp:delete"]);
      // Vazio, o campo confundiria aplicativo que só olha se ele existe (A5).
      expect(body).not.toHaveProperty("dpop_signing_alg_values_supported");
    },
  );

  it.each([
    "/.well-known/oauth-authorization-server/api/auth",
    "/api/auth/.well-known/oauth-authorization-server",
  ])("%s descreve o servidor de autorização", async (path) => {
    const response = await raw("GET", path);
    expect(response.status).toBe(200);
    const body = await json(response);

    expect(body.issuer).toBe(ISSUER);
    expect(body.client_id_metadata_document_supported).toBe(true);
    expect(body.code_challenge_methods_supported).toEqual(["S256"]);
    expect(body.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
    expect(body.token_endpoint_auth_methods_supported).toEqual(["none", "private_key_jwt"]);
    expect(body.authorization_response_iss_parameter_supported).toBe(true);
    expect(body.scopes_supported).toEqual(expect.arrayContaining(["mcp:read", "offline_access"]));
    expect(body).not.toHaveProperty("dpop_signing_alg_values_supported");
    expect(body).not.toHaveProperty("registration_endpoint");
  });

  it("publica só a parte pública das chaves", async () => {
    const response = await raw("GET", "/api/auth/jwks");
    expect(response.status).toBe(200);
    const { keys } = (await response.json()) as { keys: Record<string, unknown>[] };
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(key).not.toHaveProperty("d");
  });
});

describe("authorize", () => {
  it("sem sessão vai ao login; com sessão, sempre à tela", async () => {
    const request = authorizeRequest(CLAUDE);
    const anonymous = await openAuthorize(request);
    expect(anonymous.headers.get("location")).toContain("/login?");

    const signed = await openAuthorize(request, world.person.cookie);
    expect(signed.headers.get("location")).toContain("/autorizar-assistente?");
  });

  it("o login recebe o pedido em `next`, sem assinatura, `prompt` nem `max_age`", async () => {
    const request = authorizeRequest(CLAUDE, { prompt: "login", max_age: "0" });
    const response = await openAuthorize(request);

    const location = new URL(response.headers.get("location") ?? "", APP_ORIGIN);
    expect(location.pathname).toBe("/login");
    expect([...location.searchParams.keys()]).toEqual(["next"]);
    const next = new URL(location.searchParams.get("next") ?? "", APP_ORIGIN);
    expect(next.pathname).toBe("/api/auth/oauth2/authorize");
    expect(next.searchParams.get("client_id")).toBe(CLAUDE);
    expect(next.searchParams.get("state")).toBe(request.query.get("state"));
    for (const dropped of ["prompt", "max_age", "sig", "exp"]) {
      expect(next.searchParams.has(dropped)).toBe(false);
    }

    // Depois de entrar, o mesmo pedido leva à tela.
    const signed = await openAuthorize(
      { ...request, query: next.searchParams },
      world.person.cookie,
    );
    expect(signed.headers.get("location")).toContain("/autorizar-assistente?");
  });

  it("quem já autorizou vê a tela de novo: não há aprovação silenciosa", async () => {
    await connect(CLAUDE, world.person.cookie, { tenantId: world.tenant.id });
    const again = await openAuthorize(authorizeRequest(CLAUDE), world.person.cookie);
    const location = again.headers.get("location") ?? "";

    expect(location).toContain("/autorizar-assistente?");
    expect(new URL(location, APP_ORIGIN).searchParams.has("code")).toBe(false);
  });

  it.each<[string, Record<string, string | null>]>([
    ["aplicativo fora da lista", { client_id: "https://malicioso.example/client.json" }],
    ["origem parecida", { client_id: "https://claude.ai.malicioso.example/x" }],
    ["http na origem permitida", { client_id: "http://claude.ai/oauth/x" }],
    ["credencial no endereço", { client_id: "https://claude.ai@malicioso.example/x" }],
    ["aplicativo por id, com o registro desligado", { client_id: randomUUID() }],
    ["sem aplicativo", { client_id: null }],
    ["sem escopo", { scope: null }],
    ["sem recurso", { resource: null }],
    ["outro recurso", { resource: "https://outro.example/api/mcp" }],
  ])("%s: 400, sem redirecionar nem buscar", async (_name, changes) => {
    fetched.length = 0;
    const response = await openAuthorize(authorizeRequest(CLAUDE, changes), world.person.cookie);

    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
    expect(fetched).toEqual([]);
  });

  it.each(["client_id", "resource", "redirect_uri", "scope"])(
    "parâmetro repetido (%s): 400",
    async (name) => {
      const request = authorizeRequest(CLAUDE);
      request.query.append(name, request.query.get(name) ?? "");
      const response = await openAuthorize(request, world.person.cookie);
      expect(response.status).toBe(400);
    },
  );

  it("retorno que o documento não declara não leva a lugar nenhum fora do app", async () => {
    const response = await openAuthorize(
      authorizeRequest(CLAUDE, { redirect_uri: "https://malicioso.example/volta" }),
      world.person.cookie,
    );
    expect(response.headers.get("location") ?? "").not.toMatch(/^https:\/\/malicioso/);
  });

  it("documento que declara retorno em outro site é recusado", async () => {
    const clientId = "https://claude.ai/oauth/retorno-de-fora";
    documents[clientId] = {
      ...documents[CLAUDE],
      client_id: clientId,
      redirect_uris: ["https://malicioso.example/volta"],
    };
    const response = await openAuthorize(authorizeRequest(clientId), world.person.cookie);

    expect(response.headers.get("location") ?? "").not.toMatch(/autorizar-assistente|malicioso/);
    const rows = await owner`select 1 from oauth_client where client_id = ${clientId}`;
    expect(rows).toHaveLength(0);
  });

  it("sem PKCE não há código", async () => {
    const response = await openAuthorize(
      authorizeRequest(CLAUDE, { code_challenge: null, code_challenge_method: null }),
      world.person.cookie,
    );
    expect(response.headers.get("location") ?? "").not.toContain("/autorizar-assistente");
  });

  it("aplicativo de linha de comando volta ao loopback, em qualquer porta", async () => {
    const request = authorizeRequest(CLAUDE_CODE, { redirect_uri: "http://localhost:53124/callback" });
    const { url, code } = await approve(request, world.person.cookie, { tenantId: world.tenant.id });
    expect(url.startsWith("http://localhost:53124/callback?")).toBe(true);
    expect((await exchange(request, code)).status).toBe(200);
  });
});

describe("o botão", () => {
  it("autoriza e a conexão espera o aplicativo", async () => {
    const { person, tenant } = await assistantWorld(owner);
    const request = authorizeRequest(CLAUDE);
    const { url, code } = await approve(request, person.cookie, { tenantId: tenant.id });

    expect(new URL(url).searchParams.get("iss")).toBe(ISSUER);
    expect(new URL(url).searchParams.get("state")).toBe(request.query.get("state"));
    const [pending] = await connectionsOf(owner, person.id);
    expect(pending).toMatchObject({
      status: "pending",
      tenant_id: tenant.id,
      client_id: CLAUDE,
      app_name: "Claude",
      app_origin: "https://claude.ai",
    });

    const response = await exchange(request, code);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect((await connectionById(owner, pending.id))?.status).toBe("active");
  });

  it("recusar devolve access_denied e não cria conexão", async () => {
    const { person } = await assistantWorld(owner);
    const signed = await signedRequest(authorizeRequest(CLAUDE), person.cookie);
    const response = await answer(signed, person.cookie, { accept: false });
    expect(response.status).toBe(200);

    const { url } = (await response.json()) as { url: string };
    expect(new URL(url).searchParams.get("error")).toBe("access_denied");
    expect(new URL(url).searchParams.has("code")).toBe(false);
    expect(await connectionsOf(owner, person.id)).toEqual([]);
  });

  it("sem sessão 401; de outra origem 403", async () => {
    const signed = await signedRequest(authorizeRequest(CLAUDE), world.person.cookie);
    const choices = { tenantId: world.tenant.id };

    expect((await answer(signed, undefined, choices)).status).toBe(401);
    expect(
      (await answer(signed, world.person.cookie, choices, "https://malicioso.example")).status,
    ).toBe(403);
  });

  it("pedido adulterado, sem assinatura ou vencido: 400", async () => {
    const signed = await signedRequest(authorizeRequest(CLAUDE), world.person.cookie);
    const choices = { tenantId: world.tenant.id };
    const tampered = signed.replace("mcp%3Aread", "mcp%3Adelete");
    expect(tampered).not.toBe(signed);
    const params = new URLSearchParams(signed);
    params.delete("sig");

    expect((await answer(tampered, world.person.cookie, choices)).status).toBe(400);
    expect((await answer(params.toString(), world.person.cookie, choices)).status).toBe(400);

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60 * 60_000 });
    try {
      expect((await answer(signed, world.person.cookie, choices)).status).toBe(400);
    } finally {
      vi.useRealTimers();
    }
  });

  it("termo de outra versão: 409", async () => {
    const signed = await signedRequest(authorizeRequest(CLAUDE), world.person.cookie);
    const response = await answer(signed, world.person.cookie, {
      tenantId: world.tenant.id,
      termsVersion: "2020-01",
    });
    expect(response.status).toBe(409);
    expect((await json(response)).code).toBe("TERMS_OUTDATED");
  });

  it("a plataforma não se conecta só pelo papel: faltam o 2FA e o interruptor", async () => {
    await owner`update "user" set role = 'platform_owner' where id = ${world.person.id}`;
    try {
      const signed = await signedRequest(authorizeRequest(CLAUDE), world.person.cookie);
      const response = await answer(signed, world.person.cookie, {
        scope: "platform",
        tenantId: undefined,
      });
      expect(response.status).toBe(403);
    } finally {
      await owner`update "user" set role = 'user' where id = ${world.person.id}`;
    }
  });

  describe("quem pode, em qual organização", () => {
    const refusal = async (cookie: string, tenantId: string) => {
      const signed = await signedRequest(authorizeRequest(CLAUDE), cookie);
      const response = await answer(signed, cookie, { tenantId });
      return { status: response.status, body: await json(response) };
    };

    it("não membro, sem permissão, desligado e sem o recurso no plano: a mesma recusa", async () => {
      const { person, tenant } = await assistantWorld(owner);
      const stranger = await createUser(owner);
      const role = await createRole(person, "sem-assistente", ["customer:read"]);
      const [{ role: slug }] = await owner<{ role: string }[]>`
        select role from organization_role where id = ${role.id}
      `;
      const { person: limited } = await memberOf(owner, tenant.id, slug);

      const notMember = await refusal(stranger.cookie, tenant.id);
      const unknown = await refusal(stranger.cookie, randomUUID());
      const noPermission = await refusal(limited.cookie, tenant.id);
      await enableAssistants(owner, tenant.id, { enabled: false });
      const disabled = await refusal(person.cookie, tenant.id);
      await enableAssistants(owner, tenant.id);
      await givePlan(owner, tenant.id, { features: [] });
      const noFeature = await refusal(person.cookie, tenant.id);

      expect(notMember.status).toBe(403);
      for (const other of [unknown, noPermission, disabled, noFeature]) {
        expect(other).toEqual(notMember);
      }
      expect(await connectionsOf(owner, person.id)).toEqual([]);
    });

    it("vale a organização escolhida, não a que está aberta", async () => {
      const first = await assistantWorld(owner, "Primeira");
      const second = await assistantWorld(owner, "Segunda");
      // A pessoa da primeira entra na segunda, que passa a ser a ativa da sessão dela.
      await owner`
        insert into member (organization_id, user_id, role)
        values (${second.tenant.id}, ${first.person.id}, 'member')
      `;
      await call("POST", "/api/tenant/active", {
        cookie: first.person.cookie,
        body: { tenantId: second.tenant.id },
      });

      const { tokens } = await connect(CLAUDE, first.person.cookie, { tenantId: first.tenant.id });
      expect(claimsOf(tokens.access_token).tenant).toBe(first.tenant.id);
    });

    it("organização suspensa ou só leitura não autoriza", async () => {
      const { person, tenant } = await assistantWorld(owner);
      await owner`update organization set access_mode = 'read_only' where id = ${tenant.id}`;
      expect((await refusal(person.cookie, tenant.id)).body.code).toBe("TENANT_READ_ONLY");
      await owner`
        update organization set access_mode = 'full', status = 'suspended' where id = ${tenant.id}
      `;
      expect((await refusal(person.cookie, tenant.id)).status).toBe(403);
    });

    it("telefone liberado na organização aberta não vale para a escolhida", async () => {
      const [open, chosen] = [await assistantWorld(owner), await assistantWorld(owner)];
      const { person } = await memberOf(owner, chosen.tenant.id);
      await addMember(owner, open.tenant.id, person, "member");
      await vouchPhone(owner, person.id, open.tenant.id);
      await call("POST", "/api/tenant/active", {
        cookie: person.cookie,
        body: { tenantId: open.tenant.id },
      });
      vi.stubEnv("PHONE_VERIFICATION_REQUIRED", "true");
      resetEnvForTests();
      try {
        expect(await refusal(person.cookie, chosen.tenant.id)).toMatchObject({
          status: 403,
          body: { code: "PHONE_UNVERIFIED" },
        });
        expect(await connectionsOf(owner, person.id)).toEqual([]);
        await connect(CLAUDE, person.cookie, { tenantId: open.tenant.id });
      } finally {
        vi.unstubAllEnvs();
        resetEnvForTests();
      }
    });

    it("organização que exige 2FA não aceita quem não tem", async () => {
      const { person, tenant } = await assistantWorld(owner);
      await owner`
        update organization set settings = coalesce(settings, '{}'::jsonb) || '{"require_2fa": true}'
        where id = ${tenant.id}
      `;
      expect(await refusal(person.cookie, tenant.id)).toMatchObject({
        status: 403,
        body: { code: "TENANT_2FA_REQUIRED" },
      });
    });
  });

  describe("teto da organização", () => {
    it.each<[string, Parameters<typeof enableAssistants>[2], Record<string, unknown>]>([
      ["edição", {}, { writeEnabled: true }],
      ["exclusão", { write: true }, { deleteEnabled: true }],
      ["área fora do teto", {}, { sets: ["organizacao"] }],
      ["área com dado pessoal e o interruptor desligado", { sets: ["clientes"] }, { sets: ["clientes"] }],
    ])("%s acima do teto é recusada, não aparada", async (_name, ceiling, choices) => {
      const { person, tenant } = await assistantWorld(owner);
      await enableAssistants(owner, tenant.id, ceiling);
      const signed = await signedRequest(authorizeRequest(CLAUDE), person.cookie);
      const response = await answer(signed, person.cookie, { tenantId: tenant.id, ...choices });

      expect(response.status).toBe(403);
      expect((await json(response)).code).toBe("ASSISTANT_ABOVE_CEILING");
      expect(await connectionsOf(owner, person.id)).toEqual([]);
    });

    it("dentro do teto, grava o que a pessoa marcou", async () => {
      const { person, tenant } = await assistantWorld(owner);
      await enableAssistants(owner, tenant.id, {
        write: true,
        delete: true,
        sets: ["clientes", "organizacao"],
        personalData: true,
      });
      const { connectionId } = await connect(CLAUDE, person.cookie, {
        tenantId: tenant.id,
        writeEnabled: true,
        sets: ["clientes"],
      });
      expect(await connectionById(owner, connectionId)).toMatchObject({
        write_enabled: true,
        delete_enabled: false,
        sets: ["clientes"],
      });
    });

    it("área desconhecida nem passa da validação", async () => {
      const signed = await signedRequest(authorizeRequest(CLAUDE), world.person.cookie);
      const response = await answer(signed, world.person.cookie, {
        tenantId: world.tenant.id,
        sets: ["plataforma"],
      });
      expect(response.status).toBe(400);
    });
  });
});

describe("rotas do provedor que ninguém chama por fora", () => {
  let world: World;
  beforeAll(async () => {
    world = await assistantWorld(owner);
    await owner`
      update "user" set role = 'platform_owner', two_factor_enabled = true
      where id = ${world.person.id}
    `;
  });

  const CLOSED: [method: "GET" | "POST", path: string][] = [
    ["GET", "/token"],
    ["POST", "/oauth2/continue"],
    ["POST", "/oauth2/consent"],
    ["POST", "/oauth2/introspect"],
    ["GET", "/oauth2/userinfo"],
    ["POST", "/oauth2/userinfo"],
    ["GET", "/oauth2/end-session"],
    ["POST", "/oauth2/end-session"],
    ["POST", "/oauth2/end-session/confirm"],
    ["POST", "/oauth2/register"],
    ["POST", "/oauth2/create-client"],
    ["GET", "/oauth2/get-client"],
    ["GET", "/oauth2/get-clients"],
    ["GET", "/oauth2/public-client"],
    ["POST", "/oauth2/public-client-prelogin"],
    ["POST", "/oauth2/update-client"],
    ["POST", "/oauth2/client/rotate-secret"],
    ["POST", "/oauth2/client/rotate-keys"],
    ["POST", "/oauth2/delete-client"],
    ["GET", "/oauth2/get-consent"],
    ["GET", "/oauth2/get-consents"],
    ["POST", "/oauth2/update-consent"],
    ["POST", "/oauth2/delete-consent"],
    ["POST", "/admin/oauth2/create-client"],
    ["GET", "/admin/oauth2/resources"],
    ["POST", "/admin/oauth2/resources"],
    ["POST", "/oauth2/authorize"],
    ["GET", "/oauth2/token"],
    ["GET", "/oauth2/rota-que-nao-existe"],
  ];

  it.each(CLOSED)("%s %s: 404, com sessão de proprietário da plataforma", async (method, path) => {
    const body = method === "POST" ? { accept: true, postLogin: true } : undefined;
    const response = await call(method, `/api/auth${path}`, { cookie: world.person.cookie, body });
    expect(response.status).toBe(404);
  });

  it.each(["/api/auth/oauth2/consent/", "/api/auth//oauth2/consent", "/api/auth/OAUTH2/consent"])(
    "variante de caminho não reabre %s",
    async (path) => {
      const signed = await signedRequest(authorizeRequest(CLAUDE), world.person.cookie);
      const response = await call("POST", path, {
        cookie: world.person.cookie,
        body: { accept: true, oauth_query: signed },
      });
      expect(response.ok).toBe(false);
      expect(await response.text()).not.toContain("code=");
    },
  );
});

describe("troca do código", () => {
  // Pessoa própria: o `authorize` tem limite de 30 por minuto por pessoa.
  let world: World;
  beforeAll(async () => {
    world = await assistantWorld(owner);
  });

  it("o token diz quem, onde e por qual conexão, e nada além", async () => {
    const { tokens, connectionId } = await connect(CLAUDE, world.person.cookie, {
      tenantId: world.tenant.id,
    });
    const claims = claimsOf(tokens.access_token);

    expect(claims).toMatchObject({
      iss: ISSUER,
      aud: RESOURCE,
      sub: world.person.id,
      azp: CLAUDE,
      tenant: world.tenant.id,
      conn: connectionId,
    });
    expect((claims.exp as number) - (claims.iat as number)).toBe(3600);
    expect(JSON.stringify(claims)).not.toContain(world.person.email);
    expect(tokens.token_type).toBe("Bearer");
  });

  it("PKCE errado, código usado de novo e código de outro aplicativo não valem", async () => {
    const choices = { tenantId: world.tenant.id };
    const wrongVerifier = authorizeRequest(CLAUDE);
    const first = await approve(wrongVerifier, world.person.cookie, choices);
    expect(
      (await exchange({ ...wrongVerifier, verifier: "x".repeat(43) }, first.code)).status,
    ).toBeGreaterThanOrEqual(400);

    const request = authorizeRequest(CLAUDE);
    const { code } = await approve(request, world.person.cookie, choices);
    expect((await exchange({ ...request, clientId: CLAUDE_CODE }, code)).status).toBeGreaterThanOrEqual(400);

    const once = authorizeRequest(CLAUDE);
    const good = await approve(once, world.person.cookie, choices);
    const token = String((await json(await exchange(once, good.code))).access_token);
    expect((await mcp(token)).status).toBe(200);
    // O código que voltou é sinal de cópia: cai também o que ele já tinha emitido.
    expect((await exchange(once, good.code)).status).toBe(400);
    expect((await mcp(token)).status).toBe(401);
  });

  it("autorização de mais de 10 minutos não ativa, e não sobra refresh", async () => {
    const { person, tenant } = await assistantWorld(owner);
    const request = authorizeRequest(CLAUDE);
    const { code } = await approve(request, person.cookie, { tenantId: tenant.id });
    const [pending] = await connectionsOf(owner, person.id);
    await owner.begin(async (tx) => {
      await tx`select set_config('app.bypass_tenant', 'on', true)`;
      await tx`
        update mcp_connection set created_at = now() - interval '11 minutes' where id = ${pending.id}
      `;
    });

    const response = await exchange(request, code);
    expect(response.status).toBe(400);
    expect((await json(response)).error).toBe("invalid_grant");
    expect((await connectionById(owner, pending.id))?.status).toBe("pending");
    const rows = await owner`select 1 from oauth_refresh_token where reference_id = ${pending.id}`;
    expect(rows).toHaveLength(0);
  });

  it("client_credentials não existe", async () => {
    const response = await form("/api/auth/oauth2/token", {
      grant_type: "client_credentials",
      client_id: CLAUDE,
      resource: RESOURCE,
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  it("só formulário, sem campo repetido", async () => {
    const asJson = await raw("POST", "/api/auth/oauth2/token", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ grant_type: "refresh_token", refresh_token: "x", client_id: CLAUDE }),
    });
    expect(asJson.status).toBe(400);
    expect((await json(asJson)).error).toBe("invalid_request");

    const repeated = await raw("POST", "/api/auth/oauth2/token", {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=refresh_token&refresh_token=a&refresh_token=b&client_id=x",
    });
    expect(repeated.status).toBe(400);
  });

  it("o cookie de quem chama não chega à biblioteca nem volta", async () => {
    const request = authorizeRequest(CLAUDE);
    const { code } = await approve(request, world.person.cookie, { tenantId: world.tenant.id });
    const response = await form(
      "/api/auth/oauth2/token",
      {
        grant_type: "authorization_code",
        code,
        code_verifier: request.verifier,
        redirect_uri: request.redirect,
        client_id: CLAUDE,
        resource: RESOURCE,
      },
      { Cookie: world.person.cookie },
    );
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([]);
  });
});

describe("ChatGPT: private_key_jwt", () => {
  it("conecta e renova com a própria chave", async () => {
    const { person, tenant } = await assistantWorld(owner);
    const { tokens } = await connect(CHATGPT, person.cookie, { tenantId: tenant.id });
    const renewed = await renew(CHATGPT, tokens.refresh_token, await assertion());
    expect(renewed.status, await renewed.clone().text()).toBe(200);
  });

  it("sem a assinatura, com outra audiência ou com o mesmo jti: recusado", async () => {
    const { person, tenant } = await assistantWorld(owner);
    const attempt = async (extra: Record<string, string>) => {
      const request = authorizeRequest(CHATGPT);
      const { code } = await approve(request, person.cookie, { tenantId: tenant.id });
      return (await exchange(request, code, extra)).status;
    };

    expect(await attempt({})).toBeGreaterThanOrEqual(400);
    expect(
      await attempt(await assertion(CHATGPT, { aud: "https://outro.example/token" })),
    ).toBeGreaterThanOrEqual(400);

    const jti = randomUUID();
    expect(await attempt(await assertion(CHATGPT, { jti }))).toBe(200);
    expect(await attempt(await assertion(CHATGPT, { jti }))).toBeGreaterThanOrEqual(400);
  });
});

describe("registro dinâmico restrito (hipótese do Grok)", () => {
  const registered: string[] = [];
  const register = (body: unknown) =>
    raw("POST", "/api/auth/oauth2/register", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  beforeEach(() => {
    vi.stubEnv("MCP_DCR_ORIGINS", "https://grok.com");
    resetEnvForTests();
    resetAuthForTests();
    return () => {
      vi.unstubAllEnvs();
      resetEnvForTests();
      resetAuthForTests();
    };
  });

  afterAll(() => dropClients(owner, registered));

  it("aceita só retorno https de origem da lista, como cliente público", async () => {
    const metadata = await json(await raw("GET", "/.well-known/oauth-authorization-server/api/auth"));
    expect(metadata.registration_endpoint).toBe(`${ISSUER}/oauth2/register`);

    for (const redirect_uris of [
      [],
      ["https://malicioso.example/volta"],
      ["https://grok.com/volta", "https://malicioso.example/volta"],
      ["http://grok.com/volta"],
      ["https://grok.com.malicioso.example/volta"],
      "https://grok.com/volta",
    ]) {
      expect((await register({ client_name: "Grok", redirect_uris })).status).toBe(400);
    }

    const response = await register({
      client_name: "Grok",
      redirect_uris: ["https://grok.com/volta"],
      token_endpoint_auth_method: "client_secret_basic",
      skip_consent: true,
      scope: "mcp:read offline_access",
    });
    expect(response.status, await response.clone().text()).toBe(201);
    const client = await json(response);
    registered.push(client.client_id as string);
    expect(client.token_endpoint_auth_method).toBe("none");
    expect(client).not.toHaveProperty("client_secret");
  });

  it("o cliente registrado passa pela mesma tela e conecta", async () => {
    const { person, tenant } = await assistantWorld(owner);
    const redirect = "https://grok.com/volta";
    const client = await json(await register({ client_name: "Grok", redirect_uris: [redirect] }));
    const clientId = client.client_id as string;
    registered.push(clientId);

    const request = authorizeRequest(clientId, { redirect_uri: redirect });
    const { code } = await approve(request, person.cookie, { tenantId: tenant.id });
    expect((await exchange(request, code)).status).toBe(200);
    const [connection] = await connectionsOf(owner, person.id);
    expect(connection).toMatchObject({ app_origin: "https://grok.com", app_name: "Grok" });
  });
});
