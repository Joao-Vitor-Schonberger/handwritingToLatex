const INVALID_FILENAME_CHARS = /[<>:"|?*\\/]/;
const WINDOWS_RESERVED_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

function hasAsciiControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) <= 0x1f) {
      return true;
    }
  }
  return false;
}

export type EntryKind = "note" | "folder";

export type NameValidationResult =
  | { ok: true; normalizedName: string }
  | { ok: false; error: string };

export function validateEntryName(
  rawName: string,
  kind: EntryKind,
): NameValidationResult {
  if (hasAsciiControlChars(rawName)) {
    return {
      ok: false,
      error: "O nome contém caracteres de controle inválidos.",
    };
  }

  const trimmed = rawName.trim();
  if (!trimmed) {
    return {
      ok: false,
      error:
        kind === "note"
          ? "Informe um nome para a nota."
          : "Informe um nome para a pasta.",
    };
  }

  if (trimmed === "." || trimmed === ".." || trimmed.includes("..")) {
    return { ok: false, error: "Caminho inválido ('..')." };
  }

  if (INVALID_FILENAME_CHARS.test(trimmed)) {
    return {
      ok: false,
      error: "O nome contém caracteres inválidos (< > : \" | ? * / \\).",
    };
  }

  if (kind === "note") {
    const normalizedName = /\.md$/i.test(trimmed) ? trimmed : `${trimmed}.md`;
    const baseName = normalizedName.replace(/\.md$/i, "").trim();
    if (!baseName) {
      return { ok: false, error: "Informe um nome antes de .md." };
    }
    const stemBeforeDot = baseName.split(".")[0]?.trim() ?? "";
    if (
      WINDOWS_RESERVED_NAMES.test(baseName) ||
      WINDOWS_RESERVED_NAMES.test(stemBeforeDot)
    ) {
      return {
        ok: false,
        error:
          "Nome reservado do Windows não permitido (CON, PRN, AUX, NUL, COM1–COM9, LPT1–LPT9).",
      };
    }
    return { ok: true, normalizedName };
  }

  const folderStemBeforeDot = trimmed.split(".")[0]?.trim() ?? "";
  if (
    WINDOWS_RESERVED_NAMES.test(trimmed) ||
    WINDOWS_RESERVED_NAMES.test(folderStemBeforeDot)
  ) {
    return {
      ok: false,
      error:
        "Nome reservado do Windows não permitido (CON, PRN, AUX, NUL, COM1–COM9, LPT1–LPT9).",
    };
  }

  return { ok: true, normalizedName: trimmed };
}

export function getParentRelPath(relPath: string): string {
  const norm = relPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const idx = norm.lastIndexOf("/");
  return idx === -1 ? "" : norm.slice(0, idx);
}

export function joinVaultRelPath(parentRelPath: string, name: string): string {
  const cleanParent = parentRelPath
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
  const cleanName = name.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return cleanParent ? `${cleanParent}/${cleanName}` : cleanName;
}
