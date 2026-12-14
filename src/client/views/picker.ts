import { state, type ModelInfo } from "../state.ts";
import { esc, favKey, fmtCost, getFavModels, icon } from "../ui.ts";

export function shortLevel(level: string): string {
  if (level === "minimal") return "min";
  if (level === "medium") return "med";
  return level;
}

let entering = false;
let closing = false;

export function markPickerOpened(): void {
  entering = true;
  closing = false;
}

export function markPickerClosing(): void {
  closing = true;
}

export function isPickerClosing(): boolean {
  return closing;
}

export function pickerHtml(): string {
  if (state.picker.open !== true) {
    entering = false;
    closing = false;
    return "";
  }
  const enterClass = entering ? " entering" : "";
  const closeClass = closing ? " closing" : "";
  entering = false;
  const search = state.picker.search.trim().toLowerCase();
  const models = state.picker.models.filter(
    (model) =>
      search === "" ||
      model.name.toLowerCase().includes(search) ||
      model.id.toLowerCase().includes(search) ||
      model.provider.toLowerCase().includes(search),
  );
  const current = state.chatState.model;
  const levels = state.chatState.thinkingLevels;
  const activeLevel = state.chatState.thinkingLevel;
  const favs = getFavModels();
  const bars = levels
    .map((level, index) => {
      const height = levels.length <= 1 ? 44 : 16 + Math.round((index / (levels.length - 1)) * 44);
      return `<button class="level ${level === activeLevel ? "active" : ""}" data-action="set-thinking" data-level="${esc(level)}">
        <span class="level-bar" style="height:${height}px"></span>
        <span class="level-label">${esc(shortLevel(level))}</span>
      </button>`;
    })
    .join("");
  const rowFor = (model: ModelInfo) => {
    const active = current !== null && current.provider === model.provider && current.id === model.id;
    const pinned = favs.includes(favKey(model));
    return `<div class="model-row-wrap">
      <button class="model-row ${active ? "active" : ""}" data-action="set-model" data-provider="${esc(model.provider)}" data-model="${esc(model.id)}">
        <span class="model-name">${esc(model.name)}</span>
        <span class="model-tags">${model.reasoning ? `<span class="tag">Reasoning</span>` : ""}</span>
        <span class="model-check">${active ? icon("check", "xs") : ""}</span>
      </button>
      <button class="model-pin ${pinned ? "active" : ""}" data-action="toggle-fav" data-provider="${esc(model.provider)}" data-model="${esc(model.id)}" aria-label="${pinned ? "Unpin model" : "Pin model"}" aria-pressed="${pinned}">${icon("star", "sm")}</button>
    </div>`;
  };
  const pinnedModels = models.filter((model) => favs.includes(favKey(model)));
  const byProvider = new Map<string, ModelInfo[]>();
  for (const model of models) {
    if (favs.includes(favKey(model))) continue;
    const list = byProvider.get(model.provider) ?? [];
    list.push(model);
    byProvider.set(model.provider, list);
  }
  const pinnedGroup = pinnedModels.length === 0
    ? ""
    : `<div class="micro provider-label">Favourites</div>${pinnedModels.map(rowFor).join("")}`;
  const groups = [...byProvider]
    .map(([provider, list]) => `<div class="micro provider-label">${esc(provider)}</div>${list.map(rowFor).join("")}`)
    .join("");
  const errorLine = state.picker.error === "" ? "" : `<p class="notice">${esc(state.picker.error)}</p>`;
  return `<div class="sheet-backdrop${enterClass}${closeClass}" data-action="close-picker"></div>
    <aside class="sheet${enterClass}${closeClass}">
      <header class="sheet-head">
        <div class="sheet-title"><span class="micro">Session settings</span><strong>Model &amp; thinking</strong></div>
        <button class="chip" data-action="close-picker">Done</button>
      </header>
      <div class="sheet-body">
        <section class="pick-current">
          <div class="micro">Current model</div>
          <div class="pick-model-name">${esc(current?.name ?? "Default model")}</div>
          <div class="pick-model-sub mono">${esc(current === null ? "" : `${current.provider} / ${current.id}${current.reasoning ? "" : " · no reasoning"}`)}${state.sessionCost > 0 ? ` · ${fmtCost(state.sessionCost)}` : ""}</div>
        </section>
        <section class="pick-thinking">
          <div class="pick-row"><span class="micro">Thinking level</span><span class="pick-level-value mono">${esc(activeLevel === "" ? "—" : activeLevel)}</span></div>
          <div class="levels">${bars}</div>
        </section>
        <section class="pick-models">
          <div class="pick-row"><span class="micro">Models</span><span class="micro">${models.length}</span></div>
          <div class="search-line"><input id="model-search" type="text" placeholder="Filter models" value="${esc(state.picker.search)}" autocomplete="off" /></div>
          ${errorLine}
          ${pinnedGroup}${groups || (pinnedGroup === "" ? `<p class="empty">No models match.</p>` : "")}
        </section>
      </div>
    </aside>`;
}
