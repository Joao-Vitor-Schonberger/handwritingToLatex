import { describe, expect, it } from "vitest";
import { validateEntryName } from "../pathValidation";

describe("validateEntryName", () => {
  it("rejects ASCII control characters in note and folder names", () => {
    const nulRes = validateEntryName("bad\x00name", "note");
    expect(nulRes.ok).toBe(false);

    const ctrlRes = validateEntryName("bad\x1fname", "folder");
    expect(ctrlRes.ok).toBe(false);

    const newlineRes = validateEntryName("nota\nquebra", "note");
    expect(newlineRes.ok).toBe(false);
  });

  it("rejects Windows reserved device names case-insensitively", () => {
    const reserved = [
      "CON",
      "con.md",
      "PRN",
      "aux.md",
      "NUL",
      "COM1",
      "com9.md",
      "LPT1",
      "lpt9.md",
      "CON.txt",
    ];

    for (const name of reserved) {
      const noteRes = validateEntryName(name, "note");
      expect(noteRes.ok).toBe(false);
      if (!noteRes.ok) {
        expect(noteRes.error).toMatch(/reservado/i);
      }
    }

    const folderRes = validateEntryName("AUX", "folder");
    expect(folderRes.ok).toBe(false);
  });

  it("accepts valid names that merely start with reserved prefixes", () => {
    expect(validateEntryName("Conteudo", "note")).toEqual({
      ok: true,
      normalizedName: "Conteudo.md",
    });
    expect(validateEntryName("COM10", "folder")).toEqual({
      ok: true,
      normalizedName: "COM10",
    });
    expect(validateEntryName("auxiliar.md", "note")).toEqual({
      ok: true,
      normalizedName: "auxiliar.md",
    });
  });
});
