import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

export function createEditorThemeExtension(theme: "light" | "dark"): Extension {
  const isDark = theme === "dark";

  const baseTheme = EditorView.theme(
    {
      "&": {
        backgroundColor: "var(--bg-surface, #ffffff)",
        color: "var(--text-primary, #111827)",
        height: "100%",
        fontSize: "16px",
        fontFamily:
          '"Segoe UI", "Inter", system-ui, -apple-system, sans-serif',
      },
      ".cm-scroller": {
        overflow: "auto",
        fontFamily: "inherit",
        lineHeight: "1.65",
        padding: "16px 20px",
      },
      ".cm-content": {
        caretColor: "var(--accent, #2563eb)",
        minHeight: "100%",
      },
      "&.cm-focused": {
        outline: "none",
      },
      ".cm-cursor, .cm-dropCursor": {
        borderLeftColor: "var(--accent, #2563eb)",
        borderLeftWidth: "2px",
      },
      ".cm-selectionBackground, ::selection": {
        backgroundColor: isDark
          ? "rgba(96, 165, 250, 0.28)"
          : "rgba(37, 99, 235, 0.18)",
      },
      "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground":
        {
          backgroundColor: isDark
            ? "rgba(96, 165, 250, 0.34)"
            : "rgba(37, 99, 235, 0.22)",
        },
      ".cm-activeLine": {
        backgroundColor: isDark
          ? "rgba(148, 163, 184, 0.06)"
          : "rgba(15, 23, 42, 0.03)",
      },
      ".cm-tooltip.cm-tooltip-autocomplete": {
        backgroundColor: "var(--bg-surface, #ffffff)",
        color: "var(--text-primary, #111827)",
        border: "1px solid var(--border, #e2e8f0)",
        borderRadius: "8px",
        boxShadow: isDark
          ? "0 10px 25px rgba(0, 0, 0, 0.45)"
          : "0 10px 25px rgba(15, 23, 42, 0.12)",
        overflow: "hidden",
      },
      ".cm-tooltip-autocomplete ul li": {
        minHeight: "40px",
        display: "flex",
        alignItems: "center",
        padding: "6px 12px",
        fontSize: "0.9375rem",
      },
      ".cm-tooltip-autocomplete ul li[aria-selected]": {
        backgroundColor: "var(--accent-soft, rgba(37, 99, 235, 0.12))",
        color: "var(--accent, #2563eb)",
      },
    },
    { dark: isDark },
  );

  const highlightStyle = HighlightStyle.define([
    {
      tag: [tags.heading1, tags.heading2, tags.heading3, tags.heading4],
      fontWeight: "700",
      color: "var(--text-primary)",
    },
    { tag: tags.strong, fontWeight: "700" },
    { tag: tags.emphasis, fontStyle: "italic" },
    { tag: tags.strikethrough, textDecoration: "line-through" },
    {
      tag: [tags.monospace, tags.processingInstruction],
      fontFamily: '"Cascadia Code", "Consolas", monospace',
      color: isDark ? "#cbd5e1" : "#334155",
    },
    {
      tag: tags.link,
      color: "var(--accent)",
      textDecoration: "underline",
    },
    {
      tag: tags.quote,
      color: "var(--text-muted)",
      fontStyle: "italic",
    },
    {
      tag: tags.meta,
      color: "var(--text-muted)",
    },
  ]);

  return [baseTheme, syntaxHighlighting(highlightStyle)];
}
