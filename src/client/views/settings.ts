import { state } from "../state.ts";
import {
  esc,
  effectiveDark,
  favKey,
  getDefaultModel,
  getDefaultThinking,
  getPathRoot,
  getSendKey,
  getTheme,
  getThemeColor,
  getThinkingPref,
  THEME_COLORS,
  type Theme,
} from "../ui.ts";

export function settingsHtml(): string {
  const theme = getTheme();
  const themeColor = getThemeColor();
  const dark = effectiveDark();
  const options: Theme[] = ["light", "dark", "system"];
  const sendKey = getSendKey();
  const thinkingPref = getThinkingPref();
  const defaultModel = getDefaultModel();
  const defaultThinking = getDefaultThinking();
  const thinkingLevels = ["", "off", "minimal", "low", "medium", "high", "xhigh", "max"];
  const modelOptions = state.picker.loaded
    ? state.picker.models.map((model) => {
        const value = favKey(model);
        return `<option value="${esc(value)}" ${defaultModel === value ? "selected" : ""}>${esc(model.name)}</option>`;
      }).join("")
    : `<option value="" disabled>Loading models…</option>`;
  return `<section class="chat settings">
    <header class="chat-head">
      <div class="chat-head-main"><div class="chat-title">Settings</div></div>
    </header>
    <div class="transcript">
      <div class="section-head"><span class="micro">Appearance</span></div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Theme</strong>
          <span>Light, dark, or match this device.</span>
        </div>
        <div class="seg-group">
          ${options.map((option) => `<button class="seg ${theme === option ? "active" : ""}" data-action="set-theme" data-theme-choice="${option}">${option[0]!.toUpperCase()}${option.slice(1)}</button>`).join("")}
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Theme color</strong>
          <span>Accent used across the interface.</span>
        </div>
        <div class="swatches">
          ${THEME_COLORS.map((color) => `<button class="swatch ${themeColor === color.id ? "active" : ""}" data-action="set-theme-color" data-value="${color.id}" style="--swatch:${dark ? color.dark : color.light}" aria-label="${color.name}" title="${color.name}"></button>`).join("")}
        </div>
      </div>
      <div class="section-head"><span class="micro">Chat</span></div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Send key</strong>
          <span>How Enter sends a message.</span>
        </div>
        <div class="seg-group">
          <button class="seg ${sendKey === "enter" ? "active" : ""}" data-action="set-send-key" data-value="enter">Enter</button>
          <button class="seg ${sendKey === "meta" ? "active" : ""}" data-action="set-send-key" data-value="meta">⌘ Enter</button>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Show thinking</strong>
          <span>Hide, collapse, or open reasoning by default.</span>
        </div>
        <div class="seg-group">
          <button class="seg ${thinkingPref === "hidden" ? "active" : ""}" data-action="set-thinking-pref" data-value="hidden">Hidden</button>
          <button class="seg ${thinkingPref === "collapsed" ? "active" : ""}" data-action="set-thinking-pref" data-value="collapsed">Collapsed</button>
          <button class="seg ${thinkingPref === "expanded" ? "active" : ""}" data-action="set-thinking-pref" data-value="expanded">Open</button>
        </div>
      </div>
      <div class="section-head"><span class="micro">Models</span></div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Default model</strong>
          <span>Used when a new chat starts.</span>
        </div>
        <select id="default-model-select" class="setting-select">
          <option value="" ${defaultModel === "" ? "selected" : ""}>Server default</option>
          ${modelOptions}
        </select>
      </div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Default thinking level</strong>
          <span>Used when a new chat starts.</span>
        </div>
        <select id="default-thinking-select" class="setting-select">
          ${thinkingLevels.map((level) => `<option value="${level}" ${defaultThinking === level ? "selected" : ""}>${level === "" ? "Model default" : level}</option>`).join("")}
        </select>
      </div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Favourite models</strong>
          <span>Star models in the model picker to keep them on top.</span>
        </div>
      </div>
      <div class="section-head"><span class="micro">Projects</span></div>
      <div class="setting-row">
        <div class="setting-text">
          <strong>Start paths at</strong>
          <span>Where project path suggestions begin.</span>
        </div>
        <input id="paths-root-input" class="setting-select" type="text" placeholder="~/git" value="${esc(getPathRoot())}" autocomplete="off" />
      </div>
    </div>
  </section>`;
}
