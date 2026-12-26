# Frontend Source (`src`)

## Overview
React 19 + TypeScript frontend source root for InkMD. Bootstraps the application in `main.tsx` and groups the root application shell (`app`), domain feature modules (`features`), pure utility libraries (`lib`), and shared IPC/domain contracts (`shared`).

## Interface
- `[main.tsx:createRoot]`: Application entrypoint importing `./index.css` and mounting `[app/App.tsx:App]` inside React `StrictMode` on `#root`.
- `[vite-env.d.ts:vite/client]`: Triple-slash reference enabling Vite ambient client types (`import.meta.env` and asset module declarations).
- [app](./app/README.md): Root React shell (`App`, `SplitViewShell`, `ThemeContext`) orchestrating layout, themes, vault/note lifecycle, canvas/editor integration, and IPC persistence.
- [features](./features/README.md): Intermediate blueprint rolling up InkMD's four feature packages (`canvas`, `editor` + `editor/extensions`, `model-setup`, `vault-sidebar`).
- [lib](./lib/README.md): Intermediate blueprint grouping pure frontend utility libraries (`svg-exporter`).
- [shared](./shared/README.md): Shared frontend TypeScript domain contracts (`types.ts`) and typed Tauri v2 IPC wrappers with mock/localStorage fallbacks (`ipc.ts`).

## Invariants
- `[main.tsx:createRoot]`: Assumes `document.getElementById("root")` returns a non-null DOM element (enforced via non-null assertion against root `index.html`).
- `[main.tsx:StrictMode]`: Always mounts `[app/App.tsx:App]` wrapped in React `StrictMode`, which in turn guarantees `ThemeProvider` wraps the entire shell.
- All frontend-to-backend communication routes through [shared](./shared/README.md) (`src/shared/ipc.ts` and `src/shared/types.ts`), maintaining wire compatibility with [src-tauri/src](../src-tauri/src/README.md).

## Side Effects
- `[main.tsx:createRoot]`: Loads global CSS via side-effect import `./index.css`, queries `document.getElementById("root")`, and mounts the React DOM tree.

## Verification
- Run: `npm test`
- Typecheck: `npm run typecheck`
