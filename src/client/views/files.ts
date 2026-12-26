import { isSvgPath } from "../../svg.ts";
import { openSession, state } from "../state.ts";
import { esc, icon } from "../ui.ts";

let entering = false;
let closing = false;

export function markFilesOpened(): void {
  entering = true;
  closing = false;
}

export function markFilesClosing(): void {
  closing = true;
}

export function isFilesClosing(): boolean {
  return closing;
}

export function filesHtml(): string {
  if (state.files.open !== true) {
    entering = false;
    closing = false;
    return "";
  }
  const enterClass = entering ? " entering" : "";
  const closeClass = closing ? " closing" : "";
  entering = false;
  const session = openSession(state.openSessionId);
  const project = state.projects.find((item) => item.id === session?.projectId);
  const scopeName = session?.kind === "review" && session.review !== undefined ? `${session.review.repoDisplay}#${session.review.number}` : project?.name;
  const file = state.files.file;
  let body: string;
  if (state.files.error !== "") {
    body = `<div class="sheet-body"><p class="notice">${esc(state.files.error)}</p></div>`;
  } else if (file !== null) {
    const preview = !file.binary && isSvgPath(file.path)
      ? `<div class="svg-preview"><img src="data:image/svg+xml;charset=utf-8,${esc(encodeURIComponent(file.content))}" alt="${esc(file.path)}" /></div>`
      : "";
    body = file.binary
      ? `<div class="sheet-body"><p class="empty">Binary file — not shown.</p></div>`
      : file.truncated
        ? `${preview}<div class="sheet-body"><p class="notice">File is too large to edit — showing the first 512 KB.</p></div><textarea class="file-editor" spellcheck="false" readonly>${esc(file.content)}</textarea>
           <div class="sheet-foot">
             <button class="textbtn" data-action="close-file">${icon("chevronLeft", "xs")}Back</button>
           </div>`
        : `${preview}<textarea class="file-editor" id="file-editor" spellcheck="false">${esc(file.content)}</textarea>
           <div class="sheet-foot">
             <button class="textbtn" data-action="close-file">${icon("chevronLeft", "xs")}Back</button>
             <button class="btn" data-action="save-file">Save</button>
           </div>`;
  } else {
    const up = state.files.path === ""
      ? ""
      : `<button class="file-row" data-action="open-dir" data-path="${esc(state.files.path.split("/").slice(0, -1).join("/"))}"><span class="kind">${icon("arrowUp", "xs")}</span><span>..</span></button>`;
    const rows = state.files.entries
      .map(
        (entry) =>
          `<button class="file-row" data-action="${entry.type === "dir" ? "open-dir" : "open-file"}" data-path="${esc(entry.path)}">
            <span class="kind">${icon(entry.type === "dir" ? "folder" : "file", "xs")}</span><span>${esc(entry.name)}</span>
          </button>`,
      )
      .join("");
    body = `<div class="sheet-body">${up}${rows}${state.files.entries.length === 0 && up === "" ? `<p class="empty">Empty folder.</p>` : ""}</div>`;
  }
  const title = file?.truncated === true ? "File (truncated)" : file !== null ? file.path : state.files.path === "" ? (scopeName ?? "Files") : state.files.path;
  return `<div class="sheet-backdrop${enterClass}${closeClass}" data-action="close-files"></div>
    <aside class="sheet${enterClass}${closeClass}">
      <header class="sheet-head"><div class="sheet-title"><span class="micro">Files</span><strong>${esc(title)}</strong></div><button class="chip" data-action="close-files">Done</button></header>
      ${body}
    </aside>`;
}
