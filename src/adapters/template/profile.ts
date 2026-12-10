import type {
  PromptExtensionPoint,
  PromptProfile,
  PromptVocabulary,
} from "../../core/contracts";

/**
 * OP-08 — Prompt profile: what the agents need to know about the ecosystem.
 *
 * The templates in `prompts/` are neutral: where they would say “C#” or
 * “JUnit” they have a `{{name}}` marker, and this profile says what goes in
 * each one. It is written in English, like the templates.
 *
 * It has two parts:
 *
 *   · the vocabulary, required: eight words that go in the middle of a sentence;
 *   · the fragments, optional except nine that also go in the middle of a
 *     sentence. The others are whole blocks (rules, examples) and, if they are
 *     missing, the line disappears from the prompt: the template still works.
 *
 * This is enough for a minimal adapter. For better tests, add blocks: the full
 * list, with what each one asks for, is in `PromptExtensionPoint`
 * (src/core/contracts/generation.ts), and the Java (src/adapters/java/profile/)
 * and Python (src/adapters/python/profile/) profiles serve as examples, one
 * file per template.
 */

// TODO-6: the vocabulary and the nine required fragments, for your ecosystem.

const VOCABULARY: PromptVocabulary = {
  /** Name of the ecosystem. E.g. "Unity", "Java". */
  ecosystem: "Sample",
  /** Name of the language. E.g. "C#", "Java", "Python". */
  language: "Sample",
  /** Test framework with its variant. E.g. "JUnit 5", "pytest". */
  testFramework: "SampleTest",
  /** What imports are called, in plural. E.g. "import statements". */
  importStatements: "import statements",
  /** What counts as a type, inside a sentence. E.g. "class, interface, enum, or record". */
  typeKinds: "class",
  /** What an assertion line starts with. E.g. "assert", "Assert.". */
  assertionPrefix: "assert",
  /** Branching keywords, inside a sentence. E.g. "if/else, for, while, or try/catch". */
  controlFlowKeywords: "if/else or while",
  /** Keywords that start a loop. E.g. "for/while". */
  loopKeywords: "while",
};

/**
 * The nine points the templates use in the middle of a sentence. Each comment
 * copies the template line where it goes, with `{{…}}` in place of the text, so
 * you can see what shape it must have.
 */
const REQUIRED_FRAGMENTS: Partial<Record<PromptExtensionPoint, string>> = {
  /** Slicer, first rule: `1. {{sliceImportRule}}` */
  sliceImportRule: "`import` lines: only those naming a class used inside the target method",
  /** Resolver, sample answer: `"files": [{{sourcePathExample}}],` */
  sourcePathExample: `"src/.../file.smp"`,
  /** Fixer: `"summary": "… (e.g., '{{fixerSummaryExample}}')"` */
  fixerSummaryExample: "Added the missing import line for Logger",
  /** Analyzer, values of a field: `{ "name": "", "type": "{{analyzerDependencyKinds}}", … }` */
  analyzerDependencyKinds: "class | external",
  /** Analyzer: `{ "type": "{{analyzerLoopTypeValues}}", "condition": "" }` */
  analyzerLoopTypeValues: "while",
  /** Analyzer: `"kind": "{{analyzerMemberKinds}}",` */
  analyzerMemberKinds: "field | method",
  /** Analyzer: `"pattern": "{{analyzerInstantiationPatterns}}",`. E.g. "new | factory". */
  analyzerInstantiationPatterns: "new",
  /** Generator: `Generate the MINIMUM number of {{generatorTestFramework}} test methods …` */
  generatorTestFramework: "SampleTest",
  /** Generator: `3. For each {{generatorLoopKeywords}}: add THREE cases:` */
  generatorLoopKeywords: "`while`",
};

/**
 * Optional blocks. Start with these two, which help the generator the most:
 * what the test file must look like and what it starts with.
 */
const OPTIONAL_FRAGMENTS: Partial<Record<PromptExtensionPoint, string>> = {
  generatorTestClassRules: [
    "- Exactly ONE test `class` per file",
    "- First line: `import SampleTest`",
    "- Then one `import` line per project class the test uses",
  ].join("\n"),
  generatorOutputStructure: "- Exactly ONE test `class`, starting with `import SampleTest`",
};

export function templatePromptProfile(): PromptProfile {
  return {
    vocabulary: VOCABULARY,
    fragments: { ...REQUIRED_FRAGMENTS, ...OPTIONAL_FRAGMENTS },
  };
}
