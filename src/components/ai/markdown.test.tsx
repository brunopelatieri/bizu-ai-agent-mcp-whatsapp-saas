import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { internalPath, Markdown } from "@/components/ai/markdown";

const render = (text: string) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <Markdown text={text} />
    </MemoryRouter>,
  );

const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);

describe("markdown da resposta da IA", () => {
  it("não desenha imagem: o texto alternativo e o endereço inteiro viram texto, nunca atributo", () => {
    const html = render("![segredo](https://evil.com/p.png?d=123)");

    expect(html).toContain("segredo");
    expect(html).toContain(">https://evil.com/p.png?d=123<");
    expect(html).not.toMatch(/<img|<link|src=|href=/);
  });

  it("imagem por referência e imagem dentro de link também não são pedidas", () => {
    const html = render("[![a](https://evil.com/i.png)](https://evil.com/x)\n\n![b][r]\n\n[r]: https://evil.com/r.png");

    expect(html).not.toMatch(/<img|<a[\s>]|src=/);
  });

  it("HTML vira texto", () => {
    const html = render(
      'antes <img src=x onerror="alert(1)"> depois\n\n<script>alert(2)</script>\n\n<a href="https://evil.com">x</a>',
    );

    expect(html).not.toMatch(/<img|<script|<a[\s>]/);
    expect(html).toContain("&lt;script&gt;");
  });

  it("link externo vira texto com o endereço inteiro e botão de copiar", () => {
    const html = render("[clique](https://evil.com/a?dado=segredo#f)");

    expect(hrefs(html)).toEqual([]);
    expect(html).toContain("clique");
    expect(html).toContain("https://evil.com/a?dado=segredo#f");
    expect(html).toContain('aria-label="Copiar endereço"');
  });

  it("link de referência e autolink externos não são clicáveis", () => {
    const html = render(
      "[um][r] <https://evil.com/auto> https://evil.com/solto www.evil.com eu@evil.com\n\n[r]: https://evil.com/ref",
    );

    expect(hrefs(html)).toEqual([]);
    expect(html).toContain("https://evil.com/ref");
    expect(html).toContain("https://evil.com/auto");
    expect(html).toContain("http://www.evil.com");
    expect(html).toContain("mailto:eu@evil.com");
  });

  it.each([
    "//evil.com",
    "/\\evil.com",
    "/%5Cevil.com",
    "/%2F%2Fevil.com",
    "/app/%09x",
    "/app/%E2%80%8Bx",
    "/app/../login",
    "/app/%2e%2e/login",
    "/login",
    "/api/me",
    "app/clientes",
    "javascript:alert(1)",
    "data:text/html,oi",
    "mailto:a@evil.com",
    "https://evil.com",
  ])("não torna clicável %s", (address) => {
    expect(hrefs(render(`[x](${address})`))).toEqual([]);
  });

  it("endereço com controle disfarçado é recusado", () => {
    expect(internalPath("/\t/evil.com")).toBeNull();
    expect(internalPath("/app/\u0000")).toBeNull();
  });

  it.each(["/app%3F/../../api/x", "/app%23/..//evil.com", "/app/../api/x", "/app/%2e%2e/api/x", "//evil.com", "/api/x"])(
    "caminho que sai das áreas do app não vira link: %s",
    (href) => {
      expect(internalPath(href)).toBeNull();
    },
  );

  it("link para uma tela do app é clicável", () => {
    expect(hrefs(render("[clientes](/app/clientes?q=a%20b) [início](/app)"))).toEqual([
      "/app/clientes?q=a%20b",
      "/app",
    ]);
  });

  it("desenha tabela e bloco de código, sem interpretar o que está dentro", () => {
    const html = render("| a | b |\n|---|---|\n| 1 | 2 |\n\n```html\n<script>x</script>\n```");

    expect(html).toContain("<table");
    expect(html).toContain("<pre");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('aria-label="Copiar código"');
  });
});
