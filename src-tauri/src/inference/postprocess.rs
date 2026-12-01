use crate::types::ConversionKind;

use super::InferenceError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FormattedOutput {
    pub raw_output: String,
    pub formatted_markdown: String,
    pub warnings: Vec<String>,
}

/// Normalizes multi-line plain OCR text: standardizes newlines, collapses horizontal whitespace,
/// trims per-line edges, and drops leading/trailing blank lines.
pub fn normalize_text(raw: &str) -> String {
    let unified = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<String> = unified
        .split('\n')
        .map(|line| {
            line.split(|c: char| c == ' ' || c == '\t')
                .filter(|part| !part.is_empty())
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect();

    while lines.first().is_some_and(|l| l.is_empty()) {
        lines.remove(0);
    }
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }

    lines.join("\n")
}

fn strip_single_line_fence_lang(inner: &str) -> &str {
    let t = inner.trim();
    for lang in ["latex", "tex", "math"] {
        if t.len() >= lang.len() && t[..lang.len()].eq_ignore_ascii_case(lang) {
            let after = &t[lang.len()..];
            if after.is_empty() {
                return "";
            }
            if after.starts_with(|c: char| c.is_whitespace()) {
                return after.trim_start();
            }
        }
    }
    t
}

fn strip_markdown_fences(input: &str) -> String {
    let mut s = input.trim().to_string();
    loop {
        let trimmed = s.trim();
        if let Some(rest) = trimmed.strip_prefix("```") {
            if let Some(nl_pos) = rest.find('\n') {
                let header = rest[..nl_pos].trim();
                let body = &rest[nl_pos + 1..];
                if header.is_empty()
                    || header.eq_ignore_ascii_case("latex")
                    || header.eq_ignore_ascii_case("tex")
                    || header.eq_ignore_ascii_case("math")
                {
                    if let Some(stripped_end) = body.trim_end().strip_suffix("```") {
                        s = stripped_end.trim().to_string();
                        continue;
                    }
                }
            } else if let Some(inner) = rest.strip_suffix("```") {
                s = strip_single_line_fence_lang(inner).trim().to_string();
                continue;
            }
        }
        break;
    }
    s
}

fn contains_unescaped_dollar(s: &str) -> bool {
    let mut backslashes = 0usize;
    for ch in s.chars() {
        if ch == '\\' {
            backslashes += 1;
        } else {
            if ch == '$' && backslashes % 2 == 0 {
                return true;
            }
            backslashes = 0;
        }
    }
    false
}

fn has_premature_close(inner: &str, open: &str, close: &str) -> bool {
    let mut depth = 0usize;
    let mut i = 0usize;
    while i < inner.len() {
        if inner[i..].starts_with(open) {
            depth += 1;
            i += open.len();
            continue;
        }
        if inner[i..].starts_with(close) {
            if depth == 0 {
                return true;
            }
            depth -= 1;
            i += close.len();
            continue;
        }
        let Some(ch) = inner[i..].chars().next() else {
            break;
        };
        i += ch.len_utf8();
    }
    depth != 0
}

fn strip_outer_math_delimiters(input: &str) -> String {
    let mut s = input.trim().to_string();
    loop {
        let t = s.trim();
        if t.starts_with("$$") && t.ends_with("$$") && t.len() >= 4 {
            let inner = t[2..t.len() - 2].trim();
            if !inner.contains("$$") {
                s = inner.to_string();
                continue;
            }
        }
        if t.starts_with(r"\[") && t.ends_with(r"\]") && t.len() >= 4 {
            let inner = t[2..t.len() - 2].trim();
            if !has_premature_close(inner, r"\[", r"\]") {
                s = inner.to_string();
                continue;
            }
        }
        if t.starts_with(r"\(") && t.ends_with(r"\)") && t.len() >= 4 {
            let inner = t[2..t.len() - 2].trim();
            if !has_premature_close(inner, r"\(", r"\)") {
                s = inner.to_string();
                continue;
            }
        }
        if t.starts_with('$') && t.ends_with('$') && t.len() >= 2 && !t.starts_with("$$") {
            let inner = &t[1..t.len() - 1];
            if !contains_unescaped_dollar(inner) {
                s = inner.trim().to_string();
                continue;
            }
        }
        break;
    }
    s
}

/// Sanitizes raw LaTeX OCR output: removes redundant fences/delimiters, normalizes whitespace,
/// and balances unescaped `{` / `}` braces while emitting actionable warnings.
pub fn sanitize_latex(raw: &str) -> (String, Vec<String>) {
    let mut warnings = Vec::new();
    let unfenced = strip_markdown_fences(raw);
    let unwrapped = strip_outer_math_delimiters(&unfenced);

    let unified = unwrapped.replace("\r\n", "\n").replace('\r', "\n");
    let has_multiline_env = unified.contains(r"\\") || unified.contains(r"\begin{");

    let normalized = if has_multiline_env {
        unified
            .split('\n')
            .map(|line| {
                line.split(|c: char| c == ' ' || c == '\t')
                    .filter(|p| !p.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .filter(|l| !l.is_empty())
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        unified
            .split(|c: char| c == ' ' || c == '\t' || c == '\n')
            .filter(|p| !p.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    };

    let mut balanced = String::with_capacity(normalized.len());
    let mut depth: usize = 0;
    let mut backslashes: usize = 0;
    let mut removed_orphans = false;

    for ch in normalized.chars() {
        if ch == '\\' {
            backslashes += 1;
            balanced.push(ch);
            continue;
        }

        let escaped = backslashes % 2 == 1;
        backslashes = 0;

        if !escaped && ch == '{' {
            depth += 1;
            balanced.push(ch);
        } else if !escaped && ch == '}' {
            if depth > 0 {
                depth -= 1;
                balanced.push(ch);
            } else {
                removed_orphans = true;
            }
        } else {
            balanced.push(ch);
        }
    }

    if removed_orphans {
        warnings.push("Chave de fechamento '}' excedente removida automaticamente.".to_string());
    }
    if depth > 0 {
        for _ in 0..depth {
            balanced.push('}');
        }
        warnings.push(format!(
            "Auto-balanceamento: adicionada(s) {depth} chave(s) '}}' ao final da expressão."
        ));
    }

    let final_latex = balanced.trim().to_string();
    if final_latex.is_empty() {
        warnings.push("Expressão LaTeX vazia após sanitização.".to_string());
    }

    (final_latex, warnings)
}

/// Formats OCR output according to `ConversionKind`, rejecting `ConversionKind::Svg`.
pub fn format_conversion_output(
    kind: ConversionKind,
    raw_model_output: &str,
) -> Result<FormattedOutput, InferenceError> {
    match kind {
        ConversionKind::Svg => Err(InferenceError::UnsupportedConversionKind),
        ConversionKind::Text => {
            let clean = normalize_text(raw_model_output);
            Ok(FormattedOutput {
                formatted_markdown: clean.clone(),
                raw_output: clean,
                warnings: Vec::new(),
            })
        }
        ConversionKind::MathInline => {
            let (raw_output, warnings) = sanitize_latex(raw_model_output);
            let formatted_markdown = if raw_output.is_empty() {
                String::new()
            } else {
                format!("${raw_output}$")
            };
            Ok(FormattedOutput {
                raw_output,
                formatted_markdown,
                warnings,
            })
        }
        ConversionKind::MathBlock => {
            let (raw_output, warnings) = sanitize_latex(raw_model_output);
            let formatted_markdown = if raw_output.is_empty() {
                String::new()
            } else {
                format!("$$\n{raw_output}\n$$")
            };
            Ok(FormattedOutput {
                raw_output,
                formatted_markdown,
                warnings,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_svg_conversion_kind() {
        let err = format_conversion_output(ConversionKind::Svg, "<svg/>").unwrap_err();
        assert!(matches!(err, InferenceError::UnsupportedConversionKind));
    }

    #[test]
    fn strips_fences_and_redundant_outer_math_delimiters() {
        let raw = "```latex\n$$\n  \\[ \\frac{1}{2} +   x^2 \\]  \n$$\n```";
        let out = format_conversion_output(ConversionKind::MathInline, raw).unwrap();
        assert_eq!(out.raw_output, r"\frac{1}{2} + x^2");
        assert_eq!(out.formatted_markdown, r"$\frac{1}{2} + x^2$");
        assert!(out.warnings.is_empty());

        let inline_wrapped = r"\( \alpha + \beta \)";
        let block_out = format_conversion_output(ConversionKind::MathBlock, inline_wrapped).unwrap();
        assert_eq!(block_out.raw_output, r"\alpha + \beta");
        assert_eq!(block_out.formatted_markdown, "$$\n\\alpha + \\beta\n$$");
    }

    #[test]
    fn balances_missing_and_orphan_braces_with_warnings_while_respecting_escaped_braces() {
        let missing = r"\frac{a + \{b\}}{c";
        let (clean_missing, w_missing) = sanitize_latex(missing);
        assert_eq!(clean_missing, r"\frac{a + \{b\}}{c}");
        assert_eq!(w_missing.len(), 1);
        assert!(w_missing[0].contains("1 chave(s) '}'"));

        let orphan = r"x^2} + y^2";
        let (clean_orphan, w_orphan) = sanitize_latex(orphan);
        assert_eq!(clean_orphan, r"x^2 + y^2");
        assert_eq!(w_orphan.len(), 1);
        assert!(w_orphan[0].contains("excedente removida"));

        // Double backslash before brace is NOT escaping the brace!
        let newline_then_brace = r"\begin{cases} a \\ {b} \end{cases}";
        let (clean_nl, w_nl) = sanitize_latex(newline_then_brace);
        assert_eq!(clean_nl, r"\begin{cases} a \\ {b} \end{cases}");
        assert!(w_nl.is_empty());
    }

    #[test]
    fn preserves_multiline_environments_and_warns_on_empty_latex() {
        let matrix = "$$\n\\begin{pmatrix}\n1 & 0 \\\\\n0 & 1\n\\end{pmatrix}\n$$";
        let out = format_conversion_output(ConversionKind::MathBlock, matrix).unwrap();
        assert!(out.raw_output.contains('\n'));
        assert!(out.formatted_markdown.starts_with("$$\n\\begin{pmatrix}"));
        assert!(out.formatted_markdown.ends_with("\\end{pmatrix}\n$$"));

        let empty = format_conversion_output(ConversionKind::MathInline, "  $$  $$  ").unwrap();
        assert_eq!(empty.raw_output, "");
        assert_eq!(empty.formatted_markdown, "");
        assert_eq!(empty.warnings, vec!["Expressão LaTeX vazia após sanitização."]);
    }

    #[test]
    fn normalizes_multiline_plain_text() {
        let out = format_conversion_output(
            ConversionKind::Text,
            "  \r\n  Olá   mundo \t manuscrito  \r\n  Segunda   linha  \n\n",
        )
        .unwrap();
        assert_eq!(out.raw_output, "Olá mundo manuscrito\nSegunda linha");
        assert_eq!(out.formatted_markdown, out.raw_output);
        assert!(out.warnings.is_empty());
    }

    #[test]
    fn preserves_multi_block_delimiters_and_strips_single_line_fence_language() {
        let (multi_dollar, w_md) = sanitize_latex("$$ a $$ + $$ b $$");
        assert_eq!(multi_dollar, "$$ a $$ + $$ b $$");
        assert!(w_md.is_empty());

        let (multi_bracket, w_mb) = sanitize_latex(r"\[ a \] + \[ b \]");
        assert_eq!(multi_bracket, r"\[ a \] + \[ b \]");
        assert!(w_mb.is_empty());

        let (fenced_single, w_fs) = sanitize_latex("```latex x^2 ```");
        assert_eq!(fenced_single, "x^2");
        assert!(w_fs.is_empty());

        let (fenced_var, _) = sanitize_latex("```latex_var + 1```");
        assert_eq!(fenced_var, "latex_var + 1");
    }
}
