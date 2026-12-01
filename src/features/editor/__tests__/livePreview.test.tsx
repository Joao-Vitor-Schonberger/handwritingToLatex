import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMockIpcState } from "../../../shared/ipc";
import {
  MarkdownLiveEditor,
  type MarkdownLiveEditorHandle,
} from "../MarkdownLiveEditor";
import {
  resolveVaultAssetPath,
  sanitizeSvgMarkup,
} from "../extensions/livePreview";
import { installCodeMirrorJsdomPolyfills } from "./cmTestUtils";

describe("Live Preview extensions (KaTeX, SVG/Image embeds, Wikilinks, Autocomplete)", () => {
  beforeEach(() => {
    installCodeMirrorJsdomPolyfills();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    resetMockIpcState();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders inline and block KaTeX outside cursor and reveals raw LaTeX when cursor enters", () => {
    const doc = "Veja $x_1 + y_2$ aqui.\n\n$$\n\\frac{a}{b}\n$$\n\nFim.";
    const { container } = render(
      <MarkdownLiveEditor
        noteRelPath="Boas-Vindas.md"
        initialMarkdown={doc}
        showTouchToolbar={false}
      />,
    );

    // Cursor initially at 0 ("Veja"), both inline and block math should be rendered
    expect(container.querySelectorAll(".inkmd-math-inline").length).toBe(1);
    expect(container.querySelectorAll(".inkmd-math-block").length).toBe(1);
    expect(container.querySelectorAll(".katex").length).toBeGreaterThanOrEqual(2);

    // Pointer down on inline math widget focuses and reveals raw $x_1 + y_2$
    const inlineWidget = container.querySelector(".inkmd-math-inline")!;
    fireEvent.pointerDown(inlineWidget);

    expect(container.querySelectorAll(".inkmd-math-inline").length).toBe(0);
    expect(container.textContent).toContain("$x_1 + y_2$");
    // Block math should remain rendered
    expect(container.querySelectorAll(".inkmd-math-block").length).toBe(1);
  });

  it("ignores currency dollar signs, escaped \\$, and math inside fenced code blocks", () => {
    const doc = [
      "Custa $5 e $10 hoje.",
      "Escapado \\$x^2$ aqui.",
      "```md",
      "$nao_renderizar$",
      "```",
    ].join("\n");

    const { container } = render(
      <MarkdownLiveEditor
        noteRelPath="Teste.md"
        initialMarkdown={doc}
        showTouchToolbar={false}
      />,
    );

    expect(container.querySelectorAll(".inkmd-math-inline").length).toBe(0);
    expect(container.querySelectorAll(".inkmd-math-block").length).toBe(0);
  });

  it("renders inline sanitized SVG with currentColor and falls back to <img> when inline read fails", async () => {
    const readSvgContent = vi
      .fn<(src: string, rawTarget: string) => Promise<string | null>>()
      .mockResolvedValueOnce(
        '<svg viewBox="0 0 10 10" onload="alert(1)"><script>evil()</script><path d="M0 0 L10 10" stroke="currentColor"/></svg>',
      )
      .mockResolvedValueOnce(null);

    const doc = [
      "Intro",
      "",
      "![[assets/diagrama.svg|240]]",
      "",
      "![Fallback](assets/fallback.svg)",
      "",
      "![Foto](assets/foto.png)",
    ].join("\n");

    const { container } = render(
      <MarkdownLiveEditor
        noteRelPath="Calculo-I/Limites.md"
        initialMarkdown={doc}
        vaultRootPath="C:/Vault"
        readSvgContent={readSvgContent}
        showTouchToolbar={false}
      />,
    );

    await waitFor(() => {
      expect(container.querySelectorAll(".inkmd-embed-svg svg").length).toBe(1);
    });

    const inlineSvgWrapper = container.querySelector(
      ".inkmd-embed-svg",
    ) as HTMLElement;
    expect(inlineSvgWrapper.style.color).toBe("var(--ink-neutral)");
    expect(inlineSvgWrapper.style.maxWidth).toBe("240px");
    expect(inlineSvgWrapper.innerHTML).not.toContain("<script");
    expect(inlineSvgWrapper.innerHTML).not.toContain("onload");
    expect(inlineSvgWrapper.innerHTML).toContain("currentColor");

    // Second SVG fell back to <img>, plus PNG <img>
    const imgs = Array.from(container.querySelectorAll("img.inkmd-embed-img"));
    expect(imgs.length).toBe(2);
    expect(imgs[0].getAttribute("src")).toBe("C:/Vault/Calculo-I/assets/fallback.svg");
    expect(imgs[1].getAttribute("src")).toBe("C:/Vault/Calculo-I/assets/foto.png");
  });

  it("blocks parent-directory traversal in resolveVaultAssetPath and sanitizes SVG", () => {
    expect(
      resolveVaultAssetPath(
        "../../segredo.svg",
        "Calculo-I/Limites.md",
        "C:/Vault",
      ),
    ).toBeNull();
    expect(
      resolveVaultAssetPath(
        "assets/diag%201.svg",
        "Calculo-I/Limites.md",
        "C:/Vault",
      ),
    ).toBe("C:/Vault/Calculo-I/assets/diag 1.svg");

    const clean = sanitizeSvgMarkup(
      '<svg><script>x()</script><a href="javascript:alert(1)" onclick="bad()"><rect width="5" height="5"/></a></svg>',
    );
    expect(clean).toBeTruthy();
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("javascript:");
  });

  it("renders clickable [[wikilink]] pills with alias support and invokes onNavigateWikilink", () => {
    const onNavigateWikilink = vi.fn();
    const doc =
      "Veja [[Boas-Vindas]] e [[Calculo-I/Limites|Teorema do Confronto]].";

    const { container } = render(
      <MarkdownLiveEditor
        noteRelPath="Indice.md"
        initialMarkdown={doc}
        onNavigateWikilink={onNavigateWikilink}
        showTouchToolbar={false}
      />,
    );

    const pills = Array.from(
      container.querySelectorAll("button.inkmd-wikilink-pill"),
    );
    expect(pills.length).toBe(2);
    expect(pills[0].textContent).toBe("Boas-Vindas");
    expect(pills[1].textContent).toBe("Teorema do Confronto");

    fireEvent.click(pills[1]);
    expect(onNavigateWikilink).toHaveBeenCalledWith("Calculo-I/Limites");
  });

  it("supports [[ wikilink autocomplete without duplicating closing ]]", async () => {
    const editorRef = createRef<MarkdownLiveEditorHandle>();
    const onListWikilinkTargets = vi
      .fn<() => Promise<string[]>>()
      .mockResolvedValue(["Boas-Vindas", "Calculo-I/Limites"]);

    const { container } = render(
      <MarkdownLiveEditor
        ref={editorRef}
        noteRelPath="Indice.md"
        initialMarkdown=""
        onListWikilinkTargets={onListWikilinkTargets}
        showTouchToolbar={false}
      />,
    );

    // Simulate user typing [[Lim]] where closing brackets are already ahead
    act(() => {
      editorRef.current!.insertSnippetAtCursor("[[Lim]]", "inline");
    });

    // Place cursor right after "[[Lim" (before "]]") and trigger completion via CM content
    const cmContent = container.querySelector(".cm-content")!;
    expect(cmContent).toBeTruthy();

    // Verify completion source directly with a live EditorView state via typing
    // by inserting "[[Lim" at start of doc
    act(() => {
      editorRef.current!.insertSnippetAtCursor("\n[[Lim", "inline");
    });
    expect(editorRef.current!.getMarkdown()).toContain("[[Lim");

    // Directly test autocomplete source function for exact behavior with existing "]]"
    const { EditorState } = await import("@codemirror/state");
    const { EditorView } = await import("@codemirror/view");
    const { CompletionContext } = await import("@codemirror/autocomplete");
    const { createWikilinkCompletionSource } = await import(
      "../extensions/wikilinkAutocomplete"
    );

    const host = document.createElement("div");
    const view = new EditorView({
      state: EditorState.create({
        doc: "Veja [[Lim]]",
        selection: { anchor: "Veja [[Lim".length },
      }),
      parent: host,
    });

    const source = createWikilinkCompletionSource(onListWikilinkTargets);
    const ctx = new CompletionContext(view.state, "Veja [[Lim".length, true);
    const res = await source(ctx);
    expect(res).not.toBeNull();
    expect(res!.options.map((o) => o.label)).toEqual(["Calculo-I/Limites"]);

    const option = res!.options[0];
    const apply = option.apply as (
      v: typeof view,
      c: typeof option,
      from: number,
      to: number,
    ) => void;
    apply(view, option, res!.from, "Veja [[Lim".length);
    expect(view.state.doc.toString()).toBe("Veja [[Calculo-I/Limites]]");
    view.destroy();
  });

  it("renders multiple $$...$$ blocks on a single line separately without greedy spanning", () => {
    const { container } = render(
      <MarkdownLiveEditor
        noteRelPath="MultiBlock.md"
        initialMarkdown={"Linha 1\n$$a$$ + $$b$$"}
        showTouchToolbar={false}
      />,
    );

    const blocks = Array.from(container.querySelectorAll(".inkmd-math-block"));
    expect(blocks.length).toBe(2);
    expect(blocks[0].getAttribute("data-latex")).toBe("a");
    expect(blocks[1].getAttribute("data-latex")).toBe("b");
  });

  it("renders valid inline $b$ math after `$a` inline code on the same line", () => {
    const { container } = render(
      <MarkdownLiveEditor
        noteRelPath="CodeBeforeMath.md"
        initialMarkdown={"Veja `$a` e $b$ agora."}
        showTouchToolbar={false}
      />,
    );

    const inlineMaths = Array.from(
      container.querySelectorAll(".inkmd-math-inline"),
    );
    expect(inlineMaths.length).toBe(1);
    expect(inlineMaths[0].getAttribute("data-latex")).toBe("b");
  });

  it("strips style/animation SVG elements and data:image/svg+xml hrefs, and skips autocomplete after ![[", async () => {
    const clean = sanitizeSvgMarkup(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><style>.a{fill:red}</style><animate attributeName="x" /><set attributeName="y" /><animateTransform /><animateMotion /><use href="data:image/svg+xml,%3Csvg/%3E" /><a xlink:href="data:image/svg+xml;base64,PHN2Zz4="><rect width="4" height="4"/></a></svg>',
    );
    expect(clean).toBeTruthy();
    expect(clean).not.toContain("<style");
    expect(clean).not.toContain("<animate");
    expect(clean).not.toContain("<set");
    expect(clean).not.toContain("animateTransform");
    expect(clean).not.toContain("animateMotion");
    expect(clean).not.toContain("data:image/svg+xml");

    // Malformed XML with unescaped '<' inside attribute falls back safely to null
    expect(
      sanitizeSvgMarkup('<svg><use href="data:image/svg+xml,<svg/>" /></svg>'),
    ).toBeNull();

    const { EditorState } = await import("@codemirror/state");
    const { EditorView } = await import("@codemirror/view");
    const { CompletionContext } = await import("@codemirror/autocomplete");
    const { createWikilinkCompletionSource } = await import(
      "../extensions/wikilinkAutocomplete"
    );

    const getTargets = vi.fn().mockResolvedValue(["Nota1", "Nota2"]);
    const source = createWikilinkCompletionSource(getTargets);
    const host = document.createElement("div");
    const view = new EditorView({
      state: EditorState.create({
        doc: "![[Not",
        selection: { anchor: "![[Not".length },
      }),
      parent: host,
    });

    const ctx = new CompletionContext(view.state, "![[Not".length, true);
    const res = await source(ctx);
    expect(res).toBeNull();
    expect(getTargets).not.toHaveBeenCalled();
    view.destroy();
  });

  it("strips uppercase/mixed-case SVG XSS elements and returns null on malformed XML so EmbedWidget falls back to <img>", async () => {
    const strippedScript = sanitizeSvgMarkup(
      '<svg viewBox="0 0 10 10"><SCRIPT>window.__xss=1</SCRIPT><path d="M0 0"/></svg>',
    );
    expect(strippedScript).toBeTruthy();
    expect(strippedScript!.toLowerCase()).not.toContain("<script");
    expect(strippedScript).toContain("<path");

    const strippedForeign = sanitizeSvgMarkup(
      '<svg viewBox="0 0 10 10"><FOREIGNOBJECT><body/></FOREIGNOBJECT><rect width="2" height="2"/></svg>',
    );
    expect(strippedForeign).toBeTruthy();
    expect(strippedForeign!.toLowerCase()).not.toContain("foreignobject");
    expect(strippedForeign!.toLowerCase()).not.toContain("<body");

    const strippedMixed = sanitizeSvgMarkup(
      '<svg><Style>body{}</Style><ANIMATE attributeName="x"/><a href="&#106;avascript:alert(1)" formaction="vbscript:x" srcdoc="alert(1)"><text>ok</text></a><!--comment--><![CDATA[cdata]]></svg>',
    );
    expect(strippedMixed).toBeTruthy();
    expect(strippedMixed!.toLowerCase()).not.toContain("<style");
    expect(strippedMixed!.toLowerCase()).not.toContain("<animate");
    expect(strippedMixed!.toLowerCase()).not.toContain("javascript:");
    expect(strippedMixed!.toLowerCase()).not.toContain("vbscript:");
    expect(strippedMixed!.toLowerCase()).not.toContain("srcdoc");
    expect(strippedMixed!).not.toContain("comment");
    expect(strippedMixed!).not.toContain("CDATA");

    expect(
      sanitizeSvgMarkup("<svg><script >alert(1)</script >&</svg>"),
    ).toBeNull();
    expect(
      sanitizeSvgMarkup(
        '<svg><a href="&#106;avascript:alert(1)"><text>x</text></a>&</svg>',
      ),
    ).toBeNull();

    // Verify MarkdownLiveEditor keeps safe <img> fallback on malformed SVG
    const readSvgContent = vi
      .fn<(src: string, rawTarget: string) => Promise<string | null>>()
      .mockResolvedValueOnce("<svg><script >alert(1)</script >&</svg>");

    const { container } = render(
      <MarkdownLiveEditor
        noteRelPath="Nota.md"
        initialMarkdown={"Intro\n\n![[assets/evil.svg]]"}
        vaultRootPath="C:/Vault"
        readSvgContent={readSvgContent}
        showTouchToolbar={false}
      />,
    );

    await waitFor(() => {
      expect(readSvgContent).toHaveBeenCalledTimes(1);
    });
    expect(container.querySelectorAll(".inkmd-embed-svg").length).toBe(0);
    expect(container.querySelectorAll("script").length).toBe(0);
    expect(container.querySelectorAll("img.inkmd-embed-img").length).toBe(1);
  });

  it("strips Obsidian |size suffix in resolveVaultAssetPath while still blocking traversal", () => {
    expect(
      resolveVaultAssetPath("assets/diag.svg|300", "Nota.md", "C:/Vault"),
    ).toBe("C:/Vault/assets/diag.svg");
    expect(
      resolveVaultAssetPath(
        "assets/diag%201.svg|240",
        "Calculo-I/Limites.md",
        "C:/Vault",
      ),
    ).toBe("C:/Vault/Calculo-I/assets/diag 1.svg");
    expect(
      resolveVaultAssetPath(
        "../../segredo.svg|300",
        "Calculo-I/Limites.md",
        "C:/Vault",
      ),
    ).toBeNull();
  });
});
