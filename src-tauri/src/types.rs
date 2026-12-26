use chrono::Utc;
use serde::{Deserialize, Serialize};

pub const MODEL_DOWNLOAD_PROGRESS_EVENT: &str = "model-download-progress";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PenColorRole {
    Neutral,
    Blue,
    Red,
    Green,
    Amber,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ToolKind {
    Pen,
    Highlighter,
    Eraser,
    Lasso,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StrokeTool {
    Pen,
    Highlighter,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BackgroundPattern {
    Dots,
    Grid,
    Lines,
    Blank,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConversionKind {
    Text,
    MathInline,
    MathBlock,
    Svg,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ExecutionProviderKind {
    #[serde(rename = "DirectML")]
    DirectML,
    #[serde(rename = "CPU")]
    Cpu,
    #[serde(rename = "Uninitialized")]
    Uninitialized,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelId {
    TextOcr,
    MathOcr,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModelDownloadStage {
    Downloading,
    Verifying,
    Ready,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StrokePoint {
    pub x: f64,
    pub y: f64,
    pub pressure: f64,
    pub t: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stroke {
    pub id: String,
    pub tool: StrokeTool,
    pub color_role: PenColorRole,
    pub base_width: f64,
    pub points: Vec<StrokePoint>,
    pub bbox: [f64; 4],
    pub converted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Viewport {
    pub scroll_top: f64,
    pub zoom: f64,
}

impl Default for Viewport {
    fn default() -> Self {
        Self {
            scroll_top: 0.0,
            zoom: 1.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSidecar {
    pub schema_version: u32,
    pub note_rel_path: String,
    pub canvas_height: f64,
    pub background: BackgroundPattern,
    pub viewport: Viewport,
    pub strokes: Vec<Stroke>,
    pub updated_at: String,
}

impl NoteSidecar {
    pub fn default_for(note_rel_path: impl Into<String>) -> Self {
        Self {
            schema_version: 1,
            note_rel_path: note_rel_path.into(),
            canvas_height: 1600.0,
            background: BackgroundPattern::Dots,
            viewport: Viewport::default(),
            strokes: Vec::new(),
            updated_at: Utc::now().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultNode {
    pub name: String,
    pub rel_path: String,
    pub is_dir: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<VaultNode>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotePayload {
    pub rel_path: String,
    pub markdown: String,
    pub sidecar: NoteSidecar,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub rel_path: String,
    pub title: String,
    pub snippet: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_number: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionRequest {
    pub note_rel_path: String,
    pub kind: ConversionKind,
    pub strokes: Vec<Stroke>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionResponse {
    pub kind: ConversionKind,
    pub raw_output: String,
    pub formatted_markdown: String,
    pub warnings: Vec<String>,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledModelInfo {
    pub id: ModelId,
    pub name: String,
    pub installed: bool,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelBundleStatus {
    pub ready: bool,
    pub models_dir: String,
    pub execution_provider: ExecutionProviderKind,
    pub installed_models: Vec<InstalledModelInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDownloadProgress {
    pub model_id: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub stage: ModelDownloadStage,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_vault_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_mouse_drawing: Option<bool>,
    /// Active model bundle version ("v1" | "v2"). Defaults to "v1" when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_note_rel_path: Option<String>,
    #[serde(default = "default_view_mode")]
    pub view_mode: String,
    #[serde(default = "default_split_ratio")]
    pub split_ratio: f64,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_highlight_converted")]
    pub highlight_converted: bool,
}

fn default_view_mode() -> String {
    "split".to_string()
}

fn default_split_ratio() -> f64 {
    0.5
}

fn default_theme() -> String {
    "light".to_string()
}

fn default_highlight_converted() -> bool {
    true
}

impl Default for WorkspaceState {
    fn default() -> Self {
        Self {
            last_note_rel_path: None,
            view_mode: default_view_mode(),
            split_ratio: default_split_ratio(),
            theme: default_theme(),
            highlight_converted: default_highlight_converted(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn enum_wire_formats_match_typescript_contracts() {
        assert_eq!(
            serde_json::to_value(PenColorRole::Neutral).unwrap(),
            json!("neutral")
        );
        assert_eq!(
            serde_json::to_value(ToolKind::Lasso).unwrap(),
            json!("lasso")
        );
        assert_eq!(
            serde_json::to_value(BackgroundPattern::Dots).unwrap(),
            json!("dots")
        );
        assert_eq!(
            serde_json::to_value(ConversionKind::Text).unwrap(),
            json!("text")
        );
        assert_eq!(
            serde_json::to_value(ConversionKind::MathInline).unwrap(),
            json!("math_inline")
        );
        assert_eq!(
            serde_json::to_value(ConversionKind::MathBlock).unwrap(),
            json!("math_block")
        );
        assert_eq!(
            serde_json::to_value(ConversionKind::Svg).unwrap(),
            json!("svg")
        );
        assert_eq!(
            serde_json::to_value(ModelId::TextOcr).unwrap(),
            json!("text_ocr")
        );
        assert_eq!(
            serde_json::to_value(ModelId::MathOcr).unwrap(),
            json!("math_ocr")
        );
        assert_eq!(
            serde_json::to_value(ExecutionProviderKind::DirectML).unwrap(),
            json!("DirectML")
        );
        assert_eq!(
            serde_json::to_value(ExecutionProviderKind::Cpu).unwrap(),
            json!("CPU")
        );
        assert_eq!(
            serde_json::to_value(ExecutionProviderKind::Uninitialized).unwrap(),
            json!("Uninitialized")
        );
        assert_eq!(
            serde_json::to_value(ModelDownloadStage::Downloading).unwrap(),
            json!("downloading")
        );
    }

    #[test]
    fn note_payload_round_trip_preserves_exact_camel_case_keys() {
        let ts_json = json!({
            "relPath": "Calculo-I/Limites.md",
            "markdown": "# Limites\n",
            "sidecar": {
                "schemaVersion": 1,
                "noteRelPath": "Calculo-I/Limites.md",
                "canvasHeight": 1600.0,
                "background": "dots",
                "viewport": {
                    "scrollTop": 120.5,
                    "zoom": 1.25
                },
                "strokes": [
                    {
                        "id": "stroke-1",
                        "tool": "pen",
                        "colorRole": "neutral",
                        "baseWidth": 2.5,
                        "points": [
                            { "x": 10.0, "y": 20.0, "pressure": 0.5, "t": 0.0 }
                        ],
                        "bbox": [10.0, 20.0, 10.0, 20.0],
                        "converted": false
                    }
                ],
                "updatedAt": "2026-11-29T00:00:00Z"
            }
        });

        let payload: NotePayload = serde_json::from_value(ts_json.clone()).unwrap();
        let serialized = serde_json::to_value(&payload).unwrap();
        assert_eq!(serialized, ts_json);
    }

    #[test]
    fn vault_node_and_search_hit_omit_none_optionals() {
        let file_node = VaultNode {
            name: "Limites.md".to_string(),
            rel_path: "Calculo-I/Limites.md".to_string(),
            is_dir: false,
            children: None,
        };
        let file_val: Value = serde_json::to_value(&file_node).unwrap();
        assert!(file_val.get("children").is_none());
        assert_eq!(file_val.get("isDir").unwrap(), &json!(false));
        assert_eq!(
            file_val.get("relPath").unwrap(),
            &json!("Calculo-I/Limites.md")
        );

        let hit = SearchHit {
            rel_path: "Limites.md".to_string(),
            title: "Limites".to_string(),
            snippet: "lim x -> 0".to_string(),
            line_number: None,
        };
        let hit_val: Value = serde_json::to_value(&hit).unwrap();
        assert!(hit_val.get("lineNumber").is_none());

        let hit_with_line: SearchHit = serde_json::from_value(json!({
            "relPath": "Limites.md",
            "title": "Limites",
            "snippet": "lim x -> 0",
            "lineNumber": 12
        }))
        .unwrap();
        assert_eq!(hit_with_line.line_number, Some(12));
    }

    #[test]
    fn conversion_and_model_types_round_trip_wire_format() {
        let req_json = json!({
            "noteRelPath": "Calculo-I/Limites.md",
            "kind": "math_inline",
            "strokes": []
        });
        let req: ConversionRequest = serde_json::from_value(req_json.clone()).unwrap();
        assert_eq!(serde_json::to_value(&req).unwrap(), req_json);

        let resp_json = json!({
            "kind": "math_block",
            "rawOutput": "\\int_0^1 x^2 dx",
            "formattedMarkdown": "$$\n\\int_0^1 x^2 dx\n$$",
            "warnings": [],
            "elapsedMs": 42
        });
        let resp: ConversionResponse = serde_json::from_value(resp_json.clone()).unwrap();
        assert_eq!(serde_json::to_value(&resp).unwrap(), resp_json);

        let status_json = json!({
            "ready": false,
            "modelsDir": "C:\\Users\\test\\AppData\\Local\\InkMD\\models\\v1",
            "executionProvider": "DirectML",
            "installedModels": [
                {
                    "id": "text_ocr",
                    "name": "Text OCR",
                    "installed": false,
                    "sizeBytes": 0
                },
                {
                    "id": "math_ocr",
                    "name": "Math OCR",
                    "installed": false,
                    "sizeBytes": 0
                }
            ]
        });
        let status: ModelBundleStatus = serde_json::from_value(status_json.clone()).unwrap();
        assert_eq!(serde_json::to_value(&status).unwrap(), status_json);

        let progress_json = json!({
            "modelId": "math_ocr",
            "downloadedBytes": 512,
            "totalBytes": 1024,
            "stage": "verifying"
        });
        let progress: ModelDownloadProgress =
            serde_json::from_value(progress_json.clone()).unwrap();
        assert_eq!(serde_json::to_value(&progress).unwrap(), progress_json);
    }
}
