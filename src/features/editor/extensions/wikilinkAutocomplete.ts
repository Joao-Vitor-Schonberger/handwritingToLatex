import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { listWikilinkTargets } from "../../../shared/ipc";

export type WikilinkTargetsFetcher = () => Promise<string[]>;

export function createWikilinkCompletionSource(
  getTargets: WikilinkTargetsFetcher = listWikilinkTargets,
) {
  return async (
    context: CompletionContext,
  ): Promise<CompletionResult | null> => {
    const match = context.matchBefore(/\[\[([^\]\n]*)$/);
    if (!match) {
      return null;
    }
    if (
      match.from > 0 &&
      context.state.sliceDoc(match.from - 1, match.from) === "!"
    ) {
      return null;
    }

    const prefixStart = match.from + 2;
    const rawTyped = match.text.slice(2);
    const query = rawTyped.toLowerCase();

    let targets: string[] = [];
    try {
      targets = await getTargets();
    } catch {
      return null;
    }

    const filtered = targets.filter((target) =>
      target.toLowerCase().includes(query),
    );
    if (filtered.length === 0) {
      return null;
    }

    const options: Completion[] = filtered.map((target) => ({
      label: target,
      type: "text",
      apply: (
        view: EditorView,
        _completion: Completion,
        from: number,
        to: number,
      ) => {
        const hasClosingBrackets =
          view.state.sliceDoc(to, to + 2) === "]]";
        const insert = hasClosingBrackets ? target : `${target}]]`;
        const replaceTo = hasClosingBrackets ? to + 2 : to;
        const cursor = from + target.length + 2;
        view.dispatch({
          changes: {
            from,
            to: replaceTo,
            insert: hasClosingBrackets ? `${target}]]` : insert,
          },
          selection: { anchor: cursor },
        });
      },
    }));

    return {
      from: prefixStart,
      options,
      filter: false,
    };
  };
}

export function createWikilinkAutocomplete(
  getTargets?: WikilinkTargetsFetcher,
): Extension {
  return autocompletion({
    override: [createWikilinkCompletionSource(getTargets)],
    activateOnTyping: true,
  });
}
