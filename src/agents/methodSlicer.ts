import * as fs from "fs";
import * as path from "path";
import { z } from "zod";
import { buildMethodSlicerPrompt } from "../prompts/promptBuilder";
import type { PromptProfile } from "../core/contracts";
import type { AskOptions } from "../llm";
import { JsonSanitizer } from "../utils/jsonSanitizer";

// ── Output schema ──────────────────────────────────────────────────────────────

export const methodSlicerOutputSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("READY"),
    codeSlice: z.array(z.string()),
  }),
  z.object({
    status: z.literal("ERROR"),
    message: z.string(),
  }),
]);

export type MethodSlicerOutput = z.infer<typeof methodSlicerOutputSchema>;

// ── Input ──────────────────────────────────────────────────────────────────────

export interface MethodSlicerInput {
  /** Perfil del ecosistema con el que se compone la plantilla (OP-08). */
  profile: PromptProfile;
  code: string;
  /** `null` para una función de módulo, que usa su propia plantilla. */
  className: string | null;
  methodName: string;
  workspaceRoot: string;
}

// ── Response reading ───────────────────────────────────────────────────────────

/**
 * The success status says nothing that `codeSlice` does not already say, and
 * models change it: a model may answer `"SUCCESS"` with a correct slice, and
 * the run would stop because of the label. The decision is made on the
 * content: if it brings the slice and does not declare an error, it is ready.
 * The slice is still validated in full.
 */
function withReadyStatus(json: unknown): unknown {
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return json;
  }
  const response = json as Record<string, unknown>;
  if (response.status !== "ERROR" && Array.isArray(response.codeSlice)) {
    return { ...response, status: "READY" };
  }
  return json;
}

// ── Main function ──────────────────────────────────────────────────────────────

/**
 * Agent 0 — Method Slicer
 *
 * Receives the full source file and extracts a minimal code slice
 * containing only the target method and its directly referenced members.
 *
 * Saves:
 *  - method-slicer-prompt.txt    → prompt sent to LLM
 *  - method-slicer-output.txt    → raw LLM response
 *  - method-slicer-output.json   → parsed/validated JSON
 */
export async function runMethodSlicer(
  input: MethodSlicerInput,
  llmHandler: (prompt: string, options?: AskOptions) => Promise<string>
): Promise<MethodSlicerOutput> {
  const prompt = buildMethodSlicerPrompt(
    input.profile,
    input.methodName,
    input.className,
    input.code
  );

  const dumpDir = path.join(input.workspaceRoot, "AgentOutputs", "method-slicer");
  fs.mkdirSync(dumpDir, { recursive: true });
  fs.writeFileSync(path.join(dumpDir, "method-slicer-prompt.txt"), prompt, "utf8");

  const raw = await llmHandler(prompt, { json: true });

  fs.writeFileSync(path.join(dumpDir, "method-slicer-output.txt"), raw, "utf8");

  const clean = raw.trim().replace(/^```[a-z]*\s*/i, "").replace(/```$/, "").trim();
  const jsonMatch = clean.match(/\{[\s\S]*\}/);

  let parsed: MethodSlicerOutput;
  try {
    if (!jsonMatch) {
      throw new Error("No JSON object found in LLM response");
    }
    const json = JSON.parse(JsonSanitizer.sanitize(jsonMatch[0]));
    parsed = methodSlicerOutputSchema.parse(withReadyStatus(json));
  } catch (err: any) {
    parsed = {
      status: "ERROR",
      message: `Failed to parse LLM response as valid JSON: ${err.message}`,
    };
  }

  fs.writeFileSync(
    path.join(dumpDir, "method-slicer-output.json"),
    JSON.stringify(parsed, null, 2),
    "utf8"
  );

  return parsed;
}
