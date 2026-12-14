import {
  blocksText,
  esc,
  fmtCost,
  fmtTime,
  getSendKey,
  getThinkingPref,
  icon,
  isTouch,
  renderMarkdown,
} from "../ui.ts";
import { openSession, state, type AskRequest, type Block, type CommandInfo, type Message } from "../state.ts";

export function renderBlocks(blocks: Block[]): string {
  return blocks
    .map((block) => {
      if (block.type === "text") return `<div class="md">${renderMarkdown(block.text)}</div>`;
      if (block.type === "thinking") {
        const pref = getThinkingPref();
        if (pref === "hidden") return "";
        return `<details class="meta-line-details think" ${pref === "expanded" ? "open" : ""}><summary class="meta-line">${icon("bulb", "xs")}<span>Thinking</span><span class="chev">${icon("chevronDown", "xs")}</span></summary><pre>${esc(block.text)}</pre></details>`;
      }
      if (block.type === "toolCall") {
        if (block.name === "ask_user") return "";
        return `<div class="meta-line tool">${icon("terminal", "xs")}<span class="mono">${esc(block.name)}</span><span class="mono args">${esc(block.args)}</span></div>`;
      }
      if (block.data !== undefined && block.mimeType !== undefined) {
        return `<button class="thumb"><img src="data:${block.mimeType};base64,${block.data}" alt="Image" /></button>`;
      }
      return `<div class="meta-line">${icon("image", "xs")}<span>Image</span></div>`;
    })
    .join("");
}

export function findAsk(askId: string): AskRequest | undefined {
  for (const message of state.messages) {
    if (message.role !== "toolResult" || message.toolName !== "ask_user") continue;
    const ask = (message.details as { ask?: AskRequest } | undefined)?.ask;
    if (ask?.askId === askId) return ask;
  }
  return undefined;
}

export function answeredAskIds(): Set<string> {
  const ids = new Set<string>();
  for (const message of state.messages) {
    if (message.role !== "user") continue;
    const match = /\[ask_user:([a-z0-9]+)\]/.exec(blocksText(message.blocks));
    if (match !== null) ids.add(match[1]);
  }
  return ids;
}

export function renderAskCard(ask: AskRequest, answered: Set<string>): string {
  const done = answered.has(ask.askId);
  const draft = state.askDraft[ask.askId] ?? {};
  const single = ask.questions.length === 1 && ask.questions[0].multiple !== true;
  const questionsHtml = ask.questions
    .map((question) => {
      const picked = draft[question.id] ?? [];
      const optionsHtml = question.options
        .map((option) => {
          const on = picked.includes(option.value);
          return `<button class="ask-opt ${on ? "selected" : ""}" data-action="ask-pick" data-ask="${esc(ask.askId)}" data-q="${esc(question.id)}" data-value="${esc(option.value)}" ${done ? "disabled" : ""}>
            <span class="ask-opt-label">${esc(option.label)}</span>
            ${option.detail === undefined ? "" : `<span class="ask-opt-detail">${esc(option.detail)}</span>`}
          </button>`;
        })
        .join("");
      return `<div class="ask-q">
        <div class="ask-q-head"><span class="micro">${question.multiple ? "Pick any" : "Pick one"}</span><span class="ask-q-text">${esc(question.question)}</span></div>
        ${question.detail === undefined ? "" : `<div class="ask-q-detail">${esc(question.detail)}</div>`}
        <div class="ask-options">${optionsHtml}</div>
      </div>`;
    })
    .join("");
  const foot = done
    ? `<div class="ask-foot"><span class="micro">Answered</span></div>`
    : `<div class="ask-foot">
        ${single ? `<span class="micro">Tap a choice</span>` : `<button class="btn" data-action="ask-submit" data-ask="${esc(ask.askId)}">Send answers</button>`}
        <button class="textbtn" data-action="ask-skip" data-ask="${esc(ask.askId)}">Skip</button>
      </div>`;
  return `<div class="ask">${questionsHtml}${foot}</div>`;
}

export function renderMessage(message: Message, index: number, answered: Set<string>): string {
  if (message.role === "user") {
    const imageBlocks = message.blocks.filter((block): block is { type: "image"; data?: string; mimeType?: string } => block.type === "image");
    const withData = imageBlocks.filter((block) => block.data !== undefined);
    const text = blocksText(message.blocks).replace(/^\[ask_user:[a-z0-9]+\]\n?/i, "");
    const imagesHtml = withData
      .map((block) => `<button class="thumb"><img src="data:${block.mimeType ?? "image/png"};base64,${block.data}" alt="Attached image" /></button>`)
      .join("");
    const placeholder = imageBlocks.length > withData.length ? `${text === "" ? "" : "\n"}${imageBlocks.length - withData.length} image(s)` : "";
    return `<div class="turn">
      <div class="you-row"><span class="micro">You</span><span class="you-time">${fmtTime(message.timestamp)}</span></div>
      ${text === "" ? "" : `<div class="bubble">${esc(text + placeholder)}</div>`}
      ${imagesHtml === "" ? "" : `<div class="img-row">${imagesHtml}</div>`}
    </div>`;
  }
  if (message.role === "assistant") {
    const error = message.errorMessage ? `<div class="notice">${esc(message.errorMessage)}</div>` : "";
    return `<div class="assistant">
      <div class="assistant-head"><div class="who"><span class="tau-mark">τ</span><span class="micro">Tau</span></div></div>
      ${renderBlocks(message.blocks)}${error}
      <div class="footrow"><button class="textbtn" data-action="copy-message" data-index="${index}">${icon("copy", "xs")}Copy</button></div>
    </div>`;
  }
  if (message.role === "toolResult") {
    const ask = message.toolName === "ask_user" ? (message.details as { ask?: AskRequest } | undefined)?.ask : undefined;
    if (ask !== undefined && Array.isArray(ask.questions)) return renderAskCard(ask, answered);
    const bad = message.isError === true;
    const images = message.blocks.filter((block): block is { type: "image"; data?: string; mimeType?: string } => block.type === "image" && block.data !== undefined);
    const imagesHtml = images
      .map((block) => `<button class="thumb"><img src="data:${block.mimeType ?? "image/png"};base64,${block.data}" alt="Tool image" /></button>`)
      .join("");
    return `<details class="meta-line-details"><summary class="meta-line tool">${icon("terminal", "xs")}<span class="mono">${esc(message.toolName ?? "tool")}</span><span class="res ${bad ? "bad" : ""}">${bad ? "✕ failed" : "✓ ok"}</span></summary><pre>${esc(blocksText(message.blocks))}</pre>${imagesHtml === "" ? "" : `<div class="img-row">${imagesHtml}</div>`}</details>`;
  }
  const text = blocksText(message.blocks);
  return text === "" ? "" : `<div class="md">${esc(text)}</div>`;
}


export function slashQuery(draft: string): string | null {
  return /^\/[^\s]*$/.test(draft) ? draft.slice(1).toLowerCase() : null;
}

export function filteredCommands(): CommandInfo[] {
  if (!state.slashOpen) return [];
  const query = slashQuery(state.draft);
  if (query === null) return [];
  return state.commands.filter((command) => command.name.toLowerCase().includes(query)).slice(0, 8);
}

export function slashMenuHtml(): string {
  const items = filteredCommands();
  if (items.length === 0) return "";
  const index = Math.min(state.slashIndex, items.length - 1);
  return `<div class="slash-menu">${items
    .map(
      (command, itemIndex) =>
        `<button class="slash-item ${itemIndex === index ? "active" : ""}" data-action="pick-command" data-command="${esc(command.name)}">
          <span class="slash-name">/${esc(command.name)}${command.argumentHint === undefined ? "" : ` ${esc(command.argumentHint)}`}</span>
          <span class="slash-desc">${esc(command.description)}</span>
        </button>`,
    )
    .join("")}</div>`;
}


export function chatHtml(): string {
  const session = openSession(state.openSessionId);
  if (session === undefined) return `<p class="empty">Session not found.</p>`;
  const hasLive = state.live.text !== "" || state.live.thinking !== "";
  const last = state.messages[state.messages.length - 1];
  const messages = hasLive && last?.role === "assistant" ? state.messages.slice(0, -1) : state.messages;
  const answered = answeredAskIds();
  const filesButton = session.kind === "project" ? `<button class="chip" data-action="open-files">${icon("folder", "xs")}Files</button>` : "";
  const modelName = state.chatState.model?.name ?? "Default model";
  const thinking = state.chatState.thinkingLevel === "" ? "" : state.chatState.thinkingLevel;
  const barLevels = state.chatState.thinkingLevels.length > 0 ? state.chatState.thinkingLevels : ["off", "low", "medium", "high"];
  const thinkingBars = barLevels
    .map((level, index) => {
      const height = barLevels.length <= 1 ? 12 : 4 + Math.round((index / (barLevels.length - 1)) * 12);
      return `<span class="${level === thinking ? "active" : ""}" style="height:${height}px"></span>`;
    })
    .join("");
  const contextPercent = state.contextUsage?.percent;
  const contextLabel = typeof contextPercent === "number" ? `${Math.round(contextPercent)}% context` : "— context";
  const contextClass = typeof contextPercent === "number" && contextPercent >= 80 ? "warn" : "";
  const renaming = state.renaming !== null && state.renaming.id === session.id;
  const titleHtml = renaming
    ? `<input class="chat-title-input" id="rename-input" type="text" value="${esc(state.renaming?.value ?? "")}" autocomplete="off" />`
    : `<button class="chat-title" data-action="start-rename" title="Rename"><span>${esc(session.title)}</span><span class="edit-hint">${icon("pencil", "xs")}</span></button>`;
  const attachments = state.attachments
    .map(
      (attachment, index) =>
        `<span class="attachment"><img src="data:${attachment.mimeType};base64,${attachment.data}" alt="${esc(attachment.name)}" /><button class="attachment-x" data-action="remove-attachment" data-index="${index}" aria-label="Remove image">×</button></span>`,
    )
    .join("");
  const queued = [
    ...state.queue.steering.map((text) => `<span class="queue-chip steer">Steer: ${esc(text)}</span>`),
    ...state.queue.followUp.map((text) => `<span class="queue-chip">Queued: ${esc(text)}</span>`),
  ].join("");
  const modeBar = state.streaming
    ? `<div class="mode-bar">
        <button class="seg ${state.sendMode === "followUp" ? "active" : ""}" data-action="send-mode" data-mode="followUp">Queue</button>
        <button class="seg ${state.sendMode === "steer" ? "active" : ""}" data-action="send-mode" data-mode="steer">Steer</button>
      </div>`
    : "";
  return `<section class="chat">
    <header class="chat-head">
      <button class="iconbtn" data-action="back" aria-label="Back">${icon("chevronLeft")}</button>
      <div class="chat-head-main">
        ${titleHtml}
      </div>
      ${filesButton}
    </header>
    <div class="transcript" id="transcript" data-session="${esc(state.openSessionId ?? "")}">
      ${messages.map((message, index) => renderMessage(message, index, answered)).join("")}
      <div class="assistant" id="live-msg" hidden>
        <div class="assistant-head">
          <div class="who"><span class="tau-mark">τ</span><span class="micro">Tau</span></div>
          <span class="live-status" id="live-status"></span>
        </div>
        <details class="meta-line-details" id="live-thinking" hidden><summary class="meta-line">${icon("bulb", "xs")}<span>Thinking</span><span class="chev">${icon("chevronDown", "xs")}</span></summary><pre id="live-thinking-text"></pre></details>
        <div class="live-text" id="live-text"></div>
      </div>
      ${state.notice === "" ? "" : `<div class="notice">${esc(state.notice)}</div>`}
    </div>
    ${previewHtml()}
    <div class="composer-area">
      <button class="jump-btn" id="jump-btn" data-action="jump-bottom" aria-label="Jump to latest" hidden>${icon("arrowDown", "sm")}</button>
      ${slashMenuHtml()}
      ${attachments === "" ? "" : `<div class="attachments">${attachments}</div>`}
      ${queued === "" ? "" : `<div class="queue-bar">${queued}</div>`}
      ${modeBar}
      <div class="composer">
        <input id="file-input" type="file" accept="image/*" multiple hidden />
        <div class="composer-box">
          <button class="iconbtn attach" data-action="attach" aria-label="Attach image">${icon("plus", "sm")}</button>
          <textarea id="composer" rows="1" placeholder="Message…">${esc(state.draft)}</textarea>
          <button class="round send" data-action="send" aria-label="Send">${icon("arrowUp", "sm")}</button>
        </div>
        ${state.streaming ? `<button class="round stop" data-action="stop" aria-label="Stop">${icon("stop", "sm")}</button>` : ""}
      </div>
      <div class="composer-meta">
        <button class="meta-left" data-action="open-picker" aria-label="Model and thinking settings">
          <span class="meta-model">${esc(modelName)}</span>
          <span class="thinking-bars" role="img" aria-label="Thinking level: ${esc(thinking === "" ? "default" : thinking)}">${thinkingBars}</span>
          ${icon("chevronDown", "xs")}
        </button>
        <div class="meta-right">
          <span title="Session cost">${fmtCost(state.sessionCost)}</span>
          <span class="${contextClass}" title="Context used">${contextLabel}</span>
          ${state.streaming ? `<span class="work-spinner" role="status" aria-label="Agent working"></span>` : ""}
        </div>
      </div>
        <div class="composer-hint"><span>${isTouch() ? "Return adds a newline · tap ↑ to send" : getSendKey() === "meta" ? "⌘ Enter to send" : "Enter to send"}</span>${isTouch() ? "" : `<span>Shift+Enter newline</span>`}</div>
    </div>
  </section>`;
}

export function previewHtml(): string {
  const preview = state.preview;
  if (preview.path === null) return "";
  const name = preview.path.split("/").pop() ?? preview.path;
  const body = preview.error !== ""
    ? `<p class="notice">${esc(preview.error)}</p>`
    : preview.content === ""
      ? `<p class="empty">Waiting for SVG…</p>`
      : `<img src="data:image/svg+xml;charset=utf-8,${esc(encodeURIComponent(preview.content))}" alt="${esc(preview.path)}" />`;
  const position = preview.x === null || preview.y === null ? "" : ` style="left:${preview.x}px;top:${preview.y}px;right:auto"`;
  return `<aside class="preview-float ${preview.minimized ? "minimized" : ""}"${position} aria-label="SVG preview">
    <header class="preview-head">
      <button class="preview-title mono" data-action="reveal-preview-file" title="Open ${esc(preview.path)} in Files" aria-label="Open ${esc(preview.path)} in Files">${esc(name)}</button>
      <button class="iconbtn" data-action="toggle-preview" aria-label="${preview.minimized ? "Expand preview" : "Minimize preview"}" aria-expanded="${!preview.minimized}">${icon(preview.minimized ? "chevronRight" : "chevronDown", "sm")}</button>
      <button class="iconbtn" data-action="close-preview" aria-label="Close preview">${icon("x", "sm")}</button>
    </header>
    ${preview.minimized ? "" : `<div class="preview-body">${body}</div>`}
  </aside>`;
}
