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
import { formatTokenRate } from "../tokenRate.ts";
import { openSession, state, type AskRequest, type Block, type CommandInfo, type Message } from "../state.ts";

const TOOL_ICONS: Record<string, string> = {
  read: "file",
  write: "pencil",
  edit: "pencil",
  ls: "folder",
  find: "search",
  grep: "search",
  ask_user: "chat",
};

export function toolIcon(name: string): string {
  return TOOL_ICONS[name] ?? "terminal";
}

export function liveProcessText(): string {
  const lines: string[] = [];
  if (state.live.tool !== "") lines.push(`Running ${state.live.tool}`);
  else if (state.live.status.startsWith("Retrying")) lines.push(state.live.status);
  const thinkingLines = state.live.thinking
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "");
  if (thinkingLines.length > 0) lines.push(...thinkingLines.slice(-4));
  return lines.join("\n");
}

function toolErrors(): Map<string, string> {
  const errors = new Map<string, string>();
  for (const message of state.messages) {
    if (message.role === "toolResult" && message.isError === true && message.toolCallId !== undefined) {
      errors.set(message.toolCallId, blocksText(message.blocks));
    }
  }
  return errors;
}

function renderActivity(blocks: Block[], errors: Map<string, string>, liveHost = ""): string {
  const pref = getThinkingPref();
  const chips = blocks.flatMap((block) => {
    if (block.type === "thinking") {
      return [`<span class="sq think" title="Thinking" aria-label="Thinking">${icon("bulb", "xs")}</span>`];
    }
    if (block.type !== "toolCall" || block.name === "ask_user") return [];
    const bad = block.id !== undefined && errors.has(block.id);
    const label = bad ? `${block.name} failed` : block.name;
    const title = block.args === "" ? label : `${label} ${block.args}`;
    return [`<span class="sq ${bad ? "bad" : ""}" title="${esc(title)}" aria-label="${esc(label)}">${icon(toolIcon(block.name), "xs")}</span>`];
  });
  if (chips.length === 0 && liveHost === "") return "";
  const row = `<div class="activity-row">${chips.join("")}${liveHost}</div>`;
  const details = blocks
    .filter((block) => block.type === "toolCall" ? block.name !== "ask_user" : block.type === "thinking" && pref !== "hidden")
    .map((block) => {
      if (block.type === "thinking") return `<pre>${esc(block.text)}</pre>`;
      if (block.type === "toolCall") {
        const line = `<div class="activity-line"><span class="mono">${esc(block.name)}</span><span class="mono args">${esc(block.args)}</span></div>`;
        const error = block.id === undefined ? undefined : errors.get(block.id);
        return error === undefined ? line : `${line}<pre>${esc(error)}</pre>`;
      }
      return "";
    })
    .join("");
  if (details === "") return row;
  return `<details class="activity" ${pref === "expanded" ? "open" : ""}><summary class="activity-row">${chips.join("")}${liveHost}</summary><div class="activity-body">${details}</div></details>`;
}

function endsWithActivity(blocks: Block[]): boolean {
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index]!;
    if (block.type === "text") return false;
    if (block.type === "image") return block.data === undefined || block.mimeType === undefined;
    if (block.type === "toolCall" && block.name === "ask_user") continue;
    return true;
  }
  return false;
}

export function renderBlocks(blocks: Block[], errors = new Map<string, string>(), liveHost = ""): string {
  let html = "";
  let activity: Block[] = [];
  let images: { data: string; mimeType: string }[] = [];
  const flushActivity = (liveHost = ""): void => {
    if (activity.length === 0) return;
    html += renderActivity(activity, errors, liveHost);
    activity = [];
  };
  const flushImages = (): void => {
    if (images.length === 0) return;
    html += `<div class="img-row">${images.map((image) => `<button class="thumb"><img src="data:${image.mimeType};base64,${image.data}" alt="Image" /></button>`).join("")}</div>`;
    images = [];
  };
  let tailActivity = false;
  for (const block of blocks) {
    if (block.type === "text") {
      flushActivity();
      flushImages();
      html += `<div class="md">${renderMarkdown(block.text)}</div>`;
      tailActivity = false;
    } else if (block.type === "image") {
      flushActivity();
      if (block.data !== undefined && block.mimeType !== undefined) {
        images.push({ data: block.data, mimeType: block.mimeType });
      } else {
        flushImages();
        html += `<div class="activity-row"><span class="sq" title="Image" aria-label="Image">${icon("image", "xs")}</span></div>`;
      }
      tailActivity = false;
    } else {
      flushImages();
      if (block.type === "toolCall" && block.name === "ask_user") continue;
      activity.push(block);
      tailActivity = true;
    }
  }
  flushActivity(tailActivity && liveHost !== "" ? liveHost : "");
  flushImages();
  return html;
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
  const customDraft = state.askCustom[ask.askId] ?? {};
  const single = ask.questions.length === 1 && ask.questions[0].multiple !== true;
  const anyCustom = ask.questions.some((question) => customDraft[question.id] !== undefined);
  const questionsHtml = ask.questions
    .map((question) => {
      const picked = draft[question.id] ?? [];
      const custom = customDraft[question.id];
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
        <button class="ask-opt ask-custom-toggle ${custom !== undefined ? "selected" : ""}" data-action="ask-custom-toggle" data-ask="${esc(ask.askId)}" data-q="${esc(question.id)}" ${done ? "disabled" : ""}>
          <span class="ask-opt-label">Write my own answer</span>
        </button>
        ${custom === undefined ? "" : `<input class="ask-custom-input" data-ask="${esc(ask.askId)}" data-q="${esc(question.id)}" value="${esc(custom)}" placeholder="Type your answer" ${done ? "disabled" : ""} />`}
      </div>`;
    })
    .join("");
  const foot = done
    ? `<div class="ask-foot"><span class="micro">Answered</span></div>`
    : `<div class="ask-foot">
        ${single && !anyCustom ? `<span class="micro">Tap a choice</span>` : `<button class="btn" data-action="ask-submit" data-ask="${esc(ask.askId)}">Send answers</button>`}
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
  const text = blocksText(message.blocks);
  return text === "" ? "" : `<div class="md">${esc(text)}</div>`;
}

export function renderAssistantGroup(
  entries: { message: Message; index: number }[],
  answered: Set<string>,
  errors = toolErrors(),
  live = false,
): string {
  let html = "";
  let blocks: Block[] = [];
  const copyIndices: number[] = [];
  const flush = (liveHost = ""): void => {
    if (blocks.length === 0) return;
    html += renderBlocks(blocks, errors, liveHost);
    blocks = [];
  };
  for (const { message, index } of entries) {
    if (message.role === "assistant") {
      copyIndices.push(index);
      blocks.push(...message.blocks);
      if (message.errorMessage !== undefined) {
        flush();
        html += `<div class="notice">${esc(message.errorMessage)}</div>`;
      }
    } else if (message.role === "toolResult") {
      const ask = message.toolName === "ask_user" ? (message.details as { ask?: AskRequest } | undefined)?.ask : undefined;
      if (ask !== undefined && Array.isArray(ask.questions)) {
        flush();
        html += renderAskCard(ask, answered);
        continue;
      }
      blocks.push(...message.blocks.filter((block) => block.type === "image" && block.data !== undefined));
    } else {
      blocks.push(...message.blocks);
    }
  }
  const retrying = state.live.status.startsWith("Retrying");
  const showActivity = state.streaming && (state.live.thinking !== "" || state.live.tool !== "");
  const showProcess = state.streaming && (retrying || showActivity);
  const showText = state.streaming && state.live.text !== "";
  const showLive = retrying || showActivity || showText;
  const attachChips = live && endsWithActivity(blocks);
  const liveChips = [
    state.live.thinking === "" ? "" : `<span class="sq think live" title="Thinking" aria-label="Thinking">${icon("bulb", "xs")}</span>`,
    state.live.tool === "" ? "" : `<span class="sq live" title="${esc(state.live.tool)}" aria-label="${esc(state.live.tool)}">${icon(toolIcon(state.live.tool), "xs")}</span>`,
  ].join("");
  const processText = liveProcessText();
  const processVisible = live && state.liveOpen && showProcess && processText !== "";
  const toggle = `<button class="live-toggle" id="live-toggle" data-action="toggle-live" aria-label="${state.liveOpen ? "Hide active process" : "Show active process"}" aria-expanded="${state.liveOpen && showProcess}"${live && showProcess ? "" : " hidden"}>${icon(state.liveOpen && showProcess ? "chevronDown" : "chevronRight", "xs")}</button>`;
  const inlineChips = attachChips
    ? `<span class="live-chips" id="live-activity"${live && showActivity && liveChips !== "" ? "" : " hidden"}>${live && showActivity ? liveChips : ""}</span>${live ? toggle : ""}`
    : "";
  flush(attachChips ? inlineChips : "");
  const standalone = live && entries.length === 0;
  const activityRow = live && !attachChips
    ? `<div class="activity-row" id="live-activity-row"${showActivity || showProcess ? "" : " hidden"}><span class="live-chips" id="live-activity"${showActivity && liveChips !== "" ? "" : " hidden"}>${showActivity ? liveChips : ""}</span>${toggle}</div>`
    : "";
  const liveTextVisible = live && showText && state.live.text !== "";
  const slotVisible = attachChips ? liveTextVisible || processVisible : showActivity || liveTextVisible || processVisible;
  const liveSlot = live
    ? `<div class="live-slot" id="live-slot"${slotVisible ? "" : " hidden"}>
        ${activityRow}
        <pre class="live-process" id="live-process"${processVisible ? "" : " hidden"}><span id="live-process-text">${processVisible ? esc(processText) : ""}</span></pre>
        <div class="live-text" id="live-text"${liveTextVisible ? "" : " hidden"}>${live ? esc(state.live.text) : ""}</div>
      </div>`
    : "";
  const status = live
    ? `<span class="live-status" id="live-status"${retrying ? "" : " hidden"}>${retrying ? esc(state.live.status) : ""}</span>`
    : "";
  const copy = copyIndices.length === 0 || (live && state.streaming)
    ? ""
    : `<div class="footrow"><button class="textbtn" data-action="copy-message" data-indices="${copyIndices.join(",")}">${icon("copy", "xs")}Copy</button></div>`;
  return `<div class="assistant"${standalone ? ` id="live-msg"${live && showLive ? "" : " hidden"}` : ""}>
    <div class="assistant-head"><div class="who"><span class="tau-mark">τ</span><span class="micro">Tau</span></div>${status}</div>
    ${html}${liveSlot}${copy}
  </div>`;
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
  const hasLive = state.streaming && (state.live.text !== "" || state.live.thinking !== "");
  const last = state.messages[state.messages.length - 1];
  const messages = hasLive && last?.role === "assistant" ? state.messages.slice(0, -1) : state.messages;
  const answered = answeredAskIds();
  const errors = toolErrors();
  let transcriptHtml = "";
  let group: { message: Message; index: number }[] = [];
  const flushGroup = (live: boolean): void => {
    if (group.length === 0 && !live) return;
    transcriptHtml += renderAssistantGroup(group, answered, errors, live);
    group = [];
  };
  messages.forEach((message, index) => {
    if (message.role === "user") {
      flushGroup(false);
      transcriptHtml += renderMessage(message, index, answered);
    } else {
      group.push({ message, index });
    }
  });
  flushGroup(true);
  const filesButton = session.kind === "project" || session.kind === "review" ? `<button class="chip" data-action="open-files">${icon("folder", "xs")}Files</button>` : "";
  const review = session.kind === "review" ? session.review : undefined;
  const reviewRole = review?.role === "plan" ? "Plan" : review?.role === "apply" ? "Address" : "Review";
  const reviewContext = review === undefined
    ? ""
    : `<div class="pr-context">
        <span class="role">${reviewRole}</span>
        <span class="t"><a href="${esc(review.url)}" target="_blank" rel="noopener noreferrer"><b>${esc(review.repoDisplay)} #${review.number}</b></a> · <span class="mono-s">worktree ${esc(review.worktreePath.replace(/^.*\/\.tau\//, "~/.tau/"))}</span></span>
      </div>`;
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
  const queueChip = (text: string, label: string, kind: "steer" | "followUp", index: number) =>
    `<span class="queue-chip ${kind === "steer" ? "steer" : ""}">
      <span class="queue-text">${label}${esc(text)}</span>
      <button class="queue-x" data-action="remove-queued" data-kind="${kind}" data-index="${index}" aria-label="Remove queued message">×</button>
    </span>`;
  const queued = [
    ...state.queue.steering.map((text, index) => queueChip(text, "Steer: ", "steer", index)),
    ...state.queue.followUp.map((text, index) => queueChip(text, "Queued: ", "followUp", index)),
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
      ${state.catchingUp && state.connected ? `<span class="catchup" role="status" aria-live="polite"><span class="work-spinner" aria-hidden="true"></span>Catching up…</span>` : ""}
      ${filesButton}
    </header>
    ${reviewContext}
    <div class="transcript" id="transcript" data-session="${esc(state.openSessionId ?? "")}">
      ${transcriptHtml}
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
          ${state.streaming ? `<button class="round stop" data-action="stop" aria-label="Stop">${icon("stop", "sm")}</button>` : ""}
          <button class="round send" data-action="send" aria-label="Send">${icon("arrowUp", "sm")}</button>
        </div>
      </div>
      <div class="composer-meta">
        <button class="meta-left" data-action="open-picker" aria-label="Model and thinking settings">
          <span class="meta-model">${esc(modelName)}</span>
          <span class="thinking-bars" role="img" aria-label="Thinking level: ${esc(thinking === "" ? "default" : thinking)}">${thinkingBars}</span>
          ${icon("chevronDown", "xs")}
        </button>
        <div class="meta-right">
          ${state.streaming ? `<span class="work-spinner" role="status" aria-label="Agent working"></span>` : ""}
          <span id="live-rate" title="Estimated output tokens per second"${state.streaming && state.liveRate !== null ? "" : " hidden"}>${state.streaming ? esc(formatTokenRate(state.liveRate)) : ""}</span>
          <span title="${state.sessionCostEstimated ? "Estimated from model list prices; provider billing may differ" : "Session cost reported by provider"}">${fmtCost(state.sessionCost, state.sessionCostEstimated)}</span>
          <span class="${contextClass}" title="Context used">${contextLabel}</span>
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
