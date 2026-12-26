import type { RunState } from "./runState.ts";

export type SessionStatus = Exclude<RunState, "preparing" | "running">;

/** Classify how an agent run ended; ask_user ends the run awaiting the user's answers. */
export function settleStatus(messages: readonly unknown[], aborted: boolean): SessionStatus {
  if (aborted) return "stopped";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as { role?: unknown; stopReason?: unknown; content?: unknown } | undefined;
    if (message?.role !== "assistant") continue;
    if (message.stopReason === "error") return "error";
    if (message.stopReason === "aborted") return "stopped";
    if (message.stopReason === "toolUse" && Array.isArray(message.content)) {
      const asked = message.content.some((raw) => {
        const block = raw as { type?: unknown; name?: unknown } | null | undefined;
        return block?.type === "toolCall" && block.name === "ask_user";
      });
      if (asked) return "waiting";
    }
    return "done";
  }
  return "done";
}
