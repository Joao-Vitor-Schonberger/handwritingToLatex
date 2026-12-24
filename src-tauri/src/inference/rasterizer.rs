use ndarray::Array4;
use tiny_skia::{Color, FillRule, LineCap, LineJoin, Paint, PathBuilder, Pixmap, Stroke as SkiaStroke, Transform};

use crate::types::{Stroke, StrokePoint, StrokeTool};

use super::InferenceError;

pub const DEFAULT_PADDING_PX: u32 = 24;
pub const TARGET_LINE_HEIGHT_PX: f32 = 56.0;
pub const MAX_RASTER_DIM_PX: u32 = 2048;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RasterizedImage {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl RasterizedImage {
    /// Converts premultiplied RGBA bitmap (white background, black ink) to NCHW `[1, 3, H, W]` f32 tensor.
    pub fn to_rgb_nchw_tensor(&self, mean: [f32; 3], std: [f32; 3]) -> Array4<f32> {
        let h = self.height as usize;
        let w = self.width as usize;
        let mut out = Array4::<f32>::zeros((1, 3, h, w));
        let safe_std = [
            if std[0].abs() < 1e-6 { 1.0 } else { std[0] },
            if std[1].abs() < 1e-6 { 1.0 } else { std[1] },
            if std[2].abs() < 1e-6 { 1.0 } else { std[2] },
        ];

        for y in 0..h {
            for x in 0..w {
                let idx = (y * w + x) * 4;
                let r = self.rgba[idx] as f32 / 255.0;
                let g = self.rgba[idx + 1] as f32 / 255.0;
                let b = self.rgba[idx + 2] as f32 / 255.0;
                out[[0, 0, y, x]] = (r - mean[0]) / safe_std[0];
                out[[0, 1, y, x]] = (g - mean[1]) / safe_std[1];
                out[[0, 2, y, x]] = (b - mean[2]) / safe_std[2];
            }
        }
        out
    }

    /// Converts premultiplied RGBA bitmap to NCHW `[1, 1, H, W]` f32 grayscale tensor in `[0.0, 1.0]`.
    pub fn to_luma_nchw_tensor(&self) -> Array4<f32> {
        self.to_luma_nchw_tensor_normalized(0.0, 1.0)
    }

    /// Converts premultiplied RGBA bitmap to NCHW `[1, 1, H, W]` f32 grayscale tensor normalized by `(luma - mean) / std`.
    pub fn to_luma_nchw_tensor_normalized(&self, mean: f32, std: f32) -> Array4<f32> {
        let h = self.height as usize;
        let w = self.width as usize;
        let mut out = Array4::<f32>::zeros((1, 1, h, w));
        let safe_std = if std.abs() < 1e-6 { 1.0 } else { std };
        for y in 0..h {
            for x in 0..w {
                let idx = (y * w + x) * 4;
                let r = self.rgba[idx] as f32;
                let g = self.rgba[idx + 1] as f32;
                let b = self.rgba[idx + 2] as f32;
                let luma = ((0.299 * r + 0.587 * g + 0.114 * b) / 255.0).clamp(0.0, 1.0);
                out[[0, 0, y, x]] = (luma - mean) / safe_std;
            }
        }
        out
    }

    /// Crops excess white margins around non-white ink pixels, leaving a clean tight `margin_px` border.
    pub fn crop_to_ink(&self, margin_px: u32) -> Self {
        if self.width == 0
            || self.height == 0
            || self.rgba.len() < (self.width as usize * self.height as usize * 4)
        {
            return self.clone();
        }

        let mut min_x = self.width;
        let mut min_y = self.height;
        let mut max_x = 0u32;
        let mut max_y = 0u32;
        let mut found = false;

        for y in 0..self.height {
            for x in 0..self.width {
                let idx = ((y * self.width + x) * 4) as usize;
                if self.rgba[idx] < 245 || self.rgba[idx + 1] < 245 || self.rgba[idx + 2] < 245 {
                    found = true;
                    min_x = min_x.min(x);
                    min_y = min_y.min(y);
                    max_x = max_x.max(x);
                    max_y = max_y.max(y);
                }
            }
        }

        if !found {
            return self.clone();
        }

        let ink_w = max_x - min_x + 1;
        let ink_h = max_y - min_y + 1;
        let out_w = ink_w.saturating_add(2 * margin_px).max(1);
        let out_h = ink_h.saturating_add(2 * margin_px).max(1);
        let mut out = vec![255u8; (out_w as usize) * (out_h as usize) * 4];

        for y in 0..ink_h {
            let src_y = min_y + y;
            let dst_y = margin_px + y;
            for x in 0..ink_w {
                let src_x = min_x + x;
                let dst_x = margin_px + x;
                let src_idx = ((src_y * self.width + src_x) * 4) as usize;
                let dst_idx = ((dst_y * out_w + dst_x) * 4) as usize;
                out[dst_idx..dst_idx + 4].copy_from_slice(&self.rgba[src_idx..src_idx + 4]);
            }
        }

        Self {
            width: out_w,
            height: out_h,
            rgba: out,
        }
    }

    /// Direct stretch resize to `(target_w, target_h)` matching Hugging Face `DeiTImageProcessor`/`TrOCRProcessor`.
    /// Uses box-area sampling when downscaling (keeping thin strokes crisp and dark) and bilinear when upscaling.
    pub fn resize_stretch(&self, target_w: u32, target_h: u32) -> Self {
        let tw = target_w.max(1);
        let th = target_h.max(1);
        let mut out = vec![255u8; (tw as usize) * (th as usize) * 4];

        if self.width == 0
            || self.height == 0
            || self.rgba.len() < (self.width as usize * self.height as usize * 4)
        {
            return Self {
                width: tw,
                height: th,
                rgba: out,
            };
        }

        let scale_x = self.width as f32 / tw as f32;
        let scale_y = self.height as f32 / th as f32;
        let downscaling_x = scale_x > 1.2;
        let downscaling_y = scale_y > 1.2;

        for dy in 0..th {
            for dx in 0..tw {
                let dst = ((dy * tw + dx) * 4) as usize;
                if downscaling_x || downscaling_y {
                    let sx0 = ((dx as f32) * scale_x).floor().max(0.0) as u32;
                    let sx1 = (((dx + 1) as f32) * scale_x)
                        .ceil()
                        .min(self.width as f32)
                        .max((sx0 + 1) as f32) as u32;
                    let sy0 = ((dy as f32) * scale_y).floor().max(0.0) as u32;
                    let sy1 = (((dy + 1) as f32) * scale_y)
                        .ceil()
                        .min(self.height as f32)
                        .max((sy0 + 1) as f32) as u32;

                    let mut acc = [0.0f32; 3];
                    let mut min_luma = [255.0f32; 3];
                    let mut count = 0.0f32;
                    for sy in sy0..sy1.min(self.height) {
                        for sx in sx0..sx1.min(self.width) {
                            let p = ((sy * self.width + sx) * 4) as usize;
                            for c in 0..3 {
                                let v = self.rgba[p + c] as f32;
                                acc[c] += v;
                                if v < min_luma[c] {
                                    min_luma[c] = v;
                                }
                            }
                            count += 1.0;
                        }
                    }
                    let inv = if count > 0.0 { 1.0 / count } else { 1.0 };
                    for c in 0..3 {
                        // Blend area average with min-ink value so thin pen strokes never fade out on downscale
                        let avg = acc[c] * inv;
                        let blended = 0.65 * avg + 0.35 * min_luma[c];
                        out[dst + c] = blended.round().clamp(0.0, 255.0) as u8;
                    }
                    out[dst + 3] = 255;
                } else {
                    let sy_f = if th == 1 {
                        0.0
                    } else {
                        (dy as f32 + 0.5) * scale_y - 0.5
                    };
                    let sy = sy_f.clamp(0.0, (self.height - 1) as f32);
                    let y0 = sy.floor() as u32;
                    let y1 = (y0 + 1).min(self.height - 1);
                    let wy = sy - y0 as f32;

                    let sx_f = if tw == 1 {
                        0.0
                    } else {
                        (dx as f32 + 0.5) * scale_x - 0.5
                    };
                    let sx = sx_f.clamp(0.0, (self.width - 1) as f32);
                    let x0 = sx.floor() as u32;
                    let x1 = (x0 + 1).min(self.width - 1);
                    let wx = sx - x0 as f32;

                    let p00 = ((y0 * self.width + x0) * 4) as usize;
                    let p10 = ((y0 * self.width + x1) * 4) as usize;
                    let p01 = ((y1 * self.width + x0) * 4) as usize;
                    let p11 = ((y1 * self.width + x1) * 4) as usize;

                    for c in 0..3 {
                        let v00 = self.rgba[p00 + c] as f32;
                        let v10 = self.rgba[p10 + c] as f32;
                        let v01 = self.rgba[p01 + c] as f32;
                        let v11 = self.rgba[p11 + c] as f32;
                        let top = v00 + (v10 - v00) * wx;
                        let bot = v01 + (v11 - v01) * wx;
                        let val = top + (bot - top) * wy;
                        out[dst + c] = val.round().clamp(0.0, 255.0) as u8;
                    }
                    out[dst + 3] = 255;
                }
            }
        }

        Self {
            width: tw,
            height: th,
            rgba: out,
        }
    }

    /// Aspect-preserving resize with pure white (`#FFFFFF`) letterbox padding to `(target_w, target_h)`.
    pub fn resize_with_white_pad(&self, target_w: u32, target_h: u32) -> Self {
        let tw = target_w.max(1);
        let th = target_h.max(1);
        let mut out = vec![255u8; (tw as usize) * (th as usize) * 4];

        if self.width == 0 || self.height == 0 || self.rgba.len() < (self.width as usize * self.height as usize * 4) {
            return Self {
                width: tw,
                height: th,
                rgba: out,
            };
        }

        let scale = (tw as f32 / self.width as f32).min(th as f32 / self.height as f32);
        let scaled_w = ((self.width as f32 * scale).round() as u32).clamp(1, tw);
        let scaled_h = ((self.height as f32 * scale).round() as u32).clamp(1, th);
        let offset_x = (tw - scaled_w) / 2;
        let offset_y = (th - scaled_h) / 2;

        for dy in 0..scaled_h {
            let sy_f = if scaled_h == 1 {
                0.0
            } else {
                (dy as f32 + 0.5) * (self.height as f32 / scaled_h as f32) - 0.5
            };
            let sy = sy_f.clamp(0.0, (self.height - 1) as f32);
            let y0 = sy.floor() as u32;
            let y1 = (y0 + 1).min(self.height - 1);
            let wy = sy - y0 as f32;

            for dx in 0..scaled_w {
                let sx_f = if scaled_w == 1 {
                    0.0
                } else {
                    (dx as f32 + 0.5) * (self.width as f32 / scaled_w as f32) - 0.5
                };
                let sx = sx_f.clamp(0.0, (self.width - 1) as f32);
                let x0 = sx.floor() as u32;
                let x1 = (x0 + 1).min(self.width - 1);
                let wx = sx - x0 as f32;

                let p00 = ((y0 * self.width + x0) * 4) as usize;
                let p10 = ((y0 * self.width + x1) * 4) as usize;
                let p01 = ((y1 * self.width + x0) * 4) as usize;
                let p11 = ((y1 * self.width + x1) * 4) as usize;

                let dst = (((offset_y + dy) * tw + (offset_x + dx)) * 4) as usize;
                for c in 0..3 {
                    let v00 = self.rgba[p00 + c] as f32;
                    let v10 = self.rgba[p10 + c] as f32;
                    let v01 = self.rgba[p01 + c] as f32;
                    let v11 = self.rgba[p11 + c] as f32;
                    let top = v00 + (v10 - v00) * wx;
                    let bot = v01 + (v11 - v01) * wx;
                    let val = top + (bot - top) * wy;
                    out[dst + c] = val.round().clamp(0.0, 255.0) as u8;
                }
                out[dst + 3] = 255;
            }
        }

        Self {
            width: tw,
            height: th,
            rgba: out,
        }
    }
}

/// Filters out highlighter strokes and strokes with no finite coordinates.
pub fn filter_pen_strokes(strokes: &[Stroke]) -> Vec<&Stroke> {
    strokes
        .iter()
        .filter(|s| {
            s.tool == StrokeTool::Pen
                && s.points
                    .iter()
                    .any(|p| p.x.is_finite() && p.y.is_finite())
        })
        .collect()
}

#[derive(Debug, Clone, Copy)]
struct StrokeBounds {
    min_x: f64,
    min_y: f64,
    max_y: f64,
}

fn finite_points(stroke: &Stroke) -> Vec<StrokePoint> {
    stroke
        .points
        .iter()
        .copied()
        .filter(|p| p.x.is_finite() && p.y.is_finite())
        .collect()
}

fn stroke_point_bounds(stroke: &Stroke) -> Option<StrokeBounds> {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut found = false;

    for p in &stroke.points {
        if p.x.is_finite() && p.y.is_finite() {
            found = true;
            min_x = min_x.min(p.x);
            min_y = min_y.min(p.y);
            max_y = max_y.max(p.y);
        }
    }

    if found {
        Some(StrokeBounds {
            min_x,
            min_y,
            max_y,
        })
    } else {
        None
    }
}

fn median_pen_height(pen_strokes: &[&Stroke]) -> f64 {
    let mut heights: Vec<f64> = pen_strokes
        .iter()
        .filter_map(|s| stroke_point_bounds(s).map(|b| (b.max_y - b.min_y).max(1.0)))
        .collect();

    if heights.is_empty() {
        return TARGET_LINE_HEIGHT_PX as f64;
    }

    // Prefer non-dot strokes (>= 4px) so punctuation/diacritics don't skew line scale.
    let tall: Vec<f64> = heights.iter().copied().filter(|&h| h >= 4.0).collect();
    if !tall.is_empty() {
        heights = tall;
    }

    heights.sort_by(|a, b| a.total_cmp(b));
    heights[heights.len() / 2]
}

/// Segments pen strokes into horizontal lines via Y-projection histogram while keeping strokes atomic
/// and preserving diacritics/dots within the same band.
pub fn segment_lines_y_projection(strokes: &[Stroke]) -> Result<Vec<Vec<Stroke>>, InferenceError> {
    let pen_strokes = filter_pen_strokes(strokes);
    if pen_strokes.is_empty() {
        return Err(InferenceError::EmptySelection);
    }

    let mut entries: Vec<(&Stroke, StrokeBounds)> = Vec::with_capacity(pen_strokes.len());
    let mut global_min_y = f64::INFINITY;
    let mut global_max_y = f64::NEG_INFINITY;

    for stroke in &pen_strokes {
        if let Some(b) = stroke_point_bounds(stroke) {
            global_min_y = global_min_y.min(b.min_y);
            global_max_y = global_max_y.max(b.max_y);
            entries.push((stroke, b));
        }
    }

    if entries.is_empty() {
        return Err(InferenceError::EmptySelection);
    }

    let raw_span_y = global_max_y - global_min_y;
    if !raw_span_y.is_finite() {
        return Err(InferenceError::Rasterization(
            "Intervalo vertical de traços excede o limite finito suportado.".to_string(),
        ));
    }
    let span_y = raw_span_y.max(1.0);
    let bin_size = (span_y / 8192.0).max(2.0);
    let num_bins = ((span_y / bin_size).ceil() as usize).max(1) + 1;
    let mut hist = vec![0usize; num_bins];

    for (_, b) in &entries {
        let b0 = (((b.min_y - global_min_y) / bin_size).floor() as isize).clamp(0, (num_bins - 1) as isize) as usize;
        let b1 = (((b.max_y - global_min_y) / bin_size).floor() as isize).clamp(0, (num_bins - 1) as isize) as usize;
        for cell in &mut hist[b0..=b1] {
            *cell += 1;
        }
    }

    let median_h = median_pen_height(&pen_strokes);
    let min_gap_px = (median_h * 0.30).clamp(5.0, 20.0);
    let min_gap_bins = ((min_gap_px / bin_size).ceil() as usize).max(1);

    let mut raw_bands: Vec<(usize, usize)> = Vec::new();
    let mut idx = 0usize;
    while idx < num_bins {
        if hist[idx] > 0 {
            let start = idx;
            let mut end = idx;
            idx += 1;
            while idx < num_bins {
                if hist[idx] > 0 {
                    end = idx;
                    idx += 1;
                } else {
                    let gap_start = idx;
                    while idx < num_bins && hist[idx] == 0 {
                        idx += 1;
                    }
                    let gap_len = idx - gap_start;
                    if idx < num_bins && gap_len < min_gap_bins {
                        end = idx;
                        idx += 1;
                    } else {
                        break;
                    }
                }
            }
            raw_bands.push((start, end));
        } else {
            idx += 1;
        }
    }

    if raw_bands.is_empty() {
        raw_bands.push((0, num_bins - 1));
    }

    let band_ranges: Vec<(f64, f64)> = raw_bands
        .iter()
        .map(|&(b0, b1)| {
            let y0 = global_min_y + (b0 as f64) * bin_size;
            let y1 = global_min_y + ((b1 + 1) as f64) * bin_size;
            (y0, y1)
        })
        .collect();

    let mut buckets: Vec<Vec<(&Stroke, StrokeBounds)>> = vec![Vec::new(); band_ranges.len()];
    for (stroke, b) in entries {
        let center_y = 0.5 * (b.min_y + b.max_y);
        let mut best_band = 0usize;
        let mut best_dist = f64::INFINITY;

        for (bi, &(y0, y1)) in band_ranges.iter().enumerate() {
            let dist = if center_y < y0 {
                y0 - center_y
            } else if center_y > y1 {
                center_y - y1
            } else {
                0.0
            };
            if dist < best_dist {
                best_dist = dist;
                best_band = bi;
            }
        }
        buckets[best_band].push((stroke, b));
    }

    let mut lines: Vec<Vec<Stroke>> = Vec::new();
    for mut bucket in buckets {
        if bucket.is_empty() {
            continue;
        }
        bucket.sort_by(|a, b| {
            a.1.min_x
                .total_cmp(&b.1.min_x)
                .then_with(|| a.1.min_y.total_cmp(&b.1.min_y))
        });
        lines.push(bucket.into_iter().map(|(s, _)| s.clone()).collect());
    }

    if lines.is_empty() {
        return Err(InferenceError::EmptySelection);
    }

    Ok(lines)
}

fn pressure_factor(pressure: f64) -> f64 {
    let p = if pressure.is_finite() {
        pressure.clamp(0.0, 1.0)
    } else {
        0.5
    };
    0.7 + 0.55 * p
}

fn rasterize_pen_slice(pen_strokes: &[&Stroke], single_line: bool) -> Result<RasterizedImage, InferenceError> {
    if pen_strokes.is_empty() {
        return Err(InferenceError::EmptySelection);
    }

    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut any_point = false;

    for stroke in pen_strokes {
        let base_w = if stroke.base_width.is_finite() && stroke.base_width > 0.0 {
            stroke.base_width
        } else {
            2.0
        };
        let max_radius = 0.5 * 1.25 * base_w;
        for p in &stroke.points {
            if p.x.is_finite() && p.y.is_finite() {
                any_point = true;
                min_x = min_x.min(p.x - max_radius);
                min_y = min_y.min(p.y - max_radius);
                max_x = max_x.max(p.x + max_radius);
                max_y = max_y.max(p.y + max_radius);
            }
        }
    }

    if !any_point {
        return Err(InferenceError::EmptySelection);
    }

    let raw_src_w = max_x - min_x;
    let raw_src_h = max_y - min_y;
    if !min_x.is_finite()
        || !max_x.is_finite()
        || !min_y.is_finite()
        || !max_y.is_finite()
        || !raw_src_w.is_finite()
        || !raw_src_h.is_finite()
    {
        return Err(InferenceError::Rasterization(
            "Coordenadas ou largura de traço excedem o intervalo finito suportado.".to_string(),
        ));
    }

    let src_w = raw_src_w.max(1.0);
    let src_h = raw_src_h.max(1.0);

    let mut scale = if single_line {
        (TARGET_LINE_HEIGHT_PX as f64 / src_h).clamp(0.25, 4.0)
    } else {
        let median_h = median_pen_height(pen_strokes).max(12.0);
        let mut s = (TARGET_LINE_HEIGHT_PX as f64 / median_h).clamp(0.35, 3.0);
        if (src_h * s) < 48.0 {
            s = (48.0 / src_h).min(4.0);
        }
        s
    };

    // Enforce minimum scale floor BEFORE downscaling to fit MAX_RASTER_DIM_PX so huge scenes
    // (e.g. 1e6 px wide) scale down cleanly without clipping right-hand strokes off-canvas.
    scale = scale.max(0.05);

    let max_ink_dim = (MAX_RASTER_DIM_PX.saturating_sub(2 * DEFAULT_PADDING_PX)).max(64) as f64;
    if (src_w * scale) > max_ink_dim {
        scale = max_ink_dim / src_w;
    }
    if (src_h * scale) > max_ink_dim {
        scale = scale.min(max_ink_dim / src_h);
    }
    if !scale.is_finite() || scale <= 0.0 {
        return Err(InferenceError::Rasterization(
            "Escala de rasterização inválida para as dimensões fornecidas.".to_string(),
        ));
    }

    let ink_w = (src_w * scale).ceil().clamp(1.0, max_ink_dim) as u32;
    let ink_h = (src_h * scale).ceil().clamp(1.0, max_ink_dim) as u32;
    let width = ink_w
        .saturating_add(2 * DEFAULT_PADDING_PX)
        .clamp(1, MAX_RASTER_DIM_PX);
    let height = ink_h
        .saturating_add(2 * DEFAULT_PADDING_PX)
        .clamp(1, MAX_RASTER_DIM_PX);

    let mut pixmap = Pixmap::new(width, height).ok_or_else(|| {
        InferenceError::Rasterization(format!("Dimensão inválida de Pixmap: {width}x{height}"))
    })?;
    pixmap.fill(Color::WHITE);

    let mut paint = Paint::default();
    paint.set_color(Color::BLACK);
    paint.anti_alias = true;

    let pad = DEFAULT_PADDING_PX as f32;

    for stroke in pen_strokes {
        let pts = finite_points(stroke);
        if pts.is_empty() {
            continue;
        }
        let base_w = if stroke.base_width.is_finite() && stroke.base_width > 0.0 {
            stroke.base_width
        } else {
            2.0
        };

        if pts.len() == 1 {
            let p = pts[0];
            let x = ((p.x - min_x) * scale) as f32 + pad;
            let y = ((p.y - min_y) * scale) as f32 + pad;
            let w = (base_w * pressure_factor(p.pressure) * scale).clamp(1.0, 32.0) as f32;
            if let Some(path) = PathBuilder::from_circle(x, y, (w * 0.5).max(0.5)) {
                pixmap.fill_path(&path, &paint, FillRule::Winding, Transform::identity(), None);
            }
            continue;
        }

        for pair in pts.windows(2) {
            let p0 = pair[0];
            let p1 = pair[1];
            let x0 = ((p0.x - min_x) * scale) as f32 + pad;
            let y0 = ((p0.y - min_y) * scale) as f32 + pad;
            let x1 = ((p1.x - min_x) * scale) as f32 + pad;
            let y1 = ((p1.y - min_y) * scale) as f32 + pad;

            let w0 = base_w * pressure_factor(p0.pressure) * scale;
            let w1 = base_w * pressure_factor(p1.pressure) * scale;
            let seg_w = (0.5 * (w0 + w1)).clamp(1.0, 32.0) as f32;

            let mut pb = PathBuilder::new();
            pb.move_to(x0, y0);
            if (x1 - x0).abs() < 1e-4 && (y1 - y0).abs() < 1e-4 {
                pb.line_to(x0 + 0.01, y0 + 0.01);
            } else {
                pb.line_to(x1, y1);
            }
            if let Some(path) = pb.finish() {
                let skia_stroke = SkiaStroke {
                    width: seg_w,
                    line_cap: LineCap::Round,
                    line_join: LineJoin::Round,
                    ..Default::default()
                };
                pixmap.stroke_path(&path, &paint, &skia_stroke, Transform::identity(), None);
            }
        }
    }

    Ok(RasterizedImage {
        width,
        height,
        rgba: pixmap.take(),
    })
}

/// Rasterizes all valid `pen` strokes into a single clean black-on-white image with 24px padding.
pub fn rasterize_strokes(strokes: &[Stroke]) -> Result<RasterizedImage, InferenceError> {
    let pen_strokes = filter_pen_strokes(strokes);
    rasterize_pen_slice(&pen_strokes, false)
}

/// Segments pen strokes by horizontal lines (Y-projection) and rasterizes each line normalized to ~56px ink height.
pub fn rasterize_text_lines(strokes: &[Stroke]) -> Result<Vec<RasterizedImage>, InferenceError> {
    let lines = segment_lines_y_projection(strokes)?;
    let mut images = Vec::with_capacity(lines.len());
    for line in &lines {
        let refs: Vec<&Stroke> = line.iter().collect();
        images.push(rasterize_pen_slice(&refs, true)?);
    }
    Ok(images)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::PenColorRole;

    fn make_stroke(id: &str, tool: StrokeTool, points: Vec<(f64, f64, f64)>, base_width: f64) -> Stroke {
        let pts: Vec<StrokePoint> = points
            .into_iter()
            .enumerate()
            .map(|(i, (x, y, p))| StrokePoint {
                x,
                y,
                pressure: p,
                t: i as f64 * 10.0,
            })
            .collect();
        Stroke {
            id: id.to_string(),
            tool,
            color_role: PenColorRole::Blue,
            base_width,
            points: pts,
            bbox: [0.0, 0.0, 0.0, 0.0],
            converted: false,
        }
    }

    fn count_non_white_pixels(img: &RasterizedImage) -> usize {
        img.rgba
            .chunks_exact(4)
            .filter(|px| px[0] < 250 || px[1] < 250 || px[2] < 250)
            .count()
    }

    #[test]
    fn filters_highlighter_strokes_and_rejects_highlighter_only_selection() {
        let hl = make_stroke("hl-1", StrokeTool::Highlighter, vec![(10.0, 10.0, 0.5), (100.0, 10.0, 0.5)], 12.0);
        let err = rasterize_strokes(&[hl.clone()]).unwrap_err();
        assert!(matches!(err, InferenceError::EmptySelection));

        let pen = make_stroke("pen-1", StrokeTool::Pen, vec![(20.0, 20.0, 0.5), (80.0, 60.0, 0.5)], 3.0);
        let strokes = [hl, pen];
        let filtered = filter_pen_strokes(&strokes);
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].id, "pen-1");
    }

    #[test]
    fn renders_pure_white_padding_and_black_ink_regardless_of_stroke_color() {
        let pen = make_stroke("pen-1", StrokeTool::Pen, vec![(50.0, 50.0, 0.5), (150.0, 100.0, 0.5)], 3.0);
        let img = rasterize_strokes(&[pen]).unwrap();

        // Top-left 24x24 corner padding must be pure white #FFFFFF
        for y in 0..DEFAULT_PADDING_PX {
            for x in 0..DEFAULT_PADDING_PX {
                let idx = ((y * img.width + x) * 4) as usize;
                assert_eq!(&img.rgba[idx..idx + 4], &[255, 255, 255, 255]);
            }
        }

        // Must contain pure black / dark grayscale ink pixels (R == G == B)
        let mut dark_pixels = 0usize;
        for px in img.rgba.chunks_exact(4) {
            assert_eq!(px[0], px[1]);
            assert_eq!(px[1], px[2]);
            assert_eq!(px[3], 255);
            if px[0] < 32 {
                dark_pixels += 1;
            }
        }
        assert!(dark_pixels > 20, "expected black ink pixels, got {dark_pixels}");
    }

    #[test]
    fn pressure_modulates_stroke_thickness() {
        let low_p = make_stroke("low", StrokeTool::Pen, vec![(0.0, 0.0, 0.0), (120.0, 0.0, 0.0)], 6.0);
        let high_p = make_stroke("high", StrokeTool::Pen, vec![(0.0, 0.0, 1.0), (120.0, 0.0, 1.0)], 6.0);

        let img_low = rasterize_strokes(&[low_p]).unwrap();
        let img_high = rasterize_strokes(&[high_p]).unwrap();

        let dark_low = count_non_white_pixels(&img_low);
        let dark_high = count_non_white_pixels(&img_high);
        assert!(
            dark_high > dark_low,
            "higher pressure should yield thicker stroke ({dark_high} > {dark_low})"
        );
    }

    #[test]
    fn y_projection_segments_multiline_and_keeps_diacritics_grouped() {
        // Line 1: base letter stem y=20..52 plus dot/accent y=10..13 (gap = 7px < min_gap)
        let l1_stem = make_stroke("l1-a", StrokeTool::Pen, vec![(40.0, 20.0, 0.5), (40.0, 52.0, 0.5)], 2.5);
        let l1_dot = make_stroke("l1-dot", StrokeTool::Pen, vec![(40.0, 10.0, 0.5), (40.0, 13.0, 0.5)], 2.5);
        let l1_next = make_stroke("l1-b", StrokeTool::Pen, vec![(10.0, 22.0, 0.5), (25.0, 50.0, 0.5)], 2.5);

        // Line 2: separated by big vertical gap (y=110..145)
        let l2_stroke = make_stroke("l2-a", StrokeTool::Pen, vec![(15.0, 110.0, 0.5), (60.0, 145.0, 0.5)], 2.5);

        let lines = segment_lines_y_projection(&[l2_stroke, l1_stem, l1_dot, l1_next]).unwrap();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].len(), 3);
        // Sorted left-to-right within line 1
        assert_eq!(lines[0][0].id, "l1-b");
        assert_eq!(lines[1].len(), 1);
        assert_eq!(lines[1][0].id, "l2-a");

        let line_imgs = rasterize_text_lines(&[lines[0][0].clone(), lines[0][1].clone(), lines[0][2].clone(), lines[1][0].clone()]).unwrap();
        assert_eq!(line_imgs.len(), 2);
        for img in &line_imgs {
            let ink_h = img.height - 2 * DEFAULT_PADDING_PX;
            assert!(
                (48..=68).contains(&ink_h),
                "expected normalized line ink height near 48-64px, got {ink_h}"
            );
        }
    }

    #[test]
    fn tensor_conversion_and_letterbox_resize_produce_valid_nchw_shapes() {
        let pen = make_stroke("s1", StrokeTool::Pen, vec![(10.0, 10.0, 0.5), (100.0, 50.0, 0.5)], 3.0);
        let img = rasterize_strokes(&[pen]).unwrap();
        let resized = img.resize_with_white_pad(384, 384);
        assert_eq!(resized.width, 384);
        assert_eq!(resized.height, 384);

        let rgb = resized.to_rgb_nchw_tensor([0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
        assert_eq!(rgb.shape(), &[1, 3, 384, 384]);
        // Top-left corner white pixel (1.0 - 0.5) / 0.5 = 1.0
        assert!((rgb[[0, 0, 0, 0]] - 1.0).abs() < 1e-4);

        let luma = resized.to_luma_nchw_tensor();
        assert_eq!(luma.shape(), &[1, 1, 384, 384]);
        assert!((luma[[0, 0, 0, 0]] - 1.0).abs() < 1e-4);
    }

    #[test]
    fn huge_base_width_and_extreme_coords_do_not_overflow_or_panic() {
        let huge_bw = make_stroke(
            "huge-bw",
            StrokeTool::Pen,
            vec![(10.0, 10.0, 0.5), (120.0, 50.0, 0.5)],
            1e12,
        );
        let img = rasterize_strokes(&[huge_bw]).unwrap();
        assert!(img.width <= MAX_RASTER_DIM_PX && img.height <= MAX_RASTER_DIM_PX);
        assert!(count_non_white_pixels(&img) > 0);

        let extreme_coords = make_stroke(
            "extreme-coords",
            StrokeTool::Pen,
            vec![(-1e308, -1e308, 0.5), (1e308, 1e308, 0.5)],
            2.0,
        );
        let err = rasterize_strokes(&[extreme_coords.clone()]).unwrap_err();
        assert!(matches!(err, InferenceError::Rasterization(_)));
        let err_lines = rasterize_text_lines(&[extreme_coords]).unwrap_err();
        assert!(matches!(err_lines, InferenceError::Rasterization(_)));
    }

    #[test]
    fn wide_1e6_span_fits_without_clipping_right_side_strokes() {
        let left = make_stroke(
            "left",
            StrokeTool::Pen,
            vec![(0.0, 10.0, 0.8), (100.0, 40.0, 0.8)],
            3.0,
        );
        let right = make_stroke(
            "right",
            StrokeTool::Pen,
            vec![(999_900.0, 10.0, 0.8), (1_000_000.0, 40.0, 0.8)],
            3.0,
        );
        let img = rasterize_strokes(&[left, right]).unwrap();
        assert_eq!(img.width, MAX_RASTER_DIM_PX);

        let half_w = img.width / 2;
        let mut left_dark = 0usize;
        let mut right_dark = 0usize;
        for y in 0..img.height {
            for x in 0..img.width {
                let idx = ((y * img.width + x) * 4) as usize;
                if img.rgba[idx] < 250 {
                    if x < half_w {
                        left_dark += 1;
                    } else {
                        right_dark += 1;
                    }
                }
            }
        }
        assert!(left_dark > 0, "expected left-side stroke pixels");
        assert!(right_dark > 0, "expected right-side 1e6 stroke pixels without clipping");
    }
}
