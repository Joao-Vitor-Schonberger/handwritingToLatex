//! Offline plain-text handwriting recognition adapter for Windows Ink
//! (`Windows.UI.Input.Inking.InkRecognizerContainer`).
//!
//! Operates directly on normalized vector strokes (`x, y, pressure, t`) without
//! rasterizing to an image or loading `onnxruntime.dll`.

use serde::Serialize;

use crate::types::{ExecutionProviderKind, Stroke, StrokeTool};

use super::{InferenceError, TranscriptionEngine};

pub const MAX_WINDOWS_INK_STROKES: usize = 512;

/// Normalized vector stroke ready to be passed to WinRT `InkStrokeBuilder`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct NormalizedInkPoint {
    pub x: f32,
    pub y: f32,
    pub pressure: f32,
    /// Monotonically non-decreasing timestamp in milliseconds from gesture start.
    pub t_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct NormalizedInkStroke {
    pub points: Vec<NormalizedInkPoint>,
}

/// Converts canvas pen strokes into origin-relative, monotonic strokes safe for WinRT.
pub fn normalize_strokes_for_windows_ink(
    strokes: &[Stroke],
) -> Result<Vec<NormalizedInkStroke>, InferenceError> {
    let pen_strokes: Vec<&Stroke> = strokes
        .iter()
        .filter(|s| s.tool == StrokeTool::Pen && !s.points.is_empty())
        .collect();

    if pen_strokes.is_empty() {
        return Err(InferenceError::EmptySelection);
    }
    if pen_strokes.len() > MAX_WINDOWS_INK_STROKES {
        return Err(InferenceError::Rasterization(format!(
            "Seleção excede o limite de {MAX_WINDOWS_INK_STROKES} traços para Windows Ink"
        )));
    }

    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut min_t = f64::INFINITY;

    for stroke in &pen_strokes {
        for p in &stroke.points {
            if p.x.is_finite() && p.y.is_finite() {
                min_x = min_x.min(p.x);
                min_y = min_y.min(p.y);
            }
            if p.t.is_finite() {
                min_t = min_t.min(p.t);
            }
        }
    }

    if !min_x.is_finite() || !min_y.is_finite() {
        return Err(InferenceError::EmptySelection);
    }
    let t_origin = if min_t.is_finite() { min_t } else { 0.0 };

    let mut out = Vec::with_capacity(pen_strokes.len());
    let mut last_t_ms: u64 = 0;

    for stroke in &pen_strokes {
        let mut pts = Vec::with_capacity(stroke.points.len());
        for p in &stroke.points {
            if !p.x.is_finite() || !p.y.is_finite() {
                continue;
            }
            let raw_t = if p.t.is_finite() {
                (p.t - t_origin).max(0.0).round() as u64
            } else {
                last_t_ms
            };
            let t_ms = raw_t.max(last_t_ms);
            last_t_ms = t_ms;

            let pressure = if p.pressure.is_finite() && p.pressure > 0.0 {
                (p.pressure as f32).clamp(0.01, 1.0)
            } else {
                0.5
            };

            pts.push(NormalizedInkPoint {
                x: (p.x - min_x).max(0.0) as f32 + 10.0,
                y: (p.y - min_y).max(0.0) as f32 + 10.0,
                pressure,
                t_ms,
            });
        }
        if !pts.is_empty() {
            out.push(NormalizedInkStroke { points: pts });
        }
    }

    if out.is_empty() {
        return Err(InferenceError::EmptySelection);
    }

    Ok(out)
}

#[cfg(windows)]
const WINDOWS_INK_PS_SCRIPT: &str = r#"
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$json = [Console]::In.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($json)) { exit 0 }
$strokes = $json | ConvertFrom-Json
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
[Windows.UI.Input.Inking.InkRecognizerContainer, Windows.UI.Input.Inking, ContentType=WindowsRuntime] | Out-Null
[Windows.UI.Input.Inking.InkStrokeContainer, Windows.UI.Input.Inking, ContentType=WindowsRuntime] | Out-Null
[Windows.UI.Input.Inking.InkStrokeBuilder, Windows.UI.Input.Inking, ContentType=WindowsRuntime] | Out-Null
[Windows.UI.Input.Inking.InkPoint, Windows.UI.Input.Inking, ContentType=WindowsRuntime] | Out-Null

$strokeContainer = New-Object Windows.UI.Input.Inking.InkStrokeContainer
$builder = New-Object Windows.UI.Input.Inking.InkStrokeBuilder
$pointType = [Windows.UI.Input.Inking.InkPoint].GetConstructors()[0].GetParameters()[0].ParameterType

foreach ($s in $strokes) {
  $pts = New-Object 'System.Collections.Generic.List[Windows.UI.Input.Inking.InkPoint]'
  foreach ($p in $s.points) {
    $pt = [System.Activator]::CreateInstance($pointType, @([double]$p.x, [double]$p.y))
    $pts.Add([Windows.UI.Input.Inking.InkPoint]::new($pt, [float]$p.pressure))
  }
  if ($pts.Count -gt 0) {
    $strokeContainer.AddStroke($builder.CreateStrokeFromInkPoints($pts, [System.Numerics.Matrix3x2]::Identity))
  }
}

$rec = New-Object Windows.UI.Input.Inking.InkRecognizerContainer
$recognizers = @($rec.GetRecognizers())
if ($recognizers.Count -eq 0) {
  Write-Error "NO_RECOGNIZER"
  exit 2
}
$ptRec = $recognizers | Where-Object { $_.Name -match 'Portugu|pt-BR' } | Select-Object -First 1
if ($null -ne $ptRec) {
  $rec.SetDefaultRecognizer($ptRec)
}

$op = $rec.RecognizeAsync($strokeContainer, [Windows.UI.Input.Inking.InkRecognitionTarget]::All)
$netTask = $asTaskGeneric.MakeGenericMethod([System.Collections.Generic.IReadOnlyList[Windows.UI.Input.Inking.InkRecognitionResult]]).Invoke($null, @($op))
$netTask.Wait(15000) | Out-Null
$words = @()
foreach ($item in $netTask.Result) {
  $cands = @($item.GetTextCandidates())
  if ($cands.Count -gt 0 -and -not [string]::IsNullOrWhiteSpace($cands[0])) {
    $words += $cands[0]
  }
}
[Console]::Out.Write(($words -join ' '))
"#;

#[derive(Debug, Clone, Default)]
pub struct WindowsInkTextEngine {
    /// Optional preferred BCP-47 tag (e.g. "pt-BR" or "en-US").
    pub preferred_language: Option<String>,
}

impl WindowsInkTextEngine {
    pub fn new(preferred_language: Option<String>) -> Self {
        Self { preferred_language }
    }
}

impl TranscriptionEngine for WindowsInkTextEngine {
    fn provider_name(&self) -> &'static str {
        "CPU"
    }

    fn execution_provider(&self) -> ExecutionProviderKind {
        ExecutionProviderKind::Cpu
    }

    fn transcribe_text(&self, strokes: &[Stroke]) -> Result<String, InferenceError> {
        let normalized = normalize_strokes_for_windows_ink(strokes)?;

        #[cfg(windows)]
        {
            use std::io::Write;
            use std::os::windows::process::CommandExt;
            use std::process::{Command, Stdio};

            let payload = serde_json::to_string(&normalized).map_err(|e| {
                InferenceError::Ort(format!("Falha ao serializar traços para Windows Ink: {e}"))
            })?;

            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let mut child = Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    WINDOWS_INK_PS_SCRIPT,
                ])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| {
                    InferenceError::RuntimeLoad(format!(
                        "Falha ao iniciar Windows Ink (powershell): {e}"
                    ))
                })?;

            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(payload.as_bytes());
            }

            let output = child.wait_with_output().map_err(|e| {
                InferenceError::Ort(format!("Falha ao aguardar Windows Ink: {e}"))
            })?;

            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                if stderr.contains("NO_RECOGNIZER") {
                    return Err(InferenceError::LanguagePackMissing(
                        "Nenhum reconhecedor de escrita à mão do Windows instalado. Baixe o pacote Português (Brasil) em Configurações > Hora e idioma > Idioma e região.".to_string(),
                    ));
                }
                return Err(InferenceError::Ort(format!(
                    "Windows Ink falhou: {stderr}"
                )));
            }

            let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
            return Ok(text);
        }

        #[cfg(not(windows))]
        {
            let _ = normalized;
            Err(InferenceError::LanguagePackMissing(
                "Windows Ink está disponível apenas no Windows.".to_string(),
            ))
        }
    }

    fn transcribe_math(&self, _strokes: &[Stroke]) -> Result<String, InferenceError> {
        Err(InferenceError::UnsupportedConversionKind)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{PenColorRole, StrokePoint};

    fn sample_stroke(points: Vec<StrokePoint>) -> Stroke {
        Stroke {
            id: "s1".to_string(),
            tool: StrokeTool::Pen,
            color_role: PenColorRole::Neutral,
            base_width: 2.5,
            points,
            bbox: [0.0, 0.0, 100.0, 50.0],
            converted: false,
        }
    }

    #[test]
    fn normalizes_origin_pressure_and_monotonic_timestamps() {
        let s = sample_stroke(vec![
            StrokePoint {
                x: 50.0,
                y: 80.0,
                pressure: -1.0,
                t: 100.0,
            },
            StrokePoint {
                x: 70.0,
                y: 95.0,
                pressure: 1.8,
                t: 90.0,
            },
        ]);

        let out = normalize_strokes_for_windows_ink(&[s]).unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].points[0].x, 10.0);
        assert_eq!(out[0].points[0].y, 10.0);
        assert_eq!(out[0].points[0].pressure, 0.5);
        assert_eq!(out[0].points[0].t_ms, 10);
        assert_eq!(out[0].points[1].pressure, 1.0);
        assert_eq!(out[0].points[1].t_ms, 10);
    }

    #[test]
    fn rejects_empty_and_highlighter_only_selections() {
        let hl = Stroke {
            tool: StrokeTool::Highlighter,
            ..sample_stroke(vec![StrokePoint {
                x: 10.0,
                y: 10.0,
                pressure: 0.5,
                t: 0.0,
            }])
        };
        assert!(matches!(
            normalize_strokes_for_windows_ink(&[hl]).unwrap_err(),
            InferenceError::EmptySelection
        ));
    }
}
