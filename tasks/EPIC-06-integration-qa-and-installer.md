# EPIC-06 — Integração E2E, Persistência de Workspace & Instalador Windows

**Onda:** 3 (Executar após conclusão dos Épicos 02, 03, 04 e 05)  
**Escopo Principal:** `src/app/`, `src-tauri/src/commands/`, `src-tauri/tauri.conf.json`  
**Referências Obrigatórias:** Todos os documentos em `docs/`

<objective>
Conectar todos os módulos reais (Vault Rust + Canvas Touch + Motor ONNX DirectML + Editor Live Preview), persistir o estado de trabalho do usuário entre sessões, validar todos os fluxos de ponta a ponta em temas Claro e Escuro e configurar o empacotamento Windows (`.msi` / NSIS `.exe`) abaixo de 20 MB.
</objective>

---

## Checklist de Tasks

- [x] **T6.1 — Ligação Completa dos Comandos IPC (`src-tauri/src/commands/`):**
  - Substituir todos os *stubs* criados no `EPIC-01` pelas chamadas reais aos módulos `vault`, `search`, `models` e `inference` gerenciados via `tauri::State<AppState>`.
  - Garantir tratamento padronizado de erros retornando mensagens claras em português para *toasts* não intrusivos na UI.

- [x] **T6.2 — Orquestração E2E no Shell (`src/app/`):**
  - Conectar seleção de nota na Sidebar → `load_note` → popular `InkCanvas` (traços + altura + zoom + scroll) e `MarkdownLiveEditor` (conteúdo `.md`) simultaneamente.
  - Garantir *flush* imediato de *auto-saves* pendentes (`save_markdown` e `save_sidecar`) antes de trocar de nota ou fechar a janela do aplicativo (`onCloseRequested`).
  - Conectar ações do Menu Flutuante do Laço (`Texto`, `$Inline$`, `$$Bloco$$`, `SVG`) ao `transcribe_strokes` / `save_svg_asset` e inserir imediatamente no `MarkdownLiveEditor` na posição ativa do cursor.
  - Conectar clique em `[[Nota]]` para abrir a nota alvo (ou perguntar/criar automaticamente caso ainda não exista no Vault).

- [x] **T6.3 — Persistência de Sessão (`.inkmd/workspace.json` + Config Local):**
  - Lembrar último Vault aberto no Windows (`%LOCALAPPDATA%\InkMD\app_config.json`) para reabrir direto onde o usuário parou.
  - Salvar em `<VaultRoot>/.inkmd/workspace.json`: última nota aberta, modo de visualização (`canvas` | `split` | `editor`), proporção do divisor, tema ativo (`light` | `dark`) e preferência de destaque de traços convertidos.

- [x] **T6.4 — Bateria de Qualidade, Performance e Validação Sintática:**
  - Verificar validação `KaTeX` pós-OCR: caso o modelo ONNX retorne algum comando incomum inválido, exibir aviso sutil e abrir a linha para correção rápida sem quebrar o editor.
  - Testar troca Tema Claro ↔ Tema Escuro com notas contendo textos, fórmulas `KaTeX` e diagramas `![[assets/*.svg]]` já inseridos.
  - Verificar memória em repouso (`< 200 MB`) e descarga automática da sessão ONNX após inatividade.

- [x] **T6.5 — Configuração de Build e Instalador Windows (`tauri.conf.json`):**
  - Configurar identificador do produto, permissões mínimas de segurança (Capabilities Tauri v2, `assetProtocol` habilitado para renderizar `assets/*.svg` locais do Vault), ícone de alta resolução e empacotamento NSIS `.exe` / WiX `.msi`.
  - Confirmar que nenhum peso `.onnx` está embutido nos *resources* do binário, mantendo o instalador final `< 20 MB`.

---

<acceptance_criteria>
1. Fluxo completo validado: Abrir Vault → Criar Nota → Escrever texto, equação e desenho no Canvas → Converter os 3 tipos via Laço → Visualizar `.md` renderizado com `KaTeX` e `.svg` adaptável ao lado → Fechar e reabrir o app mantendo tudo intacto.
2. Abrir a mesma pasta do Vault em qualquer leitor Markdown externo (ex.: Obsidian) exibe o `.md`, as fórmulas `$...$` / `$$...$$` e os diagramas `.svg` sem lixo de metadados.
3. `npm run tauri build` gera instalador Windows funcional com tamanho `< 20 MB`.
</acceptance_criteria>
