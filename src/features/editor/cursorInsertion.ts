export interface SelectionRange {
  from: number;
  to: number;
}

export interface TextEditWithCursor {
  from: number;
  to: number;
  insert: string;
  selectionFrom: number;
  selectionTo: number;
}

export type TouchToolbarEditAction =
  | "h1"
  | "h2"
  | "list"
  | "link"
  | "math_inline"
  | "math_block"
  | "superscript"
  | "subscript"
  | "frac"
  | "sqrt"
  | "equals"
  | "backslash"
  | "lbrace"
  | "rbrace"
  | "lparen"
  | "rparen"
  | "lbracket"
  | "rbracket"
  | "left_paren"
  | "right_paren"
  | "space"
  | "enter";

export function clampSelectionRange(
  range: SelectionRange,
  docLength: number,
): SelectionRange {
  const max = Math.max(0, docLength);
  const a = Math.min(max, Math.max(0, Math.trunc(range.from)));
  const b = Math.min(max, Math.max(0, Math.trunc(range.to)));
  return a <= b ? { from: a, to: b } : { from: b, to: a };
}

/**
 * Pure helper implementing RF-05 / docs/04 §5.2 snippet insertion rules:
 * - "inline": inserts at `range`, prepending a single space if preceded by `\S`
 *   and `snippet` does not already start with whitespace.
 * - "block": ensures `\n\n` separation before and after when not already on an
 *   empty line / doc boundary, and places cursor immediately after the trailing
 *   separator so the inserted block renders immediately in Live Preview.
 */
export function computeSnippetInsertion(
  docText: string,
  range: SelectionRange,
  snippet: string,
  mode: "inline" | "block",
): TextEditWithCursor | null {
  if (!snippet) {
    return null;
  }

  const { from, to } = clampSelectionRange(range, docText.length);

  if (mode === "inline") {
    const prevChar = from > 0 ? docText[from - 1] : "";
    const needsLeadingSpace =
      from > 0 && /\S/.test(prevChar) && !/^\s/.test(snippet);
    const insert = needsLeadingSpace ? ` ${snippet}` : snippet;
    const cursor = from + insert.length;
    return {
      from,
      to,
      insert,
      selectionFrom: cursor,
      selectionTo: cursor,
    };
  }

  const core = snippet.replace(/^\n+|\n+$/g, "");
  if (!core) {
    return null;
  }

  const before = docText.slice(0, from);
  const after = docText.slice(to);

  let prefix = "";
  if (before.length === 0 || before.endsWith("\n\n")) {
    prefix = "";
  } else if (before.endsWith("\n")) {
    prefix = "\n";
  } else {
    prefix = "\n\n";
  }

  let suffix = "";
  let cursorOffsetAfterSuffix = 0;
  if (after.length === 0) {
    suffix = "\n\n";
    cursorOffsetAfterSuffix = suffix.length;
  } else if (after.startsWith("\n\n")) {
    suffix = "";
    cursorOffsetAfterSuffix = 2;
  } else if (after.startsWith("\n")) {
    suffix = "\n";
    cursorOffsetAfterSuffix = 2;
  } else {
    suffix = "\n\n";
    cursorOffsetAfterSuffix = suffix.length;
  }

  const insert = `${prefix}${core}${suffix}`;
  const cursor = from + prefix.length + core.length + cursorOffsetAfterSuffix;

  return {
    from,
    to,
    insert,
    selectionFrom: cursor,
    selectionTo: cursor,
  };
}

function toggleLinePrefix(
  docText: string,
  range: SelectionRange,
  prefix: string,
  replaceHeadingPrefixes = false,
): TextEditWithCursor {
  const { from, to } = clampSelectionRange(range, docText.length);
  const lineStart = docText.lastIndexOf("\n", Math.max(0, from - 1)) + 1;
  const lineEndIdx = docText.indexOf("\n", from);
  const lineEnd = lineEndIdx === -1 ? docText.length : lineEndIdx;
  const line = docText.slice(lineStart, lineEnd);

  if (line.startsWith(prefix)) {
    const delta = -prefix.length;
    return {
      from: lineStart,
      to: lineStart + prefix.length,
      insert: "",
      selectionFrom: Math.max(lineStart, from + delta),
      selectionTo: Math.max(lineStart, to + delta),
    };
  }

  if (replaceHeadingPrefixes) {
    const existingHeadingMatch = line.match(/^#{1,6}\s+/);
    if (existingHeadingMatch) {
      const oldLen = existingHeadingMatch[0].length;
      const delta = prefix.length - oldLen;
      return {
        from: lineStart,
        to: lineStart + oldLen,
        insert: prefix,
        selectionFrom: Math.max(lineStart + prefix.length, from + delta),
        selectionTo: Math.max(lineStart + prefix.length, to + delta),
      };
    }
  }

  return {
    from: lineStart,
    to: lineStart,
    insert: prefix,
    selectionFrom: from + prefix.length,
    selectionTo: to + prefix.length,
  };
}

/**
 * Pure helper computing document edits & cursor placement for TouchToolbar actions.
 */
export function computeToolbarActionEdit(
  docText: string,
  range: SelectionRange,
  action: TouchToolbarEditAction,
): TextEditWithCursor {
  const clamped = clampSelectionRange(range, docText.length);
  const { from, to } = clamped;
  const selected = docText.slice(from, to);
  const hasSelection = from !== to;

  switch (action) {
    case "h1":
      return toggleLinePrefix(docText, clamped, "# ", true);
    case "h2":
      return toggleLinePrefix(docText, clamped, "## ", true);
    case "list":
      return toggleLinePrefix(docText, clamped, "- ", false);
    case "link": {
      if (hasSelection) {
        const insert = `[[${selected}]]`;
        const end = from + insert.length;
        return { from, to, insert, selectionFrom: end, selectionTo: end };
      }
      const cursor = from + 2;
      return {
        from,
        to,
        insert: "[[]]",
        selectionFrom: cursor,
        selectionTo: cursor,
      };
    }
    case "math_inline": {
      if (hasSelection) {
        const insert = `$${selected}$`;
        const end = from + insert.length;
        return { from, to, insert, selectionFrom: end, selectionTo: end };
      }
      const cursor = from + 1;
      return {
        from,
        to,
        insert: "$$",
        selectionFrom: cursor,
        selectionTo: cursor,
      };
    }
    case "math_block": {
      if (hasSelection) {
        const insert = `$$\n${selected}\n$$`;
        const end = from + insert.length;
        return { from, to, insert, selectionFrom: end, selectionTo: end };
      }
      const insert = "$$\n\n$$";
      const cursor = from + 3;
      return {
        from,
        to,
        insert,
        selectionFrom: cursor,
        selectionTo: cursor,
      };
    }
    case "superscript": {
      if (hasSelection) {
        const insert = `^{${selected}}`;
        const end = from + insert.length;
        return { from, to, insert, selectionFrom: end, selectionTo: end };
      }
      const cursor = from + 2;
      return {
        from,
        to,
        insert: "^{}",
        selectionFrom: cursor,
        selectionTo: cursor,
      };
    }
    case "subscript": {
      if (hasSelection) {
        const insert = `_{${selected}}`;
        const end = from + insert.length;
        return { from, to, insert, selectionFrom: end, selectionTo: end };
      }
      const cursor = from + 2;
      return {
        from,
        to,
        insert: "_{}",
        selectionFrom: cursor,
        selectionTo: cursor,
      };
    }
    case "frac": {
      if (hasSelection) {
        const insert = `\\frac{${selected}}{}`;
        const cursor = from + `\\frac{${selected}}{`.length;
        return {
          from,
          to,
          insert,
          selectionFrom: cursor,
          selectionTo: cursor,
        };
      }
      const cursor = from + "\\frac{".length;
      return {
        from,
        to,
        insert: "\\frac{}{}",
        selectionFrom: cursor,
        selectionTo: cursor,
      };
    }
    case "sqrt": {
      if (hasSelection) {
        const insert = `\\sqrt{${selected}}`;
        const end = from + insert.length;
        return { from, to, insert, selectionFrom: end, selectionTo: end };
      }
      const cursor = from + "\\sqrt{".length;
      return {
        from,
        to,
        insert: "\\sqrt{}",
        selectionFrom: cursor,
        selectionTo: cursor,
      };
    }
    case "equals": {
      const cursor = from + 1;
      return {
        from,
        to,
        insert: "=",
        selectionFrom: cursor,
        selectionTo: cursor,
      };
    }
    case "backslash": {
      const insert = "\\";
      const cursor = from + insert.length;
      return { from, to, insert, selectionFrom: cursor, selectionTo: cursor };
    }
    case "lbrace": {
      const insert = "{";
      const cursor = from + insert.length;
      return { from, to, insert, selectionFrom: cursor, selectionTo: cursor };
    }
    case "rbrace": {
      const insert = "}";
      const cursor = from + insert.length;
      return { from, to, insert, selectionFrom: cursor, selectionTo: cursor };
    }
    case "lparen": {
      const insert = "(";
      const cursor = from + insert.length;
      return { from, to, insert, selectionFrom: cursor, selectionTo: cursor };
    }
    case "rparen": {
      const insert = ")";
      const cursor = from + insert.length;
      return { from, to, insert, selectionFrom: cursor, selectionTo: cursor };
    }
    case "lbracket": {
      const insert = "[";
      const cursor = from + insert.length;
      return { from, to, insert, selectionFrom: cursor, selectionTo: cursor };
    }
    case "rbracket": {
      const insert = "]";
      const cursor = from + insert.length;
      return { from, to, insert, selectionFrom: cursor, selectionTo: cursor };
    }
    case "left_paren": {
      const insert = "\\left(";
      const cursor = from + insert.length;
      return { from, to, insert, selectionFrom: cursor, selectionTo: cursor };
    }
    case "right_paren": {
      const insert = "\\right)";
      const cursor = from + insert.length;
      return { from, to, insert, selectionFrom: cursor, selectionTo: cursor };
    }
    case "space": {
      const cursor = from + 1;
      return {
        from,
        to,
        insert: " ",
        selectionFrom: cursor,
        selectionTo: cursor,
      };
    }
    case "enter": {
      const cursor = from + 1;
      return {
        from,
        to,
        insert: "\n",
        selectionFrom: cursor,
        selectionTo: cursor,
      };
    }
  }
}
