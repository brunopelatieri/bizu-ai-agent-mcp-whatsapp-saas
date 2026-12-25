const DEFAULT_PATH = "/app";

/**
 * Destino do `?next=` depois do login. Só aceita caminho interno: `//site.com`,
 * `/\site.com` e `/<tab>/site.com` são lidos pelo navegador como outro domínio.
 */
/**
 * O pedido de um aplicativo de assistente é do servidor, não uma tela: quem volta a ele depois de entrar
 * carrega a página inteira. Só este endereço, para `?next=` não virar atalho a outro `GET` da API.
 */
export const needsPageLoad = (path: string) => path.startsWith("/api/auth/oauth2/authorize?");

export function safeNextPath(next: string | null | undefined) {
  if (!next?.startsWith("/")) return DEFAULT_PATH;
  if (next.startsWith("//") || /[\s\\]/.test(next)) return DEFAULT_PATH;
  return next;
}
