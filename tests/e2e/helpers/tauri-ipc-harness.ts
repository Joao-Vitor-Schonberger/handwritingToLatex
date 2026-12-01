import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockConvertFileSrc, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import {
  MODEL_DOWNLOAD_PROGRESS_EVENT,
  type ConversionRequest,
  type ConversionResponse,
  type ExecutionProviderKind,
  type ModelBundleStatus,
  type ModelDownloadProgress,
  type NotePayload,
  type NoteSidecar,
  type SearchHit,
  type VaultNode,
} from "@/shared/types";
import {
  CORRUPT_MODEL_PACK_FIXTURE,
  VALID_MODEL_PACK_FIXTURE,
  VALID_MODELS_MANIFEST,
  createCalculusVaultFixture,
  type ModelsManifestFixture,
  type OfflineModelPackFixture,
  type VaultFixture,
} from "../fixtures/vault-fixtures";

export interface IpcInvocationRecord {
  cmd: string;
  args: Record<string, unknown> | undefined;
  timestamp: number;
}

export interface WorkspaceState {
  lastNoteRelPath: string | null;
  viewMode: "canvas" | "split" | "editor";
  splitRatio: number;
  theme: "light" | "dark";
  highlightConverted: boolean;
}

export interface AppConfigState {
  lastVaultPath: string | null;
  allowMouseDrawing?: boolean;
}

export interface HarnessStateSnapshot {
  vaultOpened: boolean;
  vaultPath: string | null;
  folders: string[];
  notes: Map<string, { relPath: string; markdown: string }>;
  sidecars: Map<string, string>;
  svgAssets: Map<string, string>;
  workspaceJson: WorkspaceState;
  appConfigJson: AppConfigState;
  modelsManifest: ModelsManifestFixture;
  modelStatus: ModelBundleStatus;
}

export type FaultInjector = string | Error | ((args?: Record<string, unknown>) => unknown);
export type MockOcrFn = (request: ConversionRequest) => string;

export interface TauriIpcHarnessOptions {
  vaultFixture?: VaultFixture;
  initialModelsReady?: boolean;
  executionProvider?: ExecutionProviderKind;
  preferredProviderOnInstall?: Exclude<ExecutionProviderKind, "Uninitialized">;
  requireModelsReadyForOcr?: boolean;
  dialogSelection?: string | string[] | null;
  modelsManifest?: ModelsManifestFixture;
  modelPacks?: OfflineModelPackFixture[];
}

export interface TauriIpcHarness {
  getState: () => HarnessStateSnapshot;
  getInvocations: (cmdFilter?: string) => IpcInvocationRecord[];
  clearInvocations: () => void;
  setFault: (cmd: string, fault: FaultInjector | null) => void;
  setLatency: (cmd: string, ms: number) => void;
  setDialogSelection: (selection: string | string[] | null) => void;
  setMockOcrResolver: (resolver: MockOcrFn | null) => void;
  injectCorruptSidecar: (noteRelPath: string, rawJson: string) => void;
  registerModelPack: (pack: OfflineModelPackFixture) => void;
  emitDownloadProgress: (payload: ModelDownloadProgress) => Promise<void>;
  dispose: () => void;
}

export function encodeSidecarPath(noteRelPath: string): string {
  const norm = noteRelPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const withoutMd = norm.replace(/\.md$/i, "");
  const encoded = withoutMd.replace(/\//g, "__");
  return `.inkmd/strokes/${encoded}.ink.json`;
}

function assertSafeRelPath(relPath: unknown, fieldName: string): string {
  if (typeof relPath !== "string") {
    throw new Error(`Parâmetro '${fieldName}' ausente ou inválido.`);
  }
  const trimmed = relPath.trim();
  if (!trimmed) {
    throw new Error(`Caminho inválido em '${fieldName}': vazio.`);
  }
  if (trimmed.includes("\0")) {
    throw new Error(`Caminho inválido em '${fieldName}': caractere nulo.`);
  }
  if (/(%2e|%2f|%5c|%00)/i.test(trimmed)) {
    throw new Error(
      `Path traversal / codificação insegura rejeitada em '${fieldName}': ${relPath}`,
    );
  }
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    decoded = trimmed;
  }
  if (
    !decoded.trim() ||
    decoded.includes("\0") ||
    /(%2e|%2f|%5c|%00)/i.test(decoded)
  ) {
    throw new Error(
      `Path traversal / codificação insegura rejeitada em '${fieldName}': ${relPath}`,
    );
  }
  const validateCandidate = (candidate: string): string => {
    const t = candidate.trim();
    if (/^[A-Za-z]:/.test(t) || t.startsWith("/") || t.startsWith("\\")) {
      throw new Error(
        `Path traversal / caminho absoluto rejeitado em '${fieldName}': ${relPath}`,
      );
    }
    const normalized = t.replace(/\\/g, "/").replace(/\/+$/, "");
    if (!normalized) {
      throw new Error(`Caminho inválido em '${fieldName}': vazio.`);
    }
    const segments = normalized.split("/");
    if (segments.some((seg) => seg === "" || seg === ".." || seg === ".")) {
      throw new Error(`Path traversal rejeitado em '${fieldName}': ${relPath}`);
    }
    return normalized;
  };
  validateCandidate(decoded);
  return validateCandidate(trimmed);
}

function assertCamelCaseArgs(
  cmd: string,
  args: Record<string, unknown> | undefined,
  requiredKeys: readonly string[],
  forbiddenSnakeKeys: readonly string[],
): Record<string, unknown> {
  const payload = args ?? {};
  for (const snakeKey of forbiddenSnakeKeys) {
    if (snakeKey in payload) {
      throw new Error(
        `IPC contract violation on '${cmd}': unexpected snake_case argument '${snakeKey}'. Expected camelCase.`,
      );
    }
  }
  for (const key of requiredKeys) {
    if (!(key in payload) || payload[key] === undefined) {
      throw new Error(
        `IPC contract violation on '${cmd}': missing required camelCase argument '${key}'.`,
      );
    }
  }
  return payload;
}

function stripSingleOuterLatexDelimiter(input: string): {
  stripped: boolean;
  inner: string;
} {
  if (input.startsWith("$$") && input.endsWith("$$") && input.length >= 4) {
    let closedEarly = false;
    for (let i = 2; i <= input.length - 4; i += 1) {
      if (input[i] === "\\" && i + 1 < input.length) {
        i += 1;
        continue;
      }
      if (input[i] === "$" && input[i + 1] === "$") {
        closedEarly = true;
        break;
      }
    }
    if (!closedEarly) {
      return { stripped: true, inner: input.slice(2, -2).trim() };
    }
  } else if (
    input.startsWith("$") &&
    !input.startsWith("$$") &&
    input.endsWith("$") &&
    !input.endsWith("$$") &&
    input.length >= 2
  ) {
    let closedEarly = false;
    for (let i = 1; i <= input.length - 2; i += 1) {
      if (input[i] === "\\" && i + 1 < input.length) {
        i += 1;
        continue;
      }
      if (input[i] === "$") {
        closedEarly = true;
        break;
      }
    }
    if (!closedEarly) {
      return { stripped: true, inner: input.slice(1, -1).trim() };
    }
  } else if (
    input.startsWith("\\[") &&
    input.endsWith("\\]") &&
    input.length >= 4
  ) {
    let closedEarly = false;
    for (let i = 2; i <= input.length - 4; i += 1) {
      if (input[i] === "\\" && input[i + 1] === "]") {
        closedEarly = true;
        break;
      }
      if (input[i] === "\\" && i + 1 < input.length) {
        i += 1;
        continue;
      }
    }
    if (!closedEarly) {
      return { stripped: true, inner: input.slice(2, -2).trim() };
    }
  } else if (
    input.startsWith("\\(") &&
    input.endsWith("\\)") &&
    input.length >= 4
  ) {
    let closedEarly = false;
    for (let i = 2; i <= input.length - 4; i += 1) {
      if (input[i] === "\\" && input[i + 1] === ")") {
        closedEarly = true;
        break;
      }
      if (input[i] === "\\" && i + 1 < input.length) {
        i += 1;
        continue;
      }
    }
    if (!closedEarly) {
      return { stripped: true, inner: input.slice(2, -2).trim() };
    }
  }
  return { stripped: false, inner: input };
}

function sanitizeLatexAndBalanceBraces(
  rawInput: string,
  kind: ConversionRequest["kind"],
): { cleaned: string; warnings: string[] } {
  const warnings: string[] = [];
  let cleaned = rawInput.trim();

  if (kind === "math_inline" || kind === "math_block") {
    const { stripped, inner } = stripSingleOuterLatexDelimiter(cleaned);
    cleaned = inner;
    if (stripped) {
      warnings.push("Delimitadores LaTeX externos removidos automaticamente.");
    }

    let balance = 0;
    let extraCloses = 0;
    for (let i = 0; i < cleaned.length; i += 1) {
      const ch = cleaned[i];
      if (ch === "\\" && i + 1 < cleaned.length) {
        i += 1;
        continue;
      }
      if (ch === "{") {
        balance += 1;
      } else if (ch === "}") {
        if (balance > 0) {
          balance -= 1;
        } else {
          extraCloses += 1;
        }
      }
    }
    if (balance > 0) {
      cleaned = `${cleaned}${"}".repeat(balance)}`;
      warnings.push(`Chaves LaTeX desbalanceadas: ${balance} '}' adicionada(s).`);
    }
    if (extraCloses > 0) {
      warnings.push(`Detectada(s) ${extraCloses} chave(s) '}' excedente(s).`);
    }
  }

  return { cleaned, warnings };
}

function validateManifestEntry(
  entry: ModelsManifestFixture["models"][number] | undefined,
  expectedId: "text_ocr" | "math_ocr",
): ModelsManifestFixture["models"][number] {
  if (!entry) {
    throw new Error(
      `Manifesto de modelos incompleto: entrada obrigatória '${expectedId}' ausente.`,
    );
  }
  const urlStr = typeof entry.url === "string" ? entry.url.trim() : "";
  if (!urlStr) {
    throw new Error(`URL inválida para modelo '${expectedId}': vazia.`);
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(urlStr);
  } catch {
    throw new Error(`URL inválida para modelo '${expectedId}': ${entry.url}`);
  }
  if (
    parsedUrl.protocol !== "http:" &&
    parsedUrl.protocol !== "https:" &&
    parsedUrl.protocol !== "file:"
  ) {
    throw new Error(
      `Protocolo de URL não suportado para modelo '${expectedId}': ${parsedUrl.protocol}`,
    );
  }
  if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") {
    const host = parsedUrl.hostname.toLowerCase();
    if (!host || host === "invalid" || host.endsWith(".invalid")) {
      throw new Error(
        `Host de URL inválido/reservado para modelo '${expectedId}': ${entry.url}`,
      );
    }
  }
  if (
    typeof entry.sizeBytes !== "number" ||
    !Number.isFinite(entry.sizeBytes) ||
    entry.sizeBytes <= 0
  ) {
    throw new Error(
      `Tamanho inválido (sizeBytes) para modelo '${expectedId}': ${entry.sizeBytes}`,
    );
  }
  if (
    typeof entry.sha256 !== "string" ||
    !/^[0-9a-fA-F]{64}$/.test(entry.sha256) ||
    /^0+$/.test(entry.sha256)
  ) {
    throw new Error(
      `Checksum SHA-256 inválido para modelo '${expectedId}': ${entry.sha256}`,
    );
  }
  return entry;
}

function buildVaultTree(
  folders: Set<string>,
  notes: Map<string, { relPath: string; markdown: string }>,
): VaultNode[] {
  const rootChildren: VaultNode[] = [];
  const dirMap = new Map<string, VaultNode>();

  const getOrCreateDir = (dirRelPath: string): VaultNode => {
    const existing = dirMap.get(dirRelPath);
    if (existing) {
      return existing;
    }
    const parts = dirRelPath.split("/");
    const name = parts[parts.length - 1];
    const node: VaultNode = {
      name,
      relPath: dirRelPath,
      isDir: true,
      children: [],
    };
    dirMap.set(dirRelPath, node);
    if (parts.length === 1) {
      rootChildren.push(node);
    } else {
      const parent = getOrCreateDir(parts.slice(0, -1).join("/"));
      parent.children?.push(node);
    }
    return node;
  };

  for (const folder of Array.from(folders).sort()) {
    if (folder) {
      getOrCreateDir(folder);
    }
  }

  for (const note of Array.from(notes.values()).sort((a, b) =>
    a.relPath.localeCompare(b.relPath),
  )) {
    const parts = note.relPath.split("/");
    const name = parts[parts.length - 1];
    const fileNode: VaultNode = {
      name,
      relPath: note.relPath,
      isDir: false,
    };
    if (parts.length === 1) {
      rootChildren.push(fileNode);
    } else {
      const parent = getOrCreateDir(parts.slice(0, -1).join("/"));
      parent.children?.push(fileNode);
    }
  }

  const sortNodes = (nodes: VaultNode[]) => {
    nodes.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const node of nodes) {
      if (node.children) {
        sortNodes(node.children);
      }
    }
  };
  sortNodes(rootChildren);
  return rootChildren;
}

export function createTauriIpcHarness(
  options: TauriIpcHarnessOptions = {},
): TauriIpcHarness {
  const fixture = options.vaultFixture ?? createCalculusVaultFixture();
  const folders = new Set<string>(fixture.folders);
  const notes = new Map<string, { relPath: string; markdown: string }>();
  const sidecars = new Map<string, string>();
  const svgAssets = new Map<string, string>();
  const invocations: IpcInvocationRecord[] = [];
  const faults = new Map<string, FaultInjector>();
  const latencies = new Map<string, number>();
  const modelPacks = new Map<string, OfflineModelPackFixture>();
  const modelsManifest: ModelsManifestFixture = structuredClone(
    options.modelsManifest ?? VALID_MODELS_MANIFEST,
  );

  for (const pack of [
    VALID_MODEL_PACK_FIXTURE,
    CORRUPT_MODEL_PACK_FIXTURE,
    ...(options.modelPacks ?? []),
  ]) {
    modelPacks.set(pack.zipPath, pack);
  }

  const ensureParentFolders = (relPath: string) => {
    const parts = relPath.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      folders.add(parts.slice(0, i).join("/"));
    }
  };

  const isFolderPath = (relPath: string): boolean => {
    const prefix = `${relPath}/`;
    return (
      folders.has(relPath) ||
      Array.from(folders).some((f) => f.startsWith(prefix)) ||
      Array.from(notes.keys()).some((k) => k.startsWith(prefix))
    );
  };

  const hasAncestorNote = (relPath: string): boolean => {
    const parts = relPath.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      if (notes.has(parts.slice(0, i).join("/"))) {
        return true;
      }
    }
    return false;
  };

  for (const note of fixture.notes) {
    const norm = assertSafeRelPath(note.relPath, "fixture.relPath");
    ensureParentFolders(norm);
    notes.set(norm, { relPath: norm, markdown: note.markdown });
    sidecars.set(
      encodeSidecarPath(norm),
      JSON.stringify({ ...note.sidecar, noteRelPath: norm }, null, 2),
    );
  }

  let vaultOpened = false;
  let vaultPath: string | null = null;
  let dialogSelection: string | string[] | null =
    options.dialogSelection !== undefined
      ? options.dialogSelection
      : fixture.vaultPath;
  let mockOcrResolver: MockOcrFn | null = null;
  const preferredEp: Exclude<ExecutionProviderKind, "Uninitialized"> =
    options.preferredProviderOnInstall ?? "CPU";

  const initialReady = Boolean(options.initialModelsReady);
  const initialEp: ExecutionProviderKind =
    options.executionProvider ?? (initialReady ? preferredEp : "Uninitialized");

  let modelStatus: ModelBundleStatus = {
    ready: initialReady,
    modelsDir: "C:\\Users\\e2e\\AppData\\Local\\InkMD\\models\\v1",
    executionProvider: initialEp,
    installedModels: [
      {
        id: "text_ocr",
        name: "Handwritten Text OCR",
        installed: initialReady,
        sizeBytes: initialReady ? 1024 : 0,
      },
      {
        id: "math_ocr",
        name: "Handwritten Math HMER",
        installed: initialReady,
        sizeBytes: initialReady ? 2048 : 0,
      },
    ],
  };

  const workspaceJson: WorkspaceState = {
    lastNoteRelPath: fixture.notes[0]?.relPath ?? null,
    viewMode: "split",
    splitRatio: 0.5,
    theme: "light",
    highlightConverted: false,
  };

  const appConfigJson: AppConfigState = {
    lastVaultPath: null,
  };

  const defaultSidecarFor = (noteRelPath: string): NoteSidecar => ({
    schemaVersion: 1,
    noteRelPath,
    canvasHeight: 1600,
    background: "dots",
    viewport: { scrollTop: 0, zoom: 1.0 },
    strokes: [],
    updatedAt: new Date().toISOString(),
  });

  const maybeDelayAndFault = async (
    cmd: string,
    args?: Record<string, unknown>,
  ): Promise<void> => {
    const ms = latencies.get(cmd) ?? 0;
    if (ms > 0) {
      await new Promise((resolve) => setTimeout(resolve, ms));
    }
    const fault = faults.get(cmd);
    if (fault !== undefined) {
      if (typeof fault === "function") {
        fault(args);
      } else if (fault instanceof Error) {
        throw fault;
      } else {
        throw new Error(fault);
      }
    }
  };

  mockWindows("main");
  mockConvertFileSrc("windows");

  mockIPC(
    async (cmd, rawArgs) => {
      const args = rawArgs as Record<string, unknown> | undefined;
      invocations.push({
        cmd,
        args: args ? structuredClone(args) : undefined,
        timestamp: Date.now(),
      });

      await maybeDelayAndFault(cmd, args);

      if (cmd === "plugin:dialog|open") {
        return dialogSelection;
      }

      switch (cmd) {
        case "open_vault": {
          const p = assertCamelCaseArgs(cmd, args, ["vaultPath"], ["vault_path"]);
          const vp = String(p.vaultPath ?? "").trim();
          if (!vp) {
            throw new Error("Caminho do Vault não pode ser vazio.");
          }
          vaultOpened = true;
          vaultPath = vp;
          appConfigJson.lastVaultPath = vp;
          return buildVaultTree(folders, notes);
        }

        case "load_note": {
          const p = assertCamelCaseArgs(cmd, args, ["relPath"], ["rel_path"]);
          const norm = assertSafeRelPath(p.relPath, "relPath");
          const note = notes.get(norm);
          if (!note) {
            throw new Error(`Nota não encontrada: ${norm}`);
          }
          const sidecarKey = encodeSidecarPath(norm);
          const rawSidecar = sidecars.get(sidecarKey);
          let sidecar: NoteSidecar;
          if (rawSidecar !== undefined) {
            sidecar = JSON.parse(rawSidecar) as NoteSidecar;
          } else {
            sidecar = defaultSidecarFor(norm);
          }
          const payload: NotePayload = {
            relPath: norm,
            markdown: note.markdown,
            sidecar,
          };
          return structuredClone(payload);
        }

        case "save_markdown": {
          const p = assertCamelCaseArgs(
            cmd,
            args,
            ["relPath", "markdown"],
            ["rel_path"],
          );
          const norm = assertSafeRelPath(p.relPath, "relPath");
          if (typeof p.markdown !== "string") {
            throw new Error("markdown deve ser uma string.");
          }
          if (isFolderPath(norm) || hasAncestorNote(norm)) {
            throw new Error(`Colisão de caminho com pasta/nota existente: ${norm}`);
          }
          ensureParentFolders(norm);
          notes.set(norm, { relPath: norm, markdown: p.markdown });
          if (!sidecars.has(encodeSidecarPath(norm))) {
            sidecars.set(
              encodeSidecarPath(norm),
              JSON.stringify(defaultSidecarFor(norm), null, 2),
            );
          }
          return null;
        }

        case "save_sidecar": {
          const p = assertCamelCaseArgs(
            cmd,
            args,
            ["relPath", "sidecar"],
            ["rel_path"],
          );
          const norm = assertSafeRelPath(p.relPath, "relPath");
          if (isFolderPath(norm) || hasAncestorNote(norm)) {
            throw new Error(`Colisão de caminho com pasta/nota existente: ${norm}`);
          }
          const incoming = p.sidecar as NoteSidecar;
          const nextSidecar: NoteSidecar = {
            ...structuredClone(incoming),
            noteRelPath: norm,
            updatedAt: new Date().toISOString(),
          };
          ensureParentFolders(norm);
          if (!notes.has(norm)) {
            notes.set(norm, { relPath: norm, markdown: "" });
          }
          sidecars.set(
            encodeSidecarPath(norm),
            JSON.stringify(nextSidecar, null, 2),
          );
          return null;
        }

        case "create_note": {
          const p = assertCamelCaseArgs(cmd, args, ["relPath"], ["rel_path"]);
          const norm = assertSafeRelPath(p.relPath, "relPath");
          if (notes.has(norm)) {
            throw new Error(`Nota já existe: ${norm}`);
          }
          if (isFolderPath(norm) || hasAncestorNote(norm)) {
            throw new Error(`Colisão de caminho com pasta/nota existente: ${norm}`);
          }
          ensureParentFolders(norm);
          const sidecar = defaultSidecarFor(norm);
          notes.set(norm, { relPath: norm, markdown: "" });
          sidecars.set(encodeSidecarPath(norm), JSON.stringify(sidecar, null, 2));
          return {
            relPath: norm,
            markdown: "",
            sidecar,
          } satisfies NotePayload;
        }

        case "create_folder": {
          const p = assertCamelCaseArgs(cmd, args, ["relPath"], ["rel_path"]);
          const norm = assertSafeRelPath(p.relPath, "relPath");
          if (notes.has(norm) || hasAncestorNote(norm)) {
            throw new Error(`Colisão de caminho: já existe uma nota em ${norm}`);
          }
          ensureParentFolders(`${norm}/_`);
          return null;
        }

        case "rename_entry": {
          const p = assertCamelCaseArgs(
            cmd,
            args,
            ["oldRelPath", "newRelPath"],
            ["old_rel_path", "new_rel_path"],
          );
          const oldNorm = assertSafeRelPath(p.oldRelPath, "oldRelPath");
          const newNorm = assertSafeRelPath(p.newRelPath, "newRelPath");

          if (notes.has(oldNorm)) {
            if (
              notes.has(newNorm) ||
              isFolderPath(newNorm) ||
              hasAncestorNote(newNorm)
            ) {
              throw new Error(`Destino já existe: ${newNorm}`);
            }
            const note = notes.get(oldNorm)!;
            notes.delete(oldNorm);
            ensureParentFolders(newNorm);
            notes.set(newNorm, { relPath: newNorm, markdown: note.markdown });

            const oldSidecarKey = encodeSidecarPath(oldNorm);
            const newSidecarKey = encodeSidecarPath(newNorm);
            const rawSidecar = sidecars.get(oldSidecarKey);
            if (rawSidecar !== undefined) {
              sidecars.delete(oldSidecarKey);
              try {
                const parsed = JSON.parse(rawSidecar) as NoteSidecar;
                parsed.noteRelPath = newNorm;
                parsed.updatedAt = new Date().toISOString();
                sidecars.set(newSidecarKey, JSON.stringify(parsed, null, 2));
              } catch {
                sidecars.set(newSidecarKey, rawSidecar);
              }
            }
            return null;
          }

          const oldPrefix = `${oldNorm}/`;
          const oldExistsAsFolder =
            folders.has(oldNorm) ||
            Array.from(folders).some((f) => f.startsWith(oldPrefix)) ||
            Array.from(notes.keys()).some((k) => k.startsWith(oldPrefix));

          if (!oldExistsAsFolder) {
            throw new Error(`Entrada não encontrada: ${oldNorm}`);
          }
          if (newNorm === oldNorm || newNorm.startsWith(oldPrefix)) {
            throw new Error(
              `Operação inválida: não é possível renomear/mover pasta para dentro de si mesma (${oldNorm} -> ${newNorm}).`,
            );
          }
          if (
            notes.has(newNorm) ||
            isFolderPath(newNorm) ||
            hasAncestorNote(newNorm)
          ) {
            throw new Error(`Destino já existe: ${newNorm}`);
          }

          folders.delete(oldNorm);
          ensureParentFolders(`${newNorm}/_`);

          for (const folder of Array.from(folders)) {
            if (folder.startsWith(oldPrefix)) {
              folders.delete(folder);
              folders.add(`${newNorm}/${folder.slice(oldPrefix.length)}`);
            }
          }

          for (const [key, note] of Array.from(notes.entries())) {
            if (key.startsWith(oldPrefix)) {
              notes.delete(key);
              const updatedRel = `${newNorm}/${key.slice(oldPrefix.length)}`;
              notes.set(updatedRel, {
                relPath: updatedRel,
                markdown: note.markdown,
              });

              const oldSidecarKey = encodeSidecarPath(key);
              const newSidecarKey = encodeSidecarPath(updatedRel);
              const rawSidecar = sidecars.get(oldSidecarKey);
              if (rawSidecar !== undefined) {
                sidecars.delete(oldSidecarKey);
                try {
                  const parsed = JSON.parse(rawSidecar) as NoteSidecar;
                  parsed.noteRelPath = updatedRel;
                  parsed.updatedAt = new Date().toISOString();
                  sidecars.set(newSidecarKey, JSON.stringify(parsed, null, 2));
                } catch {
                  sidecars.set(newSidecarKey, rawSidecar);
                }
              }
            }
          }

          return null;
        }

        case "delete_entry": {
          const p = assertCamelCaseArgs(cmd, args, ["relPath"], ["rel_path"]);
          const norm = assertSafeRelPath(p.relPath, "relPath");
          if (notes.delete(norm)) {
            sidecars.delete(encodeSidecarPath(norm));
            return null;
          }

          const prefix = `${norm}/`;
          let deleted = folders.delete(norm);
          for (const folder of Array.from(folders)) {
            if (folder.startsWith(prefix)) {
              deleted = true;
              folders.delete(folder);
            }
          }
          for (const key of Array.from(notes.keys())) {
            if (key.startsWith(prefix)) {
              deleted = true;
              notes.delete(key);
              sidecars.delete(encodeSidecarPath(key));
            }
          }
          if (!deleted) {
            throw new Error(`Entrada não encontrada: ${norm}`);
          }
          return null;
        }

        case "search_vault": {
          const p = assertCamelCaseArgs(cmd, args, ["query"], []);
          const needle = String(p.query ?? "").trim().toLowerCase();
          if (!needle) {
            return [];
          }
          const titleHits: SearchHit[] = [];
          const bodyHits: SearchHit[] = [];

          for (const note of Array.from(notes.values()).sort((a, b) =>
            a.relPath.localeCompare(b.relPath),
          )) {
            const fileName = note.relPath.split("/").pop() ?? note.relPath;
            const title = fileName.replace(/\.md$/i, "");
            if (title.toLowerCase().includes(needle)) {
              titleHits.push({
                relPath: note.relPath,
                title,
                snippet: note.markdown.split("\n")[0]?.trim() || title,
              });
            } else {
              const lines = note.markdown.split("\n");
              for (let idx = 0; idx < lines.length; idx += 1) {
                if (lines[idx].toLowerCase().includes(needle)) {
                  bodyHits.push({
                    relPath: note.relPath,
                    title,
                    snippet: lines[idx].trim(),
                    lineNumber: idx + 1,
                  });
                  break;
                }
              }
            }
          }
          return [...titleHits, ...bodyHits].slice(0, 50);
        }

        case "list_wikilink_targets": {
          assertCamelCaseArgs(cmd, args, [], []);
          const baseCounts = new Map<string, number>();
          const stripped = Array.from(notes.keys()).map((rel) =>
            rel.replace(/\.md$/i, ""),
          );
          for (const rel of stripped) {
            const base = rel.split("/").pop() ?? rel;
            baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
          }
          return stripped
            .map((rel) => {
              const base = rel.split("/").pop() ?? rel;
              return (baseCounts.get(base) ?? 0) > 1 ? rel : base;
            })
            .sort((a, b) => a.localeCompare(b));
        }

        case "save_svg_asset": {
          const p = assertCamelCaseArgs(
            cmd,
            args,
            ["noteRelPath", "svgContent"],
            ["note_rel_path", "svg_content"],
          );
          const norm = assertSafeRelPath(p.noteRelPath, "noteRelPath");
          const svgContent = String(p.svgContent ?? "");
          if (!svgContent.trim()) {
            throw new Error("Conteúdo SVG vazio.");
          }
          const slug =
            (norm.split("/").pop() ?? "nota")
              .replace(/\.md$/i, "")
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-|-$/g, "") || "nota";

          let hash = 2166136261;
          for (let i = 0; i < svgContent.length; i += 1) {
            hash ^= svgContent.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
          }
          const hex6 = (hash >>> 0).toString(16).padStart(6, "0").slice(0, 6);
          const assetRel = `assets/${slug}-diag-${hex6}.svg`;
          const noteDir = norm.includes("/")
            ? norm.slice(0, norm.lastIndexOf("/"))
            : "";
          const fullAssetPath = noteDir ? `${noteDir}/${assetRel}` : assetRel;
          svgAssets.set(fullAssetPath, svgContent);
          return `![[${assetRel}]]`;
        }

        case "get_model_status": {
          assertCamelCaseArgs(cmd, args, [], []);
          return structuredClone(modelStatus);
        }

        case "download_models": {
          assertCamelCaseArgs(cmd, args, [], []);
          const manifestModels = Array.isArray(modelsManifest?.models)
            ? modelsManifest.models
            : [];
          const textEntry = validateManifestEntry(
            manifestModels.find((m) => m.id === "text_ocr"),
            "text_ocr",
          );
          const mathEntry = validateManifestEntry(
            manifestModels.find((m) => m.id === "math_ocr"),
            "math_ocr",
          );
          const textSize = textEntry.sizeBytes;
          const mathSize = mathEntry.sizeBytes;

          const events: ModelDownloadProgress[] = [
            {
              modelId: "text_ocr",
              downloadedBytes: Math.floor(textSize / 2),
              totalBytes: textSize,
              stage: "downloading",
            },
            {
              modelId: "text_ocr",
              downloadedBytes: textSize,
              totalBytes: textSize,
              stage: "verifying",
            },
            {
              modelId: "text_ocr",
              downloadedBytes: textSize,
              totalBytes: textSize,
              stage: "ready",
            },
            {
              modelId: "math_ocr",
              downloadedBytes: Math.floor(mathSize / 2),
              totalBytes: mathSize,
              stage: "downloading",
            },
            {
              modelId: "math_ocr",
              downloadedBytes: mathSize,
              totalBytes: mathSize,
              stage: "verifying",
            },
            {
              modelId: "math_ocr",
              downloadedBytes: mathSize,
              totalBytes: mathSize,
              stage: "ready",
            },
          ];

          for (const evt of events) {
            await emit(MODEL_DOWNLOAD_PROGRESS_EVENT, evt);
          }

          modelStatus = {
            ready: true,
            modelsDir: modelStatus.modelsDir,
            executionProvider: preferredEp,
            installedModels: [
              {
                id: "text_ocr",
                name: "Handwritten Text OCR",
                installed: true,
                sizeBytes: textSize,
              },
              {
                id: "math_ocr",
                name: "Handwritten Math HMER",
                installed: true,
                sizeBytes: mathSize,
              },
            ],
          };
          return structuredClone(modelStatus);
        }

        case "import_offline_model_pack": {
          const p = assertCamelCaseArgs(cmd, args, ["zipPath"], ["zip_path"]);
          const zipPath = String(p.zipPath ?? "").trim();
          if (!zipPath) {
            throw new Error("Caminho do pacote .zip inválido.");
          }
          if (!zipPath.toLowerCase().endsWith(".zip")) {
            throw new Error(`Arquivo inválido (esperado .zip): ${zipPath}`);
          }

          const pack = modelPacks.get(zipPath);
          if (!pack) {
            throw new Error(
              `Pacote offline .zip não encontrado ou não registrado: ${zipPath}`,
            );
          }
          if (!pack.sha256Valid) {
            throw new Error(
              pack.errorReason ?? "Falha na verificação SHA-256 do pacote offline.",
            );
          }
          if (
            !pack.containsModels.includes("text_ocr") ||
            !pack.containsModels.includes("math_ocr")
          ) {
            throw new Error("Pacote .zip incompleto: modelos obrigatórios ausentes.");
          }

          modelStatus = {
            ready: true,
            modelsDir: modelStatus.modelsDir,
            executionProvider: preferredEp,
            installedModels: [
              {
                id: "text_ocr",
                name: "Handwritten Text OCR (Offline Pack)",
                installed: true,
                sizeBytes:
                  pack.manifest.models.find((m) => m.id === "text_ocr")
                    ?.sizeBytes ?? 1024,
              },
              {
                id: "math_ocr",
                name: "Handwritten Math HMER (Offline Pack)",
                installed: true,
                sizeBytes:
                  pack.manifest.models.find((m) => m.id === "math_ocr")
                    ?.sizeBytes ?? 2048,
              },
            ],
          };
          return structuredClone(modelStatus);
        }

        case "transcribe_strokes": {
          const p = assertCamelCaseArgs(cmd, args, ["request"], []);
          const rawRequest = p.request;
          if (!rawRequest || typeof rawRequest !== "object") {
            throw new Error("Parâmetro 'request' inválido em transcribe_strokes.");
          }
          const rawKind = (rawRequest as { kind?: unknown }).kind;
          if (rawKind === "svg") {
            throw new Error("Use save_svg_asset for SVG exports");
          }
          if (
            rawKind !== "text" &&
            rawKind !== "math_inline" &&
            rawKind !== "math_block"
          ) {
            throw new Error(
              `Tipo de conversão inválido em transcribe_strokes: ${String(rawKind)}`,
            );
          }
          const request = rawRequest as ConversionRequest;
          assertSafeRelPath(request.noteRelPath, "request.noteRelPath");
          if (options.requireModelsReadyForOcr && !modelStatus.ready) {
            throw new Error("Modelos ONNX não instalados.");
          }
          const penStrokes = request.strokes.filter(
            (s) => s.tool !== "highlighter",
          );
          if (penStrokes.length === 0) {
            throw new Error(
              "Nenhum traço de caneta válido para transcrição (marca-texto ignorado).",
            );
          }

          let rawCandidate: string;
          if (mockOcrResolver) {
            rawCandidate = mockOcrResolver(request);
          } else if (request.kind === "text") {
            rawCandidate = `Texto manuscrito (${penStrokes.length} traços)`;
          } else if (request.kind === "math_inline") {
            rawCandidate = "\\int_0^1 x^2 \\, dx";
          } else {
            rawCandidate =
              "\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}";
          }

          const { cleaned, warnings } = sanitizeLatexAndBalanceBraces(
            rawCandidate,
            request.kind,
          );

          let formattedMarkdown = cleaned;
          if (request.kind === "math_inline") {
            formattedMarkdown = `$${cleaned}$`;
          } else if (request.kind === "math_block") {
            formattedMarkdown = `$$\n${cleaned}\n$$`;
          }

          return {
            kind: request.kind,
            rawOutput: cleaned,
            formattedMarkdown,
            warnings,
            elapsedMs: 12 + penStrokes.length,
          } satisfies ConversionResponse;
        }

        default:
          throw new Error(`Comando IPC não mockado: ${cmd}`);
      }
    },
    { shouldMockEvents: true },
  );

  return {
    getState: () => ({
      vaultOpened,
      vaultPath,
      folders: Array.from(folders).sort(),
      notes: new Map(
        Array.from(notes.entries()).map(([k, v]) => [k, { ...v }]),
      ),
      sidecars: new Map(sidecars),
      svgAssets: new Map(svgAssets),
      workspaceJson: structuredClone(workspaceJson),
      appConfigJson: structuredClone(appConfigJson),
      modelsManifest: structuredClone(modelsManifest),
      modelStatus: structuredClone(modelStatus),
    }),
    getInvocations: (cmdFilter?: string) =>
      cmdFilter
        ? invocations.filter((inv) => inv.cmd === cmdFilter)
        : [...invocations],
    clearInvocations: () => {
      invocations.length = 0;
    },
    setFault: (cmd: string, fault: FaultInjector | null) => {
      if (fault === null) {
        faults.delete(cmd);
      } else {
        faults.set(cmd, fault);
      }
    },
    setLatency: (cmd: string, ms: number) => {
      if (ms <= 0) {
        latencies.delete(cmd);
      } else {
        latencies.set(cmd, ms);
      }
    },
    setDialogSelection: (selection: string | string[] | null) => {
      dialogSelection = selection;
    },
    setMockOcrResolver: (resolver: MockOcrFn | null) => {
      mockOcrResolver = resolver;
    },
    injectCorruptSidecar: (noteRelPath: string, rawJson: string) => {
      const norm = assertSafeRelPath(noteRelPath, "noteRelPath");
      sidecars.set(encodeSidecarPath(norm), rawJson);
    },
    registerModelPack: (pack: OfflineModelPackFixture) => {
      modelPacks.set(pack.zipPath, pack);
    },
    emitDownloadProgress: async (payload: ModelDownloadProgress) => {
      await emit(MODEL_DOWNLOAD_PROGRESS_EVENT, payload);
    },
    dispose: () => {
      clearMocks();
      if (typeof window !== "undefined") {
        delete (window as { __TAURI_INTERNALS__?: unknown })
          .__TAURI_INTERNALS__;
        delete (window as { __TAURI_EVENT_PLUGIN_INTERNALS__?: unknown })
          .__TAURI_EVENT_PLUGIN_INTERNALS__;
      }
    },
  };
}
