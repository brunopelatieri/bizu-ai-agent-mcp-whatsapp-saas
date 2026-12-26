import type { Context } from "hono";
import { getEnv } from "@/lib/env";
import type { AsPerson } from "@/lib/tools/approval";

/** O que segue do pedido da pessoa. `Authorization` nunca: quem vale é o cookie da sessão. */
const FORWARDED = ["Cookie", "X-Forwarded-For"];

/**
 * A API em processo com a sessão de quem fez **este** pedido, sem principal: permissão, `read_only`,
 * limite e auditoria são os da rota, como se a pessoa a chamasse na tela. Só para o clique que aprova.
 */
export const asPerson =
  (c: Context): AsPerson =>
  async (request) => {
    // A API importa os módulos que importam este arquivo.
    const { api } = await import("@/api/app");
    for (const name of FORWARDED) {
      const value = c.req.header(name);
      if (value) request.headers.set(name, value);
    }
    request.headers.set("Origin", new URL(getEnv().APP_URL).origin);
    // Com o mesmo `env`, o limite por cliente conta para o IP da pessoa.
    return api.fetch(request, c.env);
  };
