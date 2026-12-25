import { Check, Copy } from "lucide-react";
import { type ComponentProps, isValidElement, memo, type ReactNode, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { Link } from "react-router";
import remarkGfm from "remark-gfm";

/**
 * Único lugar que desenha markdown vindo da IA (C26/PC11). O texto pode carregar instrução injetada
 * por terceiros: sem HTML, sem imagem (nenhum pedido de rede) e sem link clicável para fora, porque
 * qualquer um dos três serve para levar dado embora.
 */

const APP_AREA = /^\/(app|admin|portal)(\/|$)/;
const DISGUISED = /[\\\s\p{Cc}\p{Cf}]/u;
/** `?` e `#` que sobraram codificados, e `..`: o roteador resolveria outro caminho, fora da área conferida. */
const DETOUR = /[?#]|(^|\/)\.\.?(\/|$)/;

/** O endereço, se for uma tela do próprio app; senão `null`. */
export function internalPath(href: string): string | null {
  if (!href.startsWith("/") || DISGUISED.test(href)) return null;

  let path: string;
  try {
    // O markdown entrega `\` e controle já codificados: a conferência é sobre o decodificado.
    path = decodeURIComponent(href.split(/[?#]/)[0] ?? "");
  } catch {
    return null;
  }
  if (DISGUISED.test(path) || DETOUR.test(path)) return null;

  return APP_AREA.test(path) ? href : null;
}

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : "";
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const Icon = copied ? Check : Copy;

  return (
    <button
      type="button"
      aria-label={copied ? "Copiado" : label}
      title={copied ? "Copiado" : label}
      onClick={() =>
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2_000);
        })
      }
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md align-middle text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Icon className="size-3.5" aria-hidden />
    </button>
  );
}

/** Endereço externo inteiro à vista: mostrar só o host esconderia a query. */
function Address({ href, children }: { href: string; children?: ReactNode }) {
  return (
    <span>
      {children}
      <span className="break-all rounded bg-muted px-1 font-mono text-[0.85em]">{href}</span>
      <CopyButton value={href} label="Copiar endereço" />
    </span>
  );
}

function Anchor({ href, children }: ComponentProps<"a">) {
  // Âncora de nota de rodapé: não há para onde ir.
  if (!href || href.startsWith("#")) return <>{children}</>;

  const to = internalPath(href);
  if (to) {
    return (
      <Link to={to} className="font-medium text-primary underline underline-offset-2">
        {children}
      </Link>
    );
  }

  const text = textOf(children);
  const isTheAddress = [text, `mailto:${text}`, `http://${text}`].includes(href);

  return <Address href={href}>{isTheAddress ? null : <>{children} </>}</Address>;
}

const components: Components = {
  a: ({ href, children }) => <Anchor href={href}>{children}</Anchor>,
  img: ({ alt, src }) =>
    typeof src === "string" && src ? <Address href={src}>{alt ? `${alt} ` : null}</Address> : alt,
  pre: ({ children }) => (
    <div className="relative">
      <pre className="overflow-x-auto rounded-lg bg-muted p-3 pr-10 font-mono text-xs">{children}</pre>
      <span className="absolute top-1.5 right-1.5">
        <CopyButton value={textOf(children)} label="Copiar código" />
      </span>
    </div>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:bg-muted [&_th]:px-2 [&_th]:py-1">
        {children}
      </table>
    </div>
  ),
};

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="space-y-3 break-words leading-relaxed [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={components}
        // Quem decide o que é clicável é `Anchor`; o filtro padrão apagaria o endereço que se quer mostrar.
        urlTransform={(url) => url}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
