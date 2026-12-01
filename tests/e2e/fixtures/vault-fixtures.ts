import type { NotePayload } from "@/shared/types";
import {
  makeDiagramStrokes,
  makeMathExpressionStrokes,
  makeSidecar,
  makeTextLineStrokes,
} from "../helpers/stroke-factory";

export interface VaultFixture {
  vaultPath: string;
  folders: string[];
  notes: NotePayload[];
}

export function createCalculusVaultFixture(): VaultFixture {
  return {
    vaultPath: "C:\\Vaults\\InkMD-Estudos",
    folders: ["Calculo-I", "Fisica"],
    notes: [
      {
        relPath: "Boas-Vindas.md",
        markdown:
          "# Boas-Vindas ao InkMD\n\nEscreva com a caneta à esquerda e edite Markdown + LaTeX à direita.\n\nVeja [[Calculo-I/Limites]] e [[Fisica/Cinematica]].\n\n$E = mc^2$\n",
        sidecar: makeSidecar("Boas-Vindas.md", {
          strokes: makeTextLineStrokes("boas-vindas"),
        }),
      },
      {
        relPath: "Calculo-I/Limites.md",
        markdown:
          "# Limites Fundamentais\n\nDefinição intuitiva de limite e continuidade.\n\n$$\n\\lim_{x \\to 0} \\frac{\\sin(x)}{x} = 1\n$$\n\nReferência cruzada: [[Boas-Vindas]].\n",
        sidecar: makeSidecar("Calculo-I/Limites.md", {
          strokes: [
            ...makeMathExpressionStrokes("limite"),
            ...makeDiagramStrokes("neutral"),
          ],
        }),
      },
      {
        relPath: "Fisica/Cinematica.md",
        markdown:
          "# Cinemática\n\nEquação horária do movimento uniformemente variado:\n\n$s(t) = s_0 + v_0 t + \\frac{1}{2} a t^2$\n\nVer também [[Energia]].\n",
        sidecar: makeSidecar("Fisica/Cinematica.md"),
      },
      {
        relPath: "Fisica/Energia.md",
        markdown:
          "# Conservação de Energia\n\n$$\nE_m = K + U = \\frac{1}{2} m v^2 + m g h\n$$\n",
        sidecar: makeSidecar("Fisica/Energia.md"),
      },
    ],
  };
}

export function createHomonymVaultFixture(): VaultFixture {
  return {
    vaultPath: "C:\\Vaults\\InkMD-Homonimos",
    folders: ["Notas", "Projeto"],
    notes: [
      {
        relPath: "Notas/Resumo.md",
        markdown: "# Resumo de Notas\n\nAnotações gerais de aula.\n",
        sidecar: makeSidecar("Notas/Resumo.md", {
          strokes: makeTextLineStrokes("notas-resumo"),
        }),
      },
      {
        relPath: "Projeto/Resumo.md",
        markdown: "# Resumo do Projeto\n\nCronograma e marcos da v1.0.\n",
        sidecar: makeSidecar("Projeto/Resumo.md", {
          strokes: makeTextLineStrokes("projeto-resumo"),
        }),
      },
      {
        relPath: "Indice.md",
        markdown: "# Índice\n\nLinks: [[Notas/Resumo]] e [[Projeto/Resumo]].\n",
        sidecar: makeSidecar("Indice.md"),
      },
    ],
  };
}

export const EMPTY_MARKDOWN_NOTE: NotePayload = {
  relPath: "Vazia.md",
  markdown: "",
  sidecar: makeSidecar("Vazia.md"),
};

export const MALFORMED_SIDECAR_JSON =
  '{ "schemaVersion": 1, "noteRelPath": "Corrompida.md", "strokes": [ CORRUPT_JSON ';

export const UNBALANCED_LATEX_SAMPLES = [
  "\\frac{a}{b",
  "$$x^2 + \\sqrt{y$$",
  "\\lim_{x \\to 0} \\frac{\\sin(x}{x}",
  "\\sum_{i=1}^{n x_i",
] as const;

export const PATH_TRAVERSAL_VECTORS = [
  "../etc/passwd",
  "..\\secret.md",
  "/abs/path.md",
  "C:\\Windows\\system32\\cmd.exe",
  "folder/../../escape.md",
  "",
] as const;

export interface ManifestModelEntry {
  id: "text_ocr" | "math_ocr";
  name: string;
  fileName: string;
  url: string;
  sizeBytes: number;
  sha256: string;
}

export interface ModelsManifestFixture {
  schemaVersion: number;
  models: ManifestModelEntry[];
}

export const VALID_MODELS_MANIFEST: ModelsManifestFixture = {
  schemaVersion: 1,
  models: [
    {
      id: "text_ocr",
      name: "Handwritten Text OCR v1",
      fileName: "text_ocr.onnx",
      url: "http://127.0.0.1:41999/inkmd/v1/text_ocr.onnx",
      sizeBytes: 1024,
      sha256:
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    },
    {
      id: "math_ocr",
      name: "Handwritten Math HMER v1",
      fileName: "math_ocr.onnx",
      url: "http://127.0.0.1:41999/inkmd/v1/math_ocr.onnx",
      sizeBytes: 2048,
      sha256:
        "2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae",
    },
  ],
};

export const CORRUPT_MODELS_MANIFEST: ModelsManifestFixture = {
  schemaVersion: 1,
  models: [
    {
      id: "text_ocr",
      name: "Corrupt Text OCR",
      fileName: "text_ocr.onnx",
      url: "https://models.local.invalid/inkmd/v1/text_ocr.onnx",
      sizeBytes: 1024,
      sha256: "0000000000000000000000000000000000000000000000000000000000000000",
    },
  ],
};

export interface OfflineModelPackFixture {
  zipPath: string;
  sha256Valid: boolean;
  containsModels: Array<"text_ocr" | "math_ocr">;
  manifest: ModelsManifestFixture;
  errorReason?: string;
}

export const VALID_MODEL_PACK_FIXTURE: OfflineModelPackFixture = {
  zipPath: "C:\\Fixtures\\inkmd-models-v1.zip",
  sha256Valid: true,
  containsModels: ["text_ocr", "math_ocr"],
  manifest: VALID_MODELS_MANIFEST,
};

export const CORRUPT_MODEL_PACK_FIXTURE: OfflineModelPackFixture = {
  zipPath: "C:\\Fixtures\\inkmd-models-corrupt.zip",
  sha256Valid: false,
  containsModels: ["text_ocr"],
  manifest: CORRUPT_MODELS_MANIFEST,
  errorReason: "SHA-256 checksum mismatch for model pack",
};
