import "./vaultSidebar.css";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Search, X } from "lucide-react";
import { searchVault } from "../../shared/ipc";
import type { SearchHit } from "../../shared/types";

export interface QuickSearchModalProps {
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
  onSelectNote: (relPath: string, lineNumber?: number) => void | Promise<void>;
  onSearchVault?: (query: string) => Promise<SearchHit[]>;
  enableGlobalShortcuts?: boolean;
}

const SEARCH_DEBOUNCE_MS = 120;

export function QuickSearchModal({
  isOpen,
  onOpen,
  onClose,
  onSelectNote,
  onSearchVault,
  enableGlobalShortcuts = true,
}: QuickSearchModalProps) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const latestSearchSeqRef = useRef(0);

  // Global keyboard shortcuts: Ctrl+P / Cmd+P and Ctrl+Shift+F / Cmd+Shift+F
  useEffect(() => {
    if (!enableGlobalShortcuts) {
      return;
    }

    const handleWindowKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && !e.shiftKey && !e.altKey && key === "p") {
        e.preventDefault();
        e.stopPropagation();
        onOpen();
        return;
      }

      if (mod && e.shiftKey && !e.altKey && key === "f") {
        e.preventDefault();
        e.stopPropagation();
        onOpen();
        return;
      }

      if (isOpen && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };

    window.addEventListener("keydown", handleWindowKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleWindowKeyDown, {
        capture: true,
      });
    };
  }, [enableGlobalShortcuts, isOpen, onOpen, onClose]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setQuery("");
    setHits([]);
    setSelectedIndex(0);
    setLoading(false);
    setErrorMsg(null);
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const trimmed = query.trim();
    if (!trimmed) {
      latestSearchSeqRef.current += 1;
      setHits([]);
      setSelectedIndex(0);
      setLoading(false);
      setErrorMsg(null);
      return;
    }

    const seq = ++latestSearchSeqRef.current;
    setHits([]);
    setSelectedIndex(0);
    setErrorMsg(null);
    setLoading(true);
    const timer = setTimeout(() => {
      const searchFn = onSearchVault ?? searchVault;
      void searchFn(trimmed)
        .then((results) => {
          if (latestSearchSeqRef.current !== seq) {
            return;
          }
          setHits(results);
          setSelectedIndex(0);
          setErrorMsg(null);
        })
        .catch((err) => {
          if (latestSearchSeqRef.current !== seq) {
            return;
          }
          setHits([]);
          setErrorMsg(
            err instanceof Error ? err.message : "Erro ao buscar no Vault.",
          );
        })
        .finally(() => {
          if (latestSearchSeqRef.current === seq) {
            setLoading(false);
          }
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [isOpen, query, onSearchVault]);

  if (!isOpen) {
    return null;
  }

  const selectHit = (hit: SearchHit) => {
    void onSelectNote(hit.relPath, hit.lineNumber);
    onClose();
  };

  const handleInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (hits.length > 0) {
        setSelectedIndex((prev) => (prev + 1) % hits.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (hits.length > 0) {
        setSelectedIndex((prev) => (prev - 1 + hits.length) % hits.length);
      }
    } else if (e.key === "Enter" && !loading && hits.length > 0) {
      e.preventDefault();
      const target = hits[selectedIndex] ?? hits[0];
      if (target) {
        selectHit(target);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  return (
    <div
      className="inkmd-quick-search-backdrop"
      data-testid="quick-search-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="inkmd-quick-search-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Busca rápida no Vault"
        data-testid="quick-search-modal"
      >
        <div className="inkmd-quick-search-input-row">
          <Search size={18} aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            className="inkmd-quick-search-input"
            placeholder="Buscar notas por título ou conteúdo..."
            aria-label="Buscar notas no Vault"
            data-testid="quick-search-input"
            value={query}
            onChange={(e) => {
              const nextQuery = e.target.value;
              setQuery(nextQuery);
              setHits([]);
              setSelectedIndex(0);
              setErrorMsg(null);
              setLoading(Boolean(nextQuery.trim()));
            }}
            onKeyDown={handleInputKeyDown}
          />
          <button
            type="button"
            className="touch-target"
            aria-label="Fechar busca rápida"
            data-testid="quick-search-close-btn"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div
          className="inkmd-quick-search-results"
          data-testid="quick-search-results"
        >
          {errorMsg ? (
            <div className="inkmd-quick-search-empty">{errorMsg}</div>
          ) : !query.trim() ? (
            <div className="inkmd-quick-search-empty">
              Digite para pesquisar títulos, trechos Markdown ou fórmulas no
              Vault.
            </div>
          ) : loading && hits.length === 0 ? (
            <div className="inkmd-quick-search-empty">Pesquisando...</div>
          ) : hits.length === 0 ? (
            <div className="inkmd-quick-search-empty">
              Nenhuma nota encontrada para &ldquo;{query.trim()}&rdquo;.
            </div>
          ) : (
            hits.map((hit, idx) => (
              <button
                key={`${hit.relPath}:${hit.lineNumber ?? 0}:${idx}`}
                type="button"
                className={`inkmd-quick-search-hit touch-target-row${
                  idx === selectedIndex ? " is-selected" : ""
                }`}
                data-testid={`quick-search-hit-${hit.relPath}`}
                onClick={() => selectHit(hit)}
              >
                <span className="inkmd-quick-search-hit-header">
                  <span className="inkmd-quick-search-hit-title">
                    {hit.title}
                  </span>
                  <span className="inkmd-quick-search-hit-path">
                    {hit.relPath}
                    {hit.lineNumber ? ` · L${hit.lineNumber}` : ""}
                  </span>
                </span>
                <span className="inkmd-quick-search-hit-snippet">
                  {hit.snippet}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
