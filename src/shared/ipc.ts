import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  MODEL_DOWNLOAD_PROGRESS_EVENT,
  type AppConfig,
  type ConversionRequest,
  type ConversionResponse,
  type ModelBundleStatus,
  type ModelDownloadProgress,
  type NotePayload,
  type NoteSidecar,
  type SearchHit,
  type VaultNode,
  type WorkspaceState,
} from "./types";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in window &&
    Boolean((window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

interface MockState {
  vaultOpened: boolean;
  notes: Map<string, NotePayload>;
  folders: Set<string>;
  svgAssets: Map<string, string>;
  modelStatus: ModelBundleStatus;
  progressListeners: Set<(progress: ModelDownloadProgress) => void>;
}

function defaultSidecar(noteRelPath: string): NoteSidecar {
  return {
    schemaVersion: 1,
    noteRelPath,
    canvasHeight: 1600,
    background: "dots",
    viewport: {
      scrollTop: 0,
      zoom: 1.0,
    },
    strokes: [],
    updatedAt: new Date().toISOString(),
  };
}

function createInitialMockState(): MockState {
  const notes = new Map<string, NotePayload>();
  notes.set("Boas-Vindas.md", {
    relPath: "Boas-Vindas.md",
    markdown: "# Boas-Vindas ao InkMD\n\nEscreva com a caneta à esquerda e edite Markdown + LaTeX à direita.\n\n$E = mc^2$\n",
    sidecar: defaultSidecar("Boas-Vindas.md"),
  });
  notes.set("Calculo-I/Limites.md", {
    relPath: "Calculo-I/Limites.md",
    markdown: "# Limites\n\n$$\n\\lim_{x \\to 0} \\frac{\\sin(x)}{x} = 1\n$$\n",
    sidecar: defaultSidecar("Calculo-I/Limites.md"),
  });

  return {
    vaultOpened: false,
    notes,
    folders: new Set<string>(["Calculo-I"]),
    svgAssets: new Map<string, string>(),
    modelStatus: {
      ready: false,
      modelsDir: "mock://localappdata/InkMD/models/v1",
      executionProvider: "Uninitialized",
      installedModels: [
        {
          id: "text_ocr",
          name: "Handwritten Text OCR (Stub)",
          installed: false,
          sizeBytes: 0,
        },
        {
          id: "math_ocr",
          name: "Handwritten Math HMER (Stub)",
          installed: false,
          sizeBytes: 0,
        },
      ],
    },
    progressListeners: new Set(),
  };
}

let mockState: MockState = createInitialMockState();

export function resetMockIpcState(): void {
  mockState = createInitialMockState();
}

function normalizeRelPath(relPath: string): string {
  const trimmed = relPath.trim();
  if (!trimmed || trimmed.includes("\0") || /(%2e|%2f|%5c|%00)/i.test(trimmed)) {
    throw new Error(`Caminho relativo inválido: '${relPath}'`);
  }
  const normalized = trimmed.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  const segments = normalized.split("/");
  if (
    !normalized ||
    segments.some(
      (seg) => !seg || seg === "." || seg === ".." || seg.includes(":"),
    )
  ) {
    throw new Error(`Travessia de caminho não permitida: '${relPath}'`);
  }
  return normalized;
}

function ensureParentFolders(relPath: string): void {
  const parts = relPath.split("/");
  for (let i = 1; i < parts.length; i += 1) {
    mockState.folders.add(parts.slice(0, i).join("/"));
  }
}

function buildMockVaultTree(): VaultNode[] {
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
      const parentPath = parts.slice(0, -1).join("/");
      const parent = getOrCreateDir(parentPath);
      parent.children?.push(node);
    }
    return node;
  };

  for (const folder of Array.from(mockState.folders).sort()) {
    if (folder) {
      getOrCreateDir(folder);
    }
  }

  for (const note of Array.from(mockState.notes.values()).sort((a, b) =>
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

function emitMockProgress(progress: ModelDownloadProgress): void {
  for (const listener of mockState.progressListeners) {
    listener(progress);
  }
}

export async function openVault(vaultPath: string): Promise<VaultNode[]> {
  if (isTauriRuntime()) {
    return invoke<VaultNode[]>("open_vault", { vaultPath });
  }
  if (!vaultPath.trim()) {
    throw new Error("Caminho do Vault inválido.");
  }
  mockState.vaultOpened = true;
  return buildMockVaultTree();
}

export async function loadNote(relPath: string): Promise<NotePayload> {
  if (isTauriRuntime()) {
    return invoke<NotePayload>("load_note", { relPath });
  }
  const norm = normalizeRelPath(relPath);
  const note = mockState.notes.get(norm);
  if (!note) {
    throw new Error(`Nota não encontrada: ${norm}`);
  }
  return structuredClone(note);
}

export async function saveMarkdown(
  relPath: string,
  markdown: string,
): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("save_markdown", { relPath, markdown });
  }
  const norm = normalizeRelPath(relPath);
  const existing = mockState.notes.get(norm);
  if (!existing) {
    ensureParentFolders(norm);
    mockState.notes.set(norm, {
      relPath: norm,
      markdown,
      sidecar: defaultSidecar(norm),
    });
    return;
  }
  existing.markdown = markdown;
  existing.sidecar.updatedAt = new Date().toISOString();
}

export async function saveSidecar(
  relPath: string,
  sidecar: NoteSidecar,
): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("save_sidecar", { relPath, sidecar });
  }
  const norm = normalizeRelPath(relPath);
  const existing = mockState.notes.get(norm);
  const nextSidecar: NoteSidecar = {
    ...structuredClone(sidecar),
    noteRelPath: norm,
    updatedAt: new Date().toISOString(),
  };
  if (!existing) {
    ensureParentFolders(norm);
    mockState.notes.set(norm, {
      relPath: norm,
      markdown: "",
      sidecar: nextSidecar,
    });
    return;
  }
  existing.sidecar = nextSidecar;
}

export async function createNote(relPath: string): Promise<NotePayload> {
  if (isTauriRuntime()) {
    return invoke<NotePayload>("create_note", { relPath });
  }
  const norm = normalizeRelPath(relPath);
  if (mockState.notes.has(norm)) {
    throw new Error(`Nota já existe: ${norm}`);
  }
  ensureParentFolders(norm);
  const payload: NotePayload = {
    relPath: norm,
    markdown: "",
    sidecar: defaultSidecar(norm),
  };
  mockState.notes.set(norm, payload);
  return structuredClone(payload);
}

export async function createFolder(relPath: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("create_folder", { relPath });
  }
  const norm = normalizeRelPath(relPath);
  if (!norm) {
    throw new Error("Nome de pasta inválido.");
  }
  ensureParentFolders(`${norm}/placeholder`);
}

export async function renameEntry(
  oldRelPath: string,
  newRelPath: string,
): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("rename_entry", { oldRelPath, newRelPath });
  }
  const oldNorm = normalizeRelPath(oldRelPath);
  const newNorm = normalizeRelPath(newRelPath);

  if (mockState.notes.has(oldNorm)) {
    const note = mockState.notes.get(oldNorm)!;
    mockState.notes.delete(oldNorm);
    ensureParentFolders(newNorm);
    note.relPath = newNorm;
    note.sidecar.noteRelPath = newNorm;
    note.sidecar.updatedAt = new Date().toISOString();
    mockState.notes.set(newNorm, note);
    return;
  }

  const folderPrefix = `${oldNorm}/`;
  let foundFolder = mockState.folders.delete(oldNorm);
  if (foundFolder) {
    ensureParentFolders(`${newNorm}/placeholder`);
  }

  for (const folder of Array.from(mockState.folders)) {
    if (folder.startsWith(folderPrefix)) {
      foundFolder = true;
      mockState.folders.delete(folder);
      mockState.folders.add(`${newNorm}/${folder.slice(folderPrefix.length)}`);
    }
  }

  for (const [key, note] of Array.from(mockState.notes.entries())) {
    if (key.startsWith(folderPrefix)) {
      foundFolder = true;
      mockState.notes.delete(key);
      const updatedRel = `${newNorm}/${key.slice(folderPrefix.length)}`;
      note.relPath = updatedRel;
      note.sidecar.noteRelPath = updatedRel;
      note.sidecar.updatedAt = new Date().toISOString();
      mockState.notes.set(updatedRel, note);
    }
  }

  if (!foundFolder) {
    throw new Error(`Entrada não encontrada: ${oldNorm}`);
  }
}

export async function deleteEntry(relPath: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("delete_entry", { relPath });
  }
  const norm = normalizeRelPath(relPath);
  if (mockState.notes.delete(norm)) {
    return;
  }

  const folderPrefix = `${norm}/`;
  let deleted = mockState.folders.delete(norm);
  for (const folder of Array.from(mockState.folders)) {
    if (folder.startsWith(folderPrefix)) {
      deleted = true;
      mockState.folders.delete(folder);
    }
  }
  for (const key of Array.from(mockState.notes.keys())) {
    if (key.startsWith(folderPrefix)) {
      deleted = true;
      mockState.notes.delete(key);
    }
  }
  if (!deleted) {
    throw new Error(`Entrada não encontrada: ${norm}`);
  }
}

export async function searchVault(query: string): Promise<SearchHit[]> {
  if (isTauriRuntime()) {
    return invoke<SearchHit[]>("search_vault", { query });
  }
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [];
  }
  const hits: SearchHit[] = [];
  for (const note of mockState.notes.values()) {
    const fileName = note.relPath.split("/").pop() ?? note.relPath;
    const title = fileName.replace(/\.md$/i, "");
    if (title.toLowerCase().includes(needle)) {
      hits.push({
        relPath: note.relPath,
        title,
        snippet: note.markdown.split("\n")[0] || title,
      });
    } else {
      const lines = note.markdown.split("\n");
      for (let idx = 0; idx < lines.length; idx += 1) {
        if (lines[idx].toLowerCase().includes(needle)) {
          hits.push({
            relPath: note.relPath,
            title,
            snippet: lines[idx].trim(),
            lineNumber: idx + 1,
          });
          break;
        }
      }
    }
    if (hits.length >= 50) {
      break;
    }
  }
  return hits;
}

export async function listWikilinkTargets(): Promise<string[]> {
  if (isTauriRuntime()) {
    return invoke<string[]>("list_wikilink_targets");
  }
  return Array.from(mockState.notes.keys())
    .map((p) => p.replace(/\.md$/i, ""))
    .sort();
}

export async function saveSvgAsset(
  noteRelPath: string,
  svgContent: string,
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("save_svg_asset", { noteRelPath, svgContent });
  }
  const norm = normalizeRelPath(noteRelPath);
  const slug = (norm.split("/").pop() ?? "nota")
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
  const dir = norm.includes("/") ? norm.slice(0, norm.lastIndexOf("/")) : "";
  const fullKey = dir ? `${dir}/${assetRel}` : assetRel;
  mockState.svgAssets.set(fullKey, svgContent);
  return `![[${assetRel}]]`;
}

export async function getModelStatus(): Promise<ModelBundleStatus> {
  if (isTauriRuntime()) {
    return invoke<ModelBundleStatus>("get_model_status");
  }
  return structuredClone(mockState.modelStatus);
}

export async function downloadModels(): Promise<ModelBundleStatus> {
  if (isTauriRuntime()) {
    return invoke<ModelBundleStatus>("download_models");
  }
  emitMockProgress({
    modelId: "text_ocr",
    downloadedBytes: 1024,
    totalBytes: 1024,
    stage: "downloading",
  });
  emitMockProgress({
    modelId: "text_ocr",
    downloadedBytes: 1024,
    totalBytes: 1024,
    stage: "ready",
  });
  emitMockProgress({
    modelId: "math_ocr",
    downloadedBytes: 2048,
    totalBytes: 2048,
    stage: "verifying",
  });
  emitMockProgress({
    modelId: "math_ocr",
    downloadedBytes: 2048,
    totalBytes: 2048,
    stage: "ready",
  });
  mockState.modelStatus = {
    ready: true,
    modelsDir: mockState.modelStatus.modelsDir,
    executionProvider: "CPU",
    installedModels: [
      {
        id: "text_ocr",
        name: "Handwritten Text OCR (Stub)",
        installed: true,
        sizeBytes: 1024,
      },
      {
        id: "math_ocr",
        name: "Handwritten Math HMER (Stub)",
        installed: true,
        sizeBytes: 2048,
      },
    ],
  };
  return structuredClone(mockState.modelStatus);
}

export async function importOfflineModelPack(
  zipPath: string,
): Promise<ModelBundleStatus> {
  if (isTauriRuntime()) {
    return invoke<ModelBundleStatus>("import_offline_model_pack", { zipPath });
  }
  if (!zipPath.trim()) {
    throw new Error("Caminho do arquivo .zip inválido.");
  }
  mockState.modelStatus = {
    ready: true,
    modelsDir: mockState.modelStatus.modelsDir,
    executionProvider: "CPU",
    installedModels: [
      {
        id: "text_ocr",
        name: "Handwritten Text OCR (Offline Pack)",
        installed: true,
        sizeBytes: 1024,
      },
      {
        id: "math_ocr",
        name: "Handwritten Math HMER (Offline Pack)",
        installed: true,
        sizeBytes: 2048,
      },
    ],
  };
  return structuredClone(mockState.modelStatus);
}

export async function transcribeStrokes(
  request: ConversionRequest,
): Promise<ConversionResponse> {
  if (isTauriRuntime()) {
    return invoke<ConversionResponse>("transcribe_strokes", { request });
  }
  const count = request.strokes.length;
  if (request.kind === "text") {
    const rawOutput = `Texto manuscrito (${count} traços)`;
    return {
      kind: "text",
      rawOutput,
      formattedMarkdown: rawOutput,
      warnings: [],
      elapsedMs: 12,
    };
  }
  if (request.kind === "math_inline") {
    const rawOutput = "\\int_0^1 x^2 \\, dx";
    return {
      kind: "math_inline",
      rawOutput,
      formattedMarkdown: `$${rawOutput}$`,
      warnings: [],
      elapsedMs: 15,
    };
  }
  const rawOutput = "\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}";
  return {
    kind: "math_block",
    rawOutput,
    formattedMarkdown: `$$\n${rawOutput}\n$$`,
    warnings: [],
    elapsedMs: 18,
  };
}

export async function onModelDownloadProgress(
  handler: (progress: ModelDownloadProgress) => void,
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<ModelDownloadProgress>(MODEL_DOWNLOAD_PROGRESS_EVENT, (event) => {
      handler(event.payload);
    });
  }
  mockState.progressListeners.add(handler);
  return () => {
    mockState.progressListeners.delete(handler);
  };
}

export function resolveAssetUrl(absPath: string): string {
  if (isTauriRuntime()) {
    return convertFileSrc(absPath);
  }
  return absPath;
}

const APP_CONFIG_STORAGE_KEY = "inkmd:app_config";
const WORKSPACE_STORAGE_PREFIX = "inkmd:workspace:";

function defaultWorkspaceState(): WorkspaceState {
  return {
    lastNoteRelPath: null,
    viewMode: "split",
    splitRatio: 0.5,
    theme: "light",
    highlightConverted: true,
  };
}

function readLocalJson<T>(key: string): T | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(key);
      if (raw) {
        return JSON.parse(raw) as T;
      }
    }
  } catch {
    // Ignore storage parse/access errors.
  }
  return null;
}

function writeLocalJson(key: string, value: unknown): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Ignore storage access errors.
  }
}

export async function loadAppConfig(): Promise<AppConfig> {
  if (isTauriRuntime()) {
    try {
      const cfg = await invoke<AppConfig>("load_app_config");
      writeLocalJson(APP_CONFIG_STORAGE_KEY, cfg);
      return cfg;
    } catch {
      // Fallback to localStorage when command is unmocked in test harnesses.
    }
  }
  return readLocalJson<AppConfig>(APP_CONFIG_STORAGE_KEY) ?? {};
}

export async function saveAppConfig(config: AppConfig): Promise<void> {
  writeLocalJson(APP_CONFIG_STORAGE_KEY, config);
  if (isTauriRuntime()) {
    try {
      await invoke<void>("save_app_config", { config });
    } catch {
      // Fallback to localStorage when command is unmocked in test harnesses.
    }
  }
}

export async function loadWorkspaceState(
  vaultPath?: string | null,
): Promise<WorkspaceState> {
  const storageKey = `${WORKSPACE_STORAGE_PREFIX}${vaultPath ?? "default"}`;
  if (isTauriRuntime()) {
    try {
      const ws = await invoke<WorkspaceState>("load_workspace_state");
      writeLocalJson(storageKey, ws);
      return ws;
    } catch {
      // Fallback to localStorage when command is unmocked in test harnesses.
    }
  }
  return readLocalJson<WorkspaceState>(storageKey) ?? defaultWorkspaceState();
}

export async function saveWorkspaceState(
  workspace: WorkspaceState,
  vaultPath?: string | null,
): Promise<void> {
  const storageKey = `${WORKSPACE_STORAGE_PREFIX}${vaultPath ?? "default"}`;
  writeLocalJson(storageKey, workspace);
  if (isTauriRuntime()) {
    try {
      await invoke<void>("save_workspace_state", { workspace });
    } catch {
      // Fallback to localStorage when command is unmocked in test harnesses.
    }
  }
}

export async function cancelTranscription(): Promise<void> {
  if (isTauriRuntime()) {
    try {
      await invoke<void>("cancel_transcription");
    } catch {
      // Ignore if backend command is unavailable or no active conversion exists.
    }
  }
}
