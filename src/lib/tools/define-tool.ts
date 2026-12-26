import { z } from "zod";
import { allPermissions, type Permission } from "@/lib/auth/permissions";
import { assertPortable, toPortableSchema } from "@/lib/tools/portable-schema";
import { APPROVABLE_ROUTES, assertRoute, DELETE_OUTSIDE_DELETE } from "@/lib/tools/routes";
import { scopeOfSet, TOOL_CATEGORIES, TOOL_SCOPES, TOOL_SETS } from "@/lib/tools/sets";
import type {
  Confirmation,
  DeclaredRoute,
  DefinedTool,
  ToolAnnotations,
  ToolInput,
  ToolRoutes,
  ToolSpec,
} from "@/lib/tools/types";

/**
 * Define uma ferramenta. As invariantes falham **ao carregar**, antes de o servidor subir: é o que
 * impede uma ferramenta nova de alcançar o que não deve. Receita: `docs/context/receitas.md`.
 */

const NAME = /^[a-z][a-z0-9_]{2,63}$/;
/** O tenant e a pessoa são os do principal: o modelo não escolhe nenhum dos dois. */
const FORBIDDEN_FIELDS = ["tenant_id", "organization_id", "organizacao_id", "org", "user_id"];
const CONFIRMATION_FIELD = "confirmacao";

type AnySpec = ToolSpec<ToolInput, ToolRoutes>;

const must: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) throw new Error(message);
};

const isWriteRoute = ({ method }: DeclaredRoute) => method !== "GET";

function fieldNames(schema: unknown): string[] {
  if (Array.isArray(schema)) return schema.flatMap(fieldNames);
  if (typeof schema !== "object" || schema === null) return [];
  const { properties, items } = schema as { properties?: Record<string, unknown>; items?: unknown };
  return [
    ...Object.keys(properties ?? {}),
    ...Object.values(properties ?? {}).flatMap(fieldNames),
    ...fieldNames(items),
  ];
}

function assertIdentity(spec: AnySpec, permissions: readonly Permission[]) {
  must(NAME.test(spec.name), "nome fora do padrão verbo_recurso (3 a 64, minúsculas, números e _)");
  must(TOOL_SETS.includes(spec.set), `conjunto desconhecido: ${spec.set}`);
  must(TOOL_CATEGORIES.includes(spec.category), `categoria desconhecida: ${spec.category}`);
  must(TOOL_SCOPES.includes(spec.scope ?? "tenant"), `escopo desconhecido: ${spec.scope}`);
  must(spec.title.trim(), "falta o título");
  must(
    spec.description.length >= 20 && spec.description.length <= 350,
    `descrição de 20 a 350 caracteres (tem ${spec.description.length})`,
  );
  for (const permission of permissions) {
    must(allPermissions.includes(permission), `permissão desconhecida: ${permission}`);
  }
}

function assertScope(spec: AnySpec) {
  const scope = spec.scope ?? "tenant";
  must(scopeOfSet(spec.set) === scope, `o conjunto ${spec.set} não é do escopo ${scope}`);
  if (scope === "tenant") return;
  must(spec.category === "read", `no escopo ${scope} só existe consulta`);
  must(spec.permission === null, `no escopo ${scope} a permissão é null: quem decide é a rota`);
}

function assertRoutes(spec: AnySpec) {
  const routes = Object.values(spec.routes);
  must(routes.length > 0, "declare ao menos uma rota");
  for (const route of routes) assertRoute(route, spec.scope ?? "tenant");

  if (spec.category === "read" || spec.category === "delete") {
    must(!routes.some(isWriteRoute), `${spec.category} só declara rotas GET`);
    return;
  }
  must(routes.some(isWriteRoute), "categoria de escrita sem rota de escrita: é read");
  for (const { method, path } of routes) {
    must(
      method !== "DELETE" || Object.hasOwn(DELETE_OUTSIDE_DELETE, path),
      `DELETE ${path} não está em DELETE_OUTSIDE_DELETE`,
    );
  }
}

function assertPreview({ category, preview }: AnySpec, confirmation: Confirmation) {
  if (!preview) return;
  must(category === "write" && confirmation === "none", "preview só em write sem confirmação");
  const routes = Object.values(preview.routes);
  must(!routes.some(isWriteRoute), "preview só declara rotas GET");
  for (const route of routes) assertRoute(route, "tenant");
}

function assertConfirmation(spec: AnySpec, confirmation: Confirmation) {
  const isDelete = spec.category === "delete";
  if (isDelete) {
    must(confirmation === "human", 'delete exige confirmation "human"');
    must(spec.approval, "delete exige approval");
    const { route } = spec.approval;
    must(
      route.method === "DELETE" && APPROVABLE_ROUTES.includes(route.path),
      `a rota de approval (${route.method} ${route.path}) não está em APPROVABLE_ROUTES`,
    );
    assertRoute(route, "tenant");
    const { action, target } = spec.approval;
    must(action?.trim() && target?.type?.trim(), "approval sem a ação ou sem o tipo do alvo");
    must(Object.hasOwn(spec.routes, target.route), "approval.target.route não está em routes");
  } else {
    must(confirmation !== "human" && !spec.approval, '"human" e approval só existem em delete');
  }
  must(["none", "token", "human"].includes(confirmation), `confirmação desconhecida: ${confirmation}`);
  must(spec.category !== "read" || confirmation === "none", "read não tem confirmação");
  must(!spec.conditionalConfirmation || confirmation === "token", "conditionalConfirmation só com token");
  must(
    !spec.additive || (["write", "configure"].includes(spec.category) && confirmation === "none"),
    "additive só em write e configure sem confirmação",
  );

  const field = Object.hasOwn(spec.input, CONFIRMATION_FIELD) ? spec.input[CONFIRMATION_FIELD] : null;
  must(
    Boolean(field) === (confirmation === "token"),
    confirmation === "token"
      ? `falta o campo ${CONFIRMATION_FIELD}`
      : `o campo ${CONFIRMATION_FIELD} só existe com confirmation "token"`,
  );
  must(!field || field._zod.def.type === "optional", `o campo ${CONFIRMATION_FIELD} é opcional`);
}

function annotationsOf(spec: AnySpec): ToolAnnotations {
  const writes = Object.values(spec.routes).filter(isWriteRoute);
  return {
    readOnlyHint: spec.category === "read",
    destructiveHint: spec.category !== "read" && !spec.additive,
    openWorldHint: false,
    // `PUT` e `DELETE` são idempotentes por contrato nas rotas do Bizu.
    ...(writes.length > 0 && writes.every(({ method }) => method === "PUT" || method === "DELETE")
      ? { idempotentHint: true as const }
      : {}),
  };
}

function build(spec: AnySpec): DefinedTool {
  const permissions =
    spec.permission === null
      ? []
      : ((Array.isArray(spec.permission) ? spec.permission : [spec.permission]) as Permission[]);
  const confirmation = spec.confirmation ?? (spec.category === "delete" ? "human" : "none");

  assertIdentity(spec, permissions);
  assertScope(spec);
  assertRoutes(spec);
  assertConfirmation(spec, confirmation);
  assertPreview(spec, confirmation);
  must(!spec.external || spec.category === "read", "external só em read");
  const { hourlyLimit } = spec;
  must(hourlyLimit === undefined || spec.category !== "read", "read não tem hourlyLimit");
  must(
    hourlyLimit === undefined ||
      (Number.isInteger(hourlyLimit) && hourlyLimit >= 1 && hourlyLimit <= 1000),
    "hourlyLimit de 1 a 1000",
  );

  const inputSchema = z.strictObject(spec.input);
  assertPortable(inputSchema);
  const jsonSchema = toPortableSchema(inputSchema);
  const forbidden = fieldNames(jsonSchema).find((name) => FORBIDDEN_FIELDS.includes(name));
  must(!forbidden, `o campo ${forbidden} não existe: a organização e a pessoa são as do principal`);

  return Object.freeze({
    name: spec.name,
    title: spec.title,
    description: spec.description,
    set: spec.set,
    category: spec.category,
    scope: spec.scope ?? "tenant",
    permissions,
    confirmation,
    conditionalConfirmation: spec.conditionalConfirmation ?? false,
    external: spec.external ?? false,
    hourlyLimit: hourlyLimit ?? null,
    approval: spec.approval ?? null,
    preview: (spec.preview as DefinedTool["preview"]) ?? null,
    routes: Object.freeze(
      Object.fromEntries(
        Object.entries(spec.routes).map(([name, route]) => [
          name,
          Object.freeze({ ...route, params: Object.freeze({ ...route.params }) }),
        ]),
      ),
    ),
    inputSchema,
    jsonSchema,
    annotations: annotationsOf(spec),
    execute: spec.execute as DefinedTool["execute"],
  });
}

export function defineTool<F extends ToolInput, R extends ToolRoutes>(spec: ToolSpec<F, R>): DefinedTool {
  try {
    return build(spec as unknown as AnySpec);
  } catch (error) {
    throw new Error(`Ferramenta ${spec.name}: ${error instanceof Error ? error.message : "inválida"}`);
  }
}

/** Junta os conjuntos na ordem dada. Nome repetido não carrega. */
export function buildCatalog(...sets: readonly (readonly DefinedTool[])[]): readonly DefinedTool[] {
  const tools = sets.flat();
  const names = new Set<string>();
  for (const { name } of tools) {
    if (names.has(name)) throw new Error(`Ferramenta ${name}: nome repetido`);
    names.add(name);
  }
  return Object.freeze(tools);
}
