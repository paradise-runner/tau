import { randomUUID } from "node:crypto";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export interface AskOption {
  value: string;
  label: string;
  detail?: string;
}

export interface AskQuestion {
  id: string;
  question: string;
  detail?: string;
  options: AskOption[];
  multiple: boolean;
}

export interface AskRequest {
  askId: string;
  questions: AskQuestion[];
}

const OptionParams = Type.Object({
  value: Type.String({ maxLength: 128, description: "Stable value reported back to you when the user picks this option." }),
  label: Type.String({ maxLength: 300, description: "Short label the user reads." }),
  detail: Type.Optional(Type.String({ maxLength: 500, description: "Optional supporting text shown under the label." })),
});

const QuestionParams = Type.Object({
  id: Type.String({ maxLength: 64, description: "Unique within this call; used as the answer key reported back to you." }),
  question: Type.String({ maxLength: 500, description: "The question itself, one plain-text line." }),
  detail: Type.Optional(Type.String({ maxLength: 500, description: "Optional supporting context under the question." })),
  options: Type.Array(OptionParams, { minItems: 2, maxItems: 12, description: "Options the user picks from." }),
  multiple: Type.Optional(Type.Boolean({ description: "Allow several picks at once (pick-many). Default: pick-one." })),
});

const AskParams = Type.Object({
  questions: Type.Array(QuestionParams, { minItems: 1, maxItems: 5, description: "Questions posted to the user together, in reading order." }),
});

export function createAskUserTool() {
  return defineTool<typeof AskParams, { ask: AskRequest }>({
    name: "ask_user",
    label: "Ask user",
    description:
      "Ask the user one or more questions with fixed options (pick-one or pick-many) as an interactive form in their browser, then end this run. The user may also write a custom answer instead of picking an option, or skip any question. Answers arrive later as a follow-up message.",
    promptSnippet: "ask_user: show the user a pick-one or pick-many question form; ends the run, answers return as a follow-up",
    promptGuidelines: [
      "When a decision or choice belongs to the user, call ask_user with clear options instead of asking in prose. Set multiple: true for pick-many questions. Call it alone and last; do not repost the same questions or poll for answers.",
    ],
    parameters: AskParams,
    execute(_toolCallId, params) {
      const questions: AskQuestion[] = params.questions.map((question) => ({
        id: question.id,
        question: question.question,
        ...(question.detail === undefined ? {} : { detail: question.detail }),
        options: question.options.map((option) => ({
          value: option.value,
          label: option.label,
          ...(option.detail === undefined ? {} : { detail: option.detail }),
        })),
        multiple: question.multiple === true,
      }));
      const ask: AskRequest = { askId: randomUUID().slice(0, 8), questions };
      return Promise.resolve({
        content: [
          {
            type: "text" as const,
            text: `Posted ${questions.length} question${questions.length === 1 ? "" : "s"} to the user. This run ends now; their answers arrive as a follow-up message.`,
          },
        ],
        details: { ask },
        terminate: true,
      });
    },
  });
}
