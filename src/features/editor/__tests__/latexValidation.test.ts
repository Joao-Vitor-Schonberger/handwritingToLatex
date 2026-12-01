import { describe, expect, it } from "vitest";
import { renderKatexHtml, validateLatexWithKatex } from "../latexValidation";

describe("validateLatexWithKatex & renderKatexHtml", () => {
  it("validates well-formed LaTeX expressions", () => {
    expect(validateLatexWithKatex("E = mc^2")).toEqual({ valid: true });
    expect(
      validateLatexWithKatex("\\int_0^1 \\frac{x^2}{\\sqrt{x+1}} \\, dx"),
    ).toEqual({ valid: true });
  });

  it("rejects malformed LaTeX expressions with a readable error", () => {
    const unclosed = validateLatexWithKatex("\\frac{1}{");
    expect(unclosed.valid).toBe(false);
    expect(unclosed.error).toBeTruthy();

    const unknownCmd = validateLatexWithKatex("\\comandoInexistente{x}");
    expect(unknownCmd.valid).toBe(false);
    expect(unknownCmd.error).toBeTruthy();
  });

  it("renders KaTeX HTML safely without throwing on invalid syntax", () => {
    const ok = renderKatexHtml("\\alpha + \\beta", false);
    expect(ok.hasError).toBe(false);
    expect(ok.html).toContain("katex");

    const bad = renderKatexHtml("\\frac{1}{", true);
    expect(bad.hasError).toBe(true);
    expect(bad.html).toContain("katex-error");
  });
});
