/**
 * The models the panel offers.
 *
 * The cloud models are a fixed list: that way a comparison between models
 * always uses the same ones, and nobody picks an untested model by mistake.
 * Ollama's models are not here: Ollama is asked for them (`ollamaModels.ts`).
 *
 * No SDK dependencies, so that the tests can load it without them.
 */

export interface ModelChoice {
  /** Lo que se le pasa a la API. */
  readonly id: string;
  /** Lo que se muestra en el menú. */
  readonly label: string;
}

/**
 * The first one is used when no other is chosen. Each model's reasoning
 * settings are decided by `thinkingFor`, in `claude.ts`.
 */
export const CLAUDE_MODELS: readonly ModelChoice[] = [
  { id: "claude-haiku-4-5", label: "Claude Haiku 4.5" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
];

/** OpenAI's models, from the cheapest to the most capable. */
export const OPENAI_MODELS: readonly ModelChoice[] = [
  { id: "gpt-6-luna", label: "GPT-6 Luna" },
  { id: "gpt-6.1-terra", label: "GPT-6.1 Terra"},
  { id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
  { id: "gpt-6-astra", label: "GPT-6 Astra" },
];

/**
 * Cómo aparece cada proveedor en el nombre de la prueba. La clave es la que
 * mandan el panel y la configuración JSON, que no cambia.
 */
const PROVIDER_TAGS: Readonly<Record<string, string>> = {
  claude: "anthropic",
  chatgpt: "openai",
  llamaLocal: "ollama",
};

/**
 * The model as it goes into the test's name: provider and model, so that two
 * models of the same provider do not overwrite each other's tests.
 * `baseArtifactName` turns it into an identifier: `ollama/qwen2.5:14b` becomes
 * `ollama_qwen2_5_14b`.
 */
export function artifactModelId(provider: string, model: string): string {
  return `${PROVIDER_TAGS[provider] ?? provider}/${model}`;
}
