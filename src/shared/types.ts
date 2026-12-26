export type PenColorRole = "neutral" | "blue" | "red" | "green" | "amber";
export type ToolKind = "pen" | "highlighter" | "eraser" | "lasso";
export type StrokeTool = "pen" | "highlighter";
export type BackgroundPattern = "dots" | "grid" | "lines" | "blank";
export type ConversionKind = "text" | "math_inline" | "math_block" | "svg";
export type TranscriptionKind = Exclude<ConversionKind, "svg">;
export type ExecutionProviderKind = "DirectML" | "CPU" | "Uninitialized";
export type ModelId = "text_ocr" | "math_ocr";
export type ModelDownloadStage = "downloading" | "verifying" | "ready";

export const MODEL_DOWNLOAD_PROGRESS_EVENT = "model-download-progress" as const;

export interface StrokePoint {
  x: number;
  y: number;
  pressure: number;
  t: number;
}

export interface Stroke {
  id: string;
  tool: StrokeTool;
  colorRole: PenColorRole;
  baseWidth: number;
  points: StrokePoint[];
  bbox: [number, number, number, number];
  converted: boolean;
}

export interface Viewport {
  scrollTop: number;
  zoom: number;
}

export interface NoteSidecar {
  schemaVersion: 1;
  noteRelPath: string;
  canvasHeight: number;
  background: BackgroundPattern;
  viewport: Viewport;
  strokes: Stroke[];
  updatedAt: string;
}

export interface VaultNode {
  name: string;
  relPath: string;
  isDir: boolean;
  children?: VaultNode[];
}

export interface NotePayload {
  relPath: string;
  markdown: string;
  sidecar: NoteSidecar;
}

export interface SearchHit {
  relPath: string;
  title: string;
  snippet: string;
  lineNumber?: number;
}

export interface ConversionRequest {
  noteRelPath: string;
  kind: TranscriptionKind;
  strokes: Stroke[];
}

export interface ConversionResponse {
  kind: TranscriptionKind;
  rawOutput: string;
  formattedMarkdown: string;
  warnings: string[];
  elapsedMs: number;
}

export interface InstalledModelInfo {
  id: ModelId;
  name: string;
  installed: boolean;
  sizeBytes: number;
}

export interface ModelBundleStatus {
  ready: boolean;
  modelsDir: string;
  executionProvider: ExecutionProviderKind;
  installedModels: InstalledModelInfo[];
}

export interface ModelDownloadProgress {
  modelId: string;
  downloadedBytes: number;
  totalBytes: number;
  stage: ModelDownloadStage;
}

export interface AppConfig {
  lastVaultPath?: string | null;
  allowMouseDrawing?: boolean;
  modelVersion?: "v1" | "v2";
}

export interface WorkspaceState {
  lastNoteRelPath?: string | null;
  viewMode: "canvas" | "split" | "editor";
  splitRatio: number;
  theme: "light" | "dark";
  highlightConverted: boolean;
}
