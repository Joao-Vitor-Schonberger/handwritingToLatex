import { describe, expect, it } from "vitest";
import {
  computeSnippetInsertion,
  computeToolbarActionEdit,
} from "../cursorInsertion";

function applyEdit(
  doc: string,
  edit: { from: number; to: number; insert: string },
): string {
  return doc.slice(0, edit.from) + edit.insert + doc.slice(edit.to);
}

describe("computeSnippetInsertion", () => {
  it("prepends a single space for inline insertion right after a word character", () => {
    const doc = "Veja";
    const edit = computeSnippetInsertion(
      doc,
      { from: 4, to: 4 },
      "$x^2$",
      "inline",
    )!;
    expect(applyEdit(doc, edit)).toBe("Veja $x^2$");
    expect(edit.selectionFrom).toBe("Veja $x^2$".length);
  });

  it("does not duplicate whitespace when preceded by space or at doc start", () => {
    const docWithSpace = "Veja ";
    const edit1 = computeSnippetInsertion(
      docWithSpace,
      { from: 5, to: 5 },
      "$x^2$",
      "inline",
    )!;
    expect(applyEdit(docWithSpace, edit1)).toBe("Veja $x^2$");

    const edit2 = computeSnippetInsertion(
      "",
      { from: 0, to: 0 },
      "Texto",
      "inline",
    )!;
    expect(applyEdit("", edit2)).toBe("Texto");
  });

  it("ensures double-newline separation around block snippets and places cursor after block", () => {
    const doc = "Linha 1";
    const block = "$$\n\\int_0^1 x^2 dx\n$$";
    const edit1 = computeSnippetInsertion(
      doc,
      { from: doc.length, to: doc.length },
      block,
      "block",
    )!;
    const afterFirst = applyEdit(doc, edit1);
    expect(afterFirst).toBe("Linha 1\n\n$$\n\\int_0^1 x^2 dx\n$$\n\n");
    expect(edit1.selectionFrom).toBe(afterFirst.length);

    // Sequential block insertion does not create quadruple newlines
    const edit2 = computeSnippetInsertion(
      afterFirst,
      { from: edit1.selectionFrom, to: edit1.selectionTo },
      "![[assets/diag.svg]]",
      "block",
    )!;
    const afterSecond = applyEdit(afterFirst, edit2);
    expect(afterSecond).toBe(
      "Linha 1\n\n$$\n\\int_0^1 x^2 dx\n$$\n\n![[assets/diag.svg]]\n\n",
    );
  });

  it("inserts block cleanly between paragraphs without duplicate blank lines", () => {
    const doc = "Antes\n\nDepois";
    const cursorPos = "Antes\n\n".length;
    const edit = computeSnippetInsertion(
      doc,
      { from: cursorPos, to: cursorPos },
      "$$\na+b\n$$",
      "block",
    )!;
    expect(applyEdit(doc, edit)).toBe("Antes\n\n$$\na+b\n$$\n\nDepois");
    expect(edit.selectionFrom).toBe("Antes\n\n$$\na+b\n$$\n\n".length);
  });

  it("returns null for empty snippet", () => {
    expect(
      computeSnippetInsertion("abc", { from: 1, to: 1 }, "", "inline"),
    ).toBeNull();
  });
});

describe("computeToolbarActionEdit", () => {
  it("toggles H1, H2, and list line prefixes cleanly", () => {
    const e1 = computeToolbarActionEdit("Titulo", { from: 6, to: 6 }, "h1");
    const d1 = applyEdit("Titulo", e1);
    expect(d1).toBe("# Titulo");

    const e2 = computeToolbarActionEdit(d1, { from: 8, to: 8 }, "h2");
    const d2 = applyEdit(d1, e2);
    expect(d2).toBe("## Titulo");

    const e3 = computeToolbarActionEdit(d2, { from: 9, to: 9 }, "h2");
    expect(applyEdit(d2, e3)).toBe("Titulo");

    const eList = computeToolbarActionEdit("Item", { from: 4, to: 4 }, "list");
    expect(applyEdit("Item", eList)).toBe("- Item");
  });

  it("places cursor inside {}, [[]], and $$ delimiters when selection is empty", () => {
    const fracEdit = computeToolbarActionEdit("", { from: 0, to: 0 }, "frac");
    expect(fracEdit.insert).toBe("\\frac{}{}");
    expect(fracEdit.selectionFrom).toBe("\\frac{".length);

    const sqrtEdit = computeToolbarActionEdit("", { from: 0, to: 0 }, "sqrt");
    expect(sqrtEdit.insert).toBe("\\sqrt{}");
    expect(sqrtEdit.selectionFrom).toBe("\\sqrt{".length);

    const supEdit = computeToolbarActionEdit("x", { from: 1, to: 1 }, "superscript");
    expect(applyEdit("x", supEdit)).toBe("x^{}");
    expect(supEdit.selectionFrom).toBe("x^{".length);

    const subEdit = computeToolbarActionEdit("x", { from: 1, to: 1 }, "subscript");
    expect(applyEdit("x", subEdit)).toBe("x_{}");
    expect(subEdit.selectionFrom).toBe("x_{".length);

    const linkEdit = computeToolbarActionEdit("", { from: 0, to: 0 }, "link");
    expect(linkEdit.insert).toBe("[[]]");
    expect(linkEdit.selectionFrom).toBe(2);

    const inlineEdit = computeToolbarActionEdit("", { from: 0, to: 0 }, "math_inline");
    expect(inlineEdit.insert).toBe("$$");
    expect(inlineEdit.selectionFrom).toBe(1);

    const blockEdit = computeToolbarActionEdit("", { from: 0, to: 0 }, "math_block");
    expect(blockEdit.insert).toBe("$$\n\n$$");
    expect(blockEdit.selectionFrom).toBe(3);
  });

  it("wraps active selection into numerator for frac and inside delimiters for link/inline", () => {
    const doc = "x+1";
    const fracEdit = computeToolbarActionEdit(
      doc,
      { from: 0, to: 3 },
      "frac",
    );
    expect(applyEdit(doc, fracEdit)).toBe("\\frac{x+1}{}");
    expect(fracEdit.selectionFrom).toBe("\\frac{x+1}{".length);

    const linkEdit = computeToolbarActionEdit(
      doc,
      { from: 0, to: 3 },
      "link",
    );
    expect(applyEdit(doc, linkEdit)).toBe("[[x+1]]");
  });
});
