# UnityTestIA architecture

This document explains how the extension is built, so the design can be
understood without reading all the code. It is written for someone who did not
take part in the project: no knowledge of Unity, Java or Python is needed to
follow it.

Each section names the files that hold what it describes, so it can be checked
against the code.

**Contents**

1. [What the extension does](#1-what-the-extension-does)
2. [The layers](#2-the-layers)
3. [The adapter interface](#3-the-adapter-interface)
4. [The operations, one by one](#4-the-operations-one-by-one)
5. [The normalized models](#5-the-normalized-models)
6. [The generation pipeline](#6-the-generation-pipeline)
7. [Agents and templates](#7-agents-and-templates)
8. [The three adapters](#8-the-three-adapters)
9. [How the architecture is checked](#9-how-the-architecture-is-checked)

The panel's labels are in Spanish. This document quotes them as they appear,
with their meaning the first time.

---

## 1. What the extension does

UnityTestIA is a Visual Studio Code extension. The user opens a project, types
the name of a class and a method (or only a function, in Python), picks a
language model and presses «Generar» (generate). The extension:

1. recognizes what kind of project it is;
2. finds the method and gathers the code needed to understand it;
3. asks several **agents** (calls to the language model, each with one task) to
   analyze the code and write a unit test;
4. writes the test into the project's test folder;
5. compiles it (or checks that it can be imported) and, if it does not compile,
   hands the errors to a fixer agent, up to three times;
6. runs it and measures the method's coverage.

It works with three **ecosystems**: Unity with C#, Java, and Python.

### Vocabulary

| Term | What it means here |
| --- | --- |
| **Ecosystem** | A language together with its test framework, build tool and coverage tool. E.g. Java + JUnit 5 + Maven or Gradle + JaCoCo. |
| **Core** | Everything that does not depend on an ecosystem: the pipeline, the agents, the prompt templates, the verification stages. It does not know whether the project is Unity, Java or Python. See the note in section 2. |
| **Adapter** | The module that knows everything about one ecosystem. There is one per ecosystem. |
| **Adapter interface** | The contract between the core and the adapters: 18 operations, `OP-01` to `OP-18`. |
| **Unit under test** | The method (or function) the test is generated for. |
| **Artifact** | The test file the extension writes. |
| **Prompt profile** | The ecosystem's own text that is inserted into the prompt templates, which are neutral. |
| **Unit facts** | A block of text the adapter builds by reading the code (how the object is created, what to import, what the unit calls) and that is added to the agents' context. |
| **Run** | One complete generation, from «Generar» to coverage. |

---

## 2. The layers

```
┌────────────────────────────────────────────┐   ┌───────────────────────────┐
│ 1. PRESENTATION                            │──►│ 5. LANGUAGE MODELS        │
│ extension.ts · webview/ · ui/              │   │ llm/  Claude · OpenAI ·   │
│ collectInputs.ts                           │   │       Ollama (local)      │
│ Command, panel, menus, chat                │   └───────────────────────────┘
└─────────────────────┬──────────────────────┘
                      │ starts a run, passes `Ask`, listens to events
┌─────────────────────▼──────────────────────┐
│ 2. PIPELINE          pipeline/             │
│ generate · check · existing · unit ·       │
│ archive                                    │
└─────────┬─────────────────────────┬────────┘
          │                         │
┌─────────▼──────────────────┐  ┌───▼────────────────────────────────────────┐
│ 3. AGENTS AND PROMPTS      │  │ 4. CORE             src/core/              │
│ agents/ · utils/           │─►│ adapters/      registry, selection         │
│ prompts/promptBuilder.ts   │  │ project/       tree, writing, deps         │
│ prompts/*.txt              │  │ prompts/       template composition        │
└────────────────────────────┘  │ verification/  verify, repair,             │
                                │                run, measure                │
                                │ contracts/     THE INTERFACE               │
                                └─────────────────────▲──────────────────────┘
                                                      │ implement the interface
                                ┌─────────────────────┴──────────────────────┐
                                │ 6. ADAPTERS         src/adapters/          │
                                │ unity/ · java/ · python/ · shared/         │
                                │ template/ (scaffold, not registered)       │
                                └────────────────────────────────────────────┘
```

Arrows point from the layer that uses to the layer that is used. Three uses are
left out of the drawing so it stays readable: the presentation also uses the
agents and the core directly, and `src/extension.ts` imports the adapters to
register them (see the table).

| Layer | Folder | What it does | What it depends on |
| --- | --- | --- | --- |
| 1. Presentation | `src/extension.ts`, `src/webview/`, `ui/`, `src/collectInputs.ts` | Registers the command, composes the adapter registry, shows the panel, collects the class and the method, lets the user pick the model, builds the `Ask` function that calls it, shows every pipeline event and runs the free chat. | Pipeline; agents (the fixer, for the chat, and the output saver); core; language models. The adapters only from `src/extension.ts`, to register them. |
| 2. Pipeline | `src/pipeline/` | Chains the adapter's operations, the agents and the core stages in the right order. It does not know there is a panel: it emits events (`PipelineEvent`) and receives the model call as a function (`Ask`). | Agents, core. From `llm/`, only the `AskOptions` type. |
| 3. Agents and prompts | `src/agents/`, `src/utils/`, `src/prompts/promptBuilder.ts`, `prompts/*.txt` | Builds each agent's prompt, calls the model through the `Ask` function it receives and reads the answer. `utils/` cleans the JSON answers and reads the code they carry. | Core (`core/prompts`, contracts). From `llm/`, only the `AskOptions` type: the agents never call a provider themselves. |
| 4. Core | `src/core/` | The adapter interface and everything that is done the same way in every ecosystem: choosing the adapter, drawing the project tree, writing the artifact, resolving dependencies, composing templates, verifying and repairing, running, measuring and building the coverage report. | Nothing outside `core/`. |
| 5. Language models | `src/llm/` | Talks to Claude, OpenAI and Ollama, and counts tokens. Only the presentation layer calls it. | Nothing in the project. |
| 6. Adapters | `src/adapters/` | Everything that depends on the ecosystem. Each one implements the interface. | Only the core contracts, and `adapters/shared/`. |

**Two meanings of “core”.** Layer 4 is the folder `src/core/`: the interface and
the shared services. Everywhere else in this document, and in
[ADDING-AN-ECOSYSTEM.md](ADDING-AN-ECOSYSTEM.md), *the core* means the wider
sense of the vocabulary: everything that is not an adapter, that is, layers 1
to 5. The only exception is `src/extension.ts`, which is where adapters are
registered.

### The dependency rule

**The core never imports a concrete adapter.** The only file that names one is
`src/extension.ts`, which composes the registry:

```ts
registry.register(new UnityAdapter());
registry.register(new JavaAdapter());
registry.register(new PythonAdapter());
```

It can be checked with a search:

```powershell
git grep -l "adapters/unity\|adapters/java\|adapters/python" -- src ":!src/adapters" ":!src/test"
```

It must return a single file: `src/extension.ts`.

Nor does the core ask for the adapter's identifier (`descriptor.id`) to decide
what to do. When a stage exists in one ecosystem and not in another, the core
knows it from the **capability map** (section 3.2), not from the name.

---

## 3. The adapter interface

The interface is `EcosystemAdapter`, in
[`src/core/contracts/ecosystemAdapter.ts`](src/core/contracts/ecosystemAdapter.ts).
The types it uses are in the same folder, one file per block, and all of them
are imported from [`src/core/contracts/index.ts`](src/core/contracts/index.ts).

### 3.1 The blocks

| Block | Operations | Types file | What for |
| --- | --- | --- | --- |
| Identity | OP-01, OP-02, OP-03 | `identity.ts` | Who the adapter is, whether it recognizes the project and what it can do. |
| Discovery | OP-04 | `discovery.ts` | Which files the project has. |
| Analysis | OP-05, OP-06, OP-07, OP-17, OP-18 | `analysis.ts`, `target.ts` | Where the unit is, what its code says and what it depends on. |
| Generation | OP-08, OP-09 | `generation.ts` | What the agents need to know about this ecosystem. |
| Materialization | OP-10, OP-11, OP-12 | `materialization.ts` | Where and under which name the test is written, and what is needed first. |
| Verification | OP-13, OP-14, OP-15 | `verification.ts` | Compile, run and measure. |
| Lifecycle | OP-16 | `ecosystemAdapter.ts` | Prepare and clean up temporary files. |

### 3.2 Required and optional

There are **11 required operations** and **7 optional ones**.

- The required ones are the minimum to generate a test: OP-01 to OP-08 and OP-10
  to OP-12.
- The optional ones are OP-09, OP-13, OP-14, OP-15, OP-16, OP-17 and OP-18. An
  adapter without them still works: the stage is reported as “not applicable”
  and the run goes on.

Each optional operation is **declared twice**:

1. as an optional member of the object (`verifyArtifact?(...)`), so that an
   adapter without it compiles;
2. as a key of the **capability map** (OP-03), so that the core knows whether it
   can call it without inspecting the object.

Both must agree. TypeScript cannot check that, so the registry checks it when
the adapter is registered
([`src/core/adapters/capabilityConsistency.ts`](src/core/adapters/capabilityConsistency.ts)):
if an adapter declares a capability without the operation, or the other way
round, the extension does not start with it.

To call an optional operation, the core uses a **guard**
(`supportsVerification`, `supportsTestRun`, `supportsCoverage`,
`supportsSchemaExtension`, `supportsDependencyDetection`, `supportsUnitFacts`)
that checks both things at once.

### 3.3 How the adapter is chosen

- The **registry** ([`src/core/adapters/registry.ts`](src/core/adapters/registry.ts))
  is the only list of adapters. It rejects a repeated identifier and an
  inconsistent adapter. Registration order breaks ties.
- **Selection** ([`src/core/adapters/selection.ts`](src/core/adapters/selection.ts))
  asks every adapter whether it recognizes the project (OP-02), discards any
  that throws, sorts the rest by confidence and warns about ties.
- If no adapter recognizes the project, the panel **does not open**: it is
  better to fail before the first call to the model.
- In the panel, a menu lets the user switch ecosystem. The choice is remembered
  per project.

### 3.4 What the adapter remembers between operations

The project model (OP-04) has an `adapterData` field. That is where the adapter
keeps what it found while walking the project and needs later: whether the
project uses Maven or Gradle, where Unity's test assembly file is, which folder
Python modules are imported from. **The core carries it without reading it.**
It is the only place in the model where ecosystem concepts fit.

---

## 4. The operations, one by one

For each operation: its **purpose**, its **input** and its **output**. The input
and output types are described in section 5. “Used by” says which part of the
core calls it.

### Identity

#### OP-01 · `descriptor` — required

- **Purpose:** identify the adapter in order to register it, show it and record
  it in the traces.
- **Input:** none; it is a property.
- **Output:** `AdapterDescriptor`: `id` (e.g. `"java"`), `displayName`
  (e.g. `"Java"`), `version` and `languageIds` (VS Code language identifiers,
  e.g. `["java"]`).
- **Used by:** the registry and the panel (menu and language label).
- **Note:** the core decides nothing based on `id`.

#### OP-02 · `detectApplicability` — required

- **Purpose:** say whether the adapter recognizes the project, by looking at its
  root markers (e.g. `ProjectSettings/ProjectVersion.txt` in Unity, `pom.xml`
  in Java).
- **Input:** `DetectionContext`: the project root and, as a secondary hint, the
  file open in the editor.
- **Output:** `ApplicabilityResult`: `applicable`, `confidence` (0 to 1) and
  `evidence` (the markers found).
- **Used by:** `selectEcosystem`, when the command runs.
- **Note:** it must not throw. A foreign project is answered with
  `applicable: false`.

#### OP-03 · `capabilities` — required

- **Purpose:** declare which optional operations the adapter has.
- **Input:** none; it is a property.
- **Output:** `CapabilityMap`, with one key per optional operation:
  `verification` (`"compile"`, `"importCheck"` or `"none"`), `runTests`,
  `coverage`, `analysisSchemaExtension`, `lifecycle`, `dependencyDetection`,
  `unitFacts`; plus `moduleLevelUnits`, which is not an operation but a fact:
  whether the ecosystem has functions outside a class.
- **Used by:** the capability guards, the registry and the panel (which lets the
  class be empty only if `moduleLevelUnits` is true).
- **Note:** the map is total: absence is declared with `false` or `"none"`, not
  by leaving the key out.

### Discovery

#### OP-04 · `buildProjectModel` — required

- **Purpose:** walk the project and return its source files, already filtered
  (no virtual environments, build folders, caches, etc.).
- **Input:** `rootPath`, the absolute project root.
- **Output:** `ProjectModel`: root, ecosystem, source roots (`main` or `test`),
  file list and `adapterData`.
- **Used by:** generation (on every run, to see new files), «Ejecutar y medir»
  (run and measure) and the panel when it validates the names.
- **Note:** the core turns the model into the text tree the agents see
  (`renderProjectTree`, in `core/project/projectTree.ts`); the tree's format is
  the same in all three ecosystems.

### Analysis

#### OP-05 · `locateSymbol` — required

- **Purpose:** find where the unit under test is **declared**, without
  confusing it with a place where it is only called.
- **Input:** `ProjectModel` and `UnitTarget` (class and method; the class is
  `null` for a module function).
- **Output:** `SymbolLocation`: if found, one or more `SymbolCandidate` (file,
  line, column and signature; more than one with overloads); if not, the
  reason, to show it.
- **Used by:** `locateUnit` (`pipeline/unit.ts`), shared by generation, «Ejecutar
  y medir» and the panel, so that all three pick the same declaration.
- **Note:** with overloads, the first candidate is taken. Without a class, the
  open file breaks ties between functions with the same name.

#### OP-06 · `readSource` — required

- **Purpose:** read the code of the file that holds the unit.
- **Input:** `ProjectModel` and the chosen `SymbolCandidate`.
- **Output:** `SourceText`: relative path and content.
- **Used by:** generation and «Ejecutar y medir». If the declaration is in the
  open file, the editor's text is used, including unsaved changes.

#### OP-07 · `resolveDependency` — required

- **Purpose:** translate a logical reference (a type name, a module name or a
  path that the dependency resolver agent asked for) into the project file that
  declares it.
- **Input:** `ProjectModel` and the reference, as text.
- **Output:** `DependencyResolution`: the path and content if found; if not, the
  reference and the paths it tried.
- **Used by:** `resolveDependencies` (`core/project/dependencies.ts`), which
  merges what the agent asked for with what OP-17 detected, without repeating
  files.

#### OP-17 · `detectDependencies` — optional (`dependencyDetection`)

- **Purpose:** find in the code the project types the unit uses, without
  relying on the model. It complements the dependency resolver agent, which
  sometimes misses one.
- **Input:** `ProjectModel`, the code (a slice or the whole file) and, when it is
  the whole file, the unit (`focus`) to limit the search to what it uses.
- **Output:** a list of references that OP-07 can resolve.
- **Used by:** generation, after the dependency resolver. If it fails, the run
  goes on with what the agent asked for.
- **Note:** only Unity has it today.

#### OP-18 · `describeUnit` — optional (`unitFacts`)

- **Purpose:** build the **unit facts**: what the agents should not have to
  guess, read straight from the code. For example, the exact line to import the
  class, whether the class is static or abstract, how to create an instance,
  which constructors exist and which methods the unit calls.
- **Input:** the whole file, not sliced; the `UnitTarget`; the chosen
  `SymbolCandidate`; and the `ProjectModel`.
- **Output:** a text. The empty string means “nothing to say”.
- **Used by:** generation adds it to the context **after** the context validator,
  so that no model slices or rewrites it. From there it reaches the analyzer,
  the generator, the test validator and the fixer.
- **Note:** it exists because the context may arrive sliced or badly summarized
  by a model, and the error is inherited from agent to agent. It is
  synchronous: everything comes from the text.

### Generation

#### OP-08 · `getPromptProfile` — required

- **Purpose:** provide the ecosystem's own text that is inserted into the
  agents' neutral templates.
- **Input:** `ProjectModel` and, optionally, the `UnitTarget` (a module function
  changes the instructions that only apply to a class).
- **Output:** `PromptProfile`: a required **vocabulary** (language name, test
  framework name, how an assertion starts…) and optional **fragments**, one per
  template extension point.
- **Used by:** generation asks for it once per run; the fixer uses the same
  profile.
- **Note:** it is an operation and not a fixed value because it depends on the
  project (for example, the test framework variant).

#### OP-09 · `extendAnalysisSchema` — optional (`analysisSchemaExtension`)

- **Purpose:** add to the analyzer agent's schema the fields that only exist in
  this ecosystem, and present that part of the analysis to the generator.
- **Input:** optionally, the `UnitTarget`.
- **Output:** `AnalysisSchemaExtension`: `fields` (Zod fields merged into the
  common schema) and `format(analysis)` (text appended to the presentation of
  the analysis).
- **Used by:** the analyzer agent (`agents/codeAnalyzer.ts`) and the
  presentation of the analysis (`agents/analysisText.ts`).

### Materialization

#### OP-10 · `specifyArtifact` — required

- **Purpose:** decide where and under which name the test is written.
- **Input:** `ArtifactRequest`: the project, the unit, the chosen declaration
  (the folder may depend on it, like the package in Java) and the model
  identifier (which is part of the name).
- **Output:** `ArtifactSpec`: folder, file name, extension and the name of the
  test unit inside the file.
- **Used by:** generation, **before** the first call to the model; and «Ejecutar
  y medir», to find the test already written.
- **Note:** the three adapters use the same base name,
  `UTIA_<model>_<class>_<method>` (`adapters/shared/artifactName.ts`).

#### OP-11 · `normalizeGeneratedCode` — required

- **Purpose:** adjust the code the model wrote to the specification, for
  example renaming the test class to match the file.
- **Input:** the generated code and the `ArtifactSpec`.
- **Output:** the normalized code.
- **Used by:** generation, after the generator and the test validator; and
  automatic repair, after each fix.
- **Note:** applying it twice gives the same result as applying it once.

#### OP-12 · `checkPreconditions` — required

- **Purpose:** check, before spending tokens, that the project is ready to
  receive the test (for example, that the `Tests.asmdef` file exists in Unity).
- **Input:** `ProjectModel`, `ArtifactSpec` and the unit's declaration.
- **Output:** a list of `PreconditionViolation`. Empty if all is well. Each
  violation carries a message, an instruction to resolve it and, sometimes, a
  file the tool can create (`fix`).
- **Used by:** generation. If there are violations, the panel shows them and
  offers to create the file or «Generar igual» (generate anyway). With «Generar
  igual», the test is not repaired while the violations remain.
- **Note:** it writes nothing. The core writes the `fix` file
  (`applyPreconditionFix`) only if the user asks for it.

### Verification

#### OP-13 · `verifyArtifact` — optional (`verification`)

- **Purpose:** check the written test before running it: compile it (Unity,
  Java) or check that it can be imported (Python).
- **Input:** `ProjectModel` and `ArtifactSpec`.
- **Output:** `VerificationResult`: `passed`, `failed` (with error diagnostics)
  or `notRun` (the tool could not run, with the reason and how to fix it).
- **Used by:** automatic repair (`core/verification/repair.ts`).
- **Note:** `notRun` exists because “could not compile” is not the same as “does
  not compile”: with the Unity editor open, the tool ends without diagnostics,
  and there is nothing to repair.

#### OP-14 · `runTests` — optional (`runTests`)

- **Purpose:** run only the artifact's tests and, if asked, leave the coverage
  data of that same run.
- **Input:** `ProjectModel`, `ArtifactSpec` and, optionally, the
  `CoverageTarget` (file and unit to measure).
- **Output:** `TestExecutionResult`: `passed`, `failed` or `notRun`. In the first
  two, the counters, each case with its result, the raw report and the raw
  coverage data.
- **Used by:** `runTestStage` (`core/verification/execution.ts`), only if
  verification passed or does not apply.

#### OP-15 · `collectCoverage` — optional (`coverage`)

- **Purpose:** turn the run's coverage data into a common report.
- **Input:** `ProjectModel`, the completed run (`CompletedTestRun`) and the
  `CoverageTarget`.
- **Output:** `CoverageResult`: `measured` (lines and, if the tool provides
  them, decisions and instructions; per file, per method and for the unit under
  test) or `notRun`.
- **Used by:** `runCoverageStage` (`core/verification/coverage.ts`), only if the
  tests ran (whether they passed or not). With the result, the core builds the
  HTML report (`coverageDocument.ts`).
- **Note:** a missing metric means “not available”, never zero.

### Lifecycle

#### OP-16 · `prepare` and `cleanup` — optional (`lifecycle`)

- **Purpose:** prepare the ecosystem's temporary files before a run and clean
  them up afterwards, even if a stage failed.
- **Input:** `ProjectModel`.
- **Output:** nothing (`Promise<void>`).
- **Status:** **it is defined in the interface, but no adapter declares it and
  the pipeline does not call it yet.** No ecosystem has needed it: each adapter
  cleans up its own files inside OP-13 to OP-15. If a new ecosystem needs it,
  the call has to be added in `pipeline/generate.ts` and `pipeline/check.ts`.

### Summary

| OP | Operation | Required | Input | Output |
| --- | --- | --- | --- | --- |
| 01 | `descriptor` | Yes | — | `AdapterDescriptor` |
| 02 | `detectApplicability` | Yes | `DetectionContext` | `ApplicabilityResult` |
| 03 | `capabilities` | Yes | — | `CapabilityMap` |
| 04 | `buildProjectModel` | Yes | root path | `ProjectModel` |
| 05 | `locateSymbol` | Yes | `ProjectModel`, `UnitTarget` | `SymbolLocation` |
| 06 | `readSource` | Yes | `ProjectModel`, `SymbolCandidate` | `SourceText` |
| 07 | `resolveDependency` | Yes | `ProjectModel`, reference | `DependencyResolution` |
| 08 | `getPromptProfile` | Yes | `ProjectModel`, `UnitTarget?` | `PromptProfile` |
| 09 | `extendAnalysisSchema` | No | `UnitTarget?` | `AnalysisSchemaExtension` |
| 10 | `specifyArtifact` | Yes | `ArtifactRequest` | `ArtifactSpec` |
| 11 | `normalizeGeneratedCode` | Yes | code, `ArtifactSpec` | code |
| 12 | `checkPreconditions` | Yes | `ProjectModel`, `ArtifactSpec`, `SymbolCandidate?` | `PreconditionViolation[]` |
| 13 | `verifyArtifact` | No | `ProjectModel`, `ArtifactSpec` | `VerificationResult` |
| 14 | `runTests` | No | `ProjectModel`, `ArtifactSpec`, `CoverageTarget?` | `TestExecutionResult` |
| 15 | `collectCoverage` | No | `ProjectModel`, `CompletedTestRun`, `CoverageTarget` | `CoverageResult` |
| 16 | `prepare` / `cleanup` | No | `ProjectModel` | — |
| 17 | `detectDependencies` | No | `ProjectModel`, code, `UnitTarget?` | references |
| 18 | `describeUnit` | No | code, `UnitTarget`, `SymbolCandidate`, `ProjectModel` | text |

---

## 5. The normalized models

These are the types that travel between the core and the adapters. They have
**the same shape in all three ecosystems**: that way the core can show them,
store them and pass them to an agent without knowing which tool produced them.

Two conventions apply to all of them:

- **Paths are relative** to `ProjectModel.rootPath`, with `/` as the separator,
  also on Windows.
- **States instead of booleans.** When a tool may fail to run, the result has a
  `notRun` state with the reason, distinct from failure. The core adds a state
  of its own, `notApplicable`, when the adapter does not have the operation.

### 5.1 Project and unit

**`ProjectModel`** (`discovery.ts`) — output of OP-04.

| Field | What it is |
| --- | --- |
| `rootPath` | Absolute project root. |
| `ecosystemId` | `id` of the adapter that built it. |
| `sourceRoots` | Source roots (`SourceRoot`: path and kind, `main` or `test`). |
| `sources` | Relevant source files (`SourceFile`: path, name and the root they belong to). |
| `adapterData` | The adapter's data. The core does not read it. |

**`UnitTarget`** (`target.ts`) — what is to be tested.

| Field | What it is |
| --- | --- |
| `className` | The class that holds the unit, or `null` for a module function. |
| `methodName` | Method or function. |

### 5.2 Analysis

| Type | Fields | Produced by |
| --- | --- | --- |
| `SymbolCandidate` | `filePath`, `line`, `column` (1-based), `signature` | OP-05 |
| `SymbolLocation` | `found: true` + `candidates` (at least one), or `found: false` + `reason` | OP-05 |
| `SourceText` | `filePath`, `content` | OP-06 |
| `DependencyResolution` | `resolved: true` + `relativePath` + `content`, or `resolved: false` + `reference` + `triedPaths` | OP-07 |

### 5.3 Generation

**`PromptProfile`** (`generation.ts`) — output of OP-08.

| Part | What it is | Rule |
| --- | --- | --- |
| `vocabulary` (`PromptVocabulary`) | Eight words the templates insert in the middle of a sentence: `ecosystem`, `language`, `testFramework`, `importStatements`, `typeKinds`, `assertionPrefix`, `controlFlowKeywords`, `loopKeywords`. | Required and complete: without one, the sentence has a gap. |
| `fragments` | Blocks of text, one per **extension point** (`PromptExtensionPoint`): whole rules, sections or examples. E.g. `generatorReflection`, `validatorImports`. | Partial: if a point is missing, the template line disappears. Nine points sit in the middle of a sentence and must be present (see `src/adapters/template/profile.ts`). |

**`AnalysisSchemaExtension`** — output of OP-09: `fields` (Zod fields) and
`format(analysis)` (text).

### 5.4 Materialization

| Type | Fields | Produced by |
| --- | --- | --- |
| `ArtifactRequest` | `project`, `target`, `targetLocation`, `modelId` | The core, as input to OP-10 |
| `ArtifactSpec` | `directory`, `fileName`, `extension`, `unitName` | OP-10 |
| `PreconditionViolation` | `code` (stable), `message`, `remediation` (required), `fix?` | OP-12, and also as the reason for a `notRun` |
| `PreconditionFix` | `label` (button text), `relativePath`, `content` | OP-12 |

### 5.5 Verification, execution and coverage

**`Diagnostic`** — an error or warning from verification: `filePath`, `line`,
`column?`, `severity` (`error` or `warning`), `code?` (e.g. `CS0311`) and
`message`. Since it has the same shape in all three ecosystems, the fixer gets
the errors through the same code.

**`VerificationResult`** — output of OP-13.

| State | What it carries |
| --- | --- |
| `passed` | `diagnostics` (warnings only), `exitCode`, `rawOutput` |
| `failed` | `diagnostics` (at least one error), `exitCode`, `rawOutput` |
| `notRun` | `blocker` (a `PreconditionViolation`) and `rawOutput?` |

**`TestExecutionResult`** — output of OP-14.

| State | What it carries |
| --- | --- |
| `passed` / `failed` | `total`, `passed`, `failed`, `skipped`; `cases` (each a `TestCaseResult`: name, outcome, duration, message, stack trace); `exitCode`; `rawReport`; `rawCoverage?` |
| `notRun` | `blocker` and `rawOutput?`. A report with zero tests lands here, not in `passed`. |

**`CoverageTarget`** — what to measure: `filePath` (the unit's file) and `unit`.

**`CoverageResult`** — output of OP-15.

| State | What it carries |
| --- | --- |
| `measured` | `line`, `decision?`, `instruction?` (each a `CoverageMetric`: `covered`, `total`, `percentage`); `byFile` (`FileCoverage`, with each method in `units` and each line in `lines`); `target?` (`UnitCoverage` of the unit under test); `notes?` (what that tool counts as a “line”) |
| `notRun` | `blocker` and `rawOutput?` |

There is no `failed` state: a measurement does not pass or fail anything.

---

## 6. The generation pipeline

The pipeline lives in [`src/pipeline/`](src/pipeline/) and does not depend on
VS Code: the panel passes it the function that calls the model and listens to
its events. That is why the automated tests can run it end to end with a fake
model.

### 6.1 Before the panel opens

`src/extension.ts`, when the command *UnityTestIA: Generar Pruebas Unitarias*
runs:

1. Builds the registry with the three adapters (OP-01 and OP-03 are checked
   here).
2. Asks every adapter whether it recognizes the project (**OP-02**).
3. If none does, it shows an error and **does not open the panel**.
4. If one does, it opens the panel with the most likely one, or with the one the
   user chose before in that project.

### 6.2 Up to the written test

`generateTest`, in [`src/pipeline/generate.ts`](src/pipeline/generate.ts):

```
 OP-04  project model ──► text tree
 OP-05  locate the unit
 OP-10  where the test will be written     ┐ before the first
 OP-12  preconditions                      ┘ call to the model
 OP-06  read the unit's code
 OP-18  unit facts (from the whole file)
 OP-08  prompt profile       OP-09  schema extension
   │
   ├─ [with reduced context] Slicer ──────── keeps the method and what it uses
   ├─ Dependency resolver ────────────────── which project files are needed
   │    OP-17 detect dependencies  +  OP-07 resolve them to files
   ├─ [with reduced context] Context builder ── slices each dependency
   ├─ Context validator ──────────────────── reviews and fixes the context
   │    + unit facts (OP-18) at the end of the context
   ├─ Code analyzer ──────────────────────── decision table, how to instantiate…
   ├─ Test generator ─────────────────────── writes the test
   │    OP-11 normalize  ──► the file is written
   └─ Test validator ─────────────────────── reviews; if it fixes: OP-11 and rewrite
```

“Reduced context” is the panel toggle «Contexto reducido»; the other position is
«Contexto completo» (full context).

| # | Step | Operation or agent | If it fails |
| --- | --- | --- | --- |
| 1 | The project model is built, on every run (to see new files) | OP-04 | Stops |
| 2 | The unit is located | OP-05 | Stops, with the reason |
| 3 | The test's destination is decided | OP-10 | — |
| 4 | Preconditions are checked | OP-12 | Stops, and the panel offers to fix it or «Generar igual» |
| 5 | The code is read; if it is in the open file, from the editor | OP-06 | Stops |
| 6 | The unit facts are built | OP-18 | Goes on without them |
| 7 | The profile and the schema extension are requested | OP-08, OP-09 | — |
| 8 | Slicer (reduced context only) | Agent | Goes on with the whole file |
| 9 | Dependency resolver | Agent | Stops |
| 10 | Dependencies are detected and resolved to files, without repeats | OP-17, OP-07 | If OP-17 fails, goes on with what the agent asked for |
| 11 | Context builder (reduced context only); without slicing, the core joins the file and the whole dependencies | Agent | Stops |
| 12 | Context validator; then the unit facts are added | Agent | Error: stops. Unfixed problems: warns and goes on |
| 13 | Code analyzer | Agent | Goes on without analysis |
| 14 | Test generator | Agent | Stops |
| 15 | The test is normalized and written | OP-11 | — |
| 16 | Test validator; if it fixes, normalize and rewrite | Agent, OP-11 | Warns and keeps the generator's test |

**Hard and soft failures.** A step the following ones depend on stops the run
(the resolver, the context builder, the generator). A step that only improves
the result warns and lets the run go on (the slicer, the analyzer, the
validators when they cannot fix, OP-17, OP-18): stopping would throw away calls
already paid for.

The time and tokens the panel shows are measured up to here.

### 6.3 After the test is shown

`checkGeneratedTest` and `runAndMeasure`, in
[`src/pipeline/check.ts`](src/pipeline/check.ts), with the stages in
[`src/core/verification/`](src/core/verification/):

```
 OP-13 verify ──► errors inside the test?
     │                    │ yes
     │                    ▼
     │           Fixer (agent) ──► OP-11 ──► rewrite ──► OP-13 again
     │                    (up to 3 cycles)
     ▼ passed or not applicable
 OP-14 run (+ coverage data)
     ▼ the tests ran (passed or not)
 OP-15 measure ──► HTML coverage report
```

1. **Verify and repair** (`verifyAndRepair`, `repair.ts`). If verification fails
   with errors **inside the test file**, they are passed to the fixer (up to 40
   errors), its answer is normalized (OP-11), written and verified again. Up to
   `MAX_REPAIR_CYCLES = 3` cycles. It stops earlier if the errors are outside
   the test, if the fixer returns the same code, if the errors do not change or
   if the tool could not run.
2. **Run** (OP-14), only if verification passed or the adapter does not verify.
   The same run leaves the coverage data, so the tests are not run twice.
3. **Measure** (OP-15), only if the tests ran. A failing test also exercises
   code. The core writes the HTML report (`coverageDocument.ts`) and the panel
   opens it in a tab.

If the adapter lacks one of these operations, the stage is shown as “not
applicable” and the next stage that makes sense follows.

### 6.4 What is left on disk

At the project root, folder `AgentOutputs/`:

| Where | What |
| --- | --- |
| One folder per agent | The prompt sent, the raw answer and the parsed answer. Overwritten on every run. |
| `unit-facts/`, `dependencies/` | The unit facts and the dependencies requested, detected and resolved. |
| `verification/`, `repair/` | The last verification and each repair cycle. |
| `test-run/`, `coverage/` | The run and the measurement, with their duration, and the HTML report. |
| `corridas/<date>_<model>_<class>_<method>/` | **A copy of every run**, never overwritten, with the test and a summary (`run-summary.json` and `.txt`: times, tokens, repairs, whether it compiles, tests and coverage). Written by `pipeline/archive.ts`. |

### 6.5 Other paths

- **Run and measure an existing test** (`pipeline/existing.ts`): locates the
  unit, computes the `ArtifactSpec` with OP-10, reads the test already written
  and does step 6.3 **without repairing**. It does not call the model.
- **Retries from the panel**: the verification retry repeats 6.3 with repair;
  the run retry repeats the run and the measurement, without verifying again.
- **Repair from the chat**: the user writes in the panel's chat, the fixer
  answers with the same profile and the same context, and 6.3 is repeated.

---

## 7. Agents and templates

### 7.1 Each agent makes a single call

Each agent builds its prompt, makes **one** call to the model and reads the
answer. The call goes through the `Ask` function the panel provides (`askOnce`,
in `webview/webviewManager.ts`). Agents share no history: whatever an agent
needs to know goes inside its prompt. The only place with history is the
panel's free chat.

Seven of the eight agents ask for the answer in JSON (with Ollama, JSON mode is
forced); the generator answers directly with the test code.

### 7.2 The agents

| Agent | File | Template | Receives | Returns |
| --- | --- | --- | --- | --- |
| Slicer | `agents/methodSlicer.ts` | `methodSlicerPrompt.txt` (method) or `functionSlicerPrompt.txt` (module function) | The unit's file | The slice: the method and what it uses |
| Dependency resolver | `agents/dependencyResolver.ts` | `dependencyResolverPrompt.txt` | The code and the project tree | `READY`, or `MISSING_DEPENDENCIES` with the missing files |
| Context builder | `agents/contextBuilder.ts` | `contextBuilderPrompt.txt` | The slice and the dependencies' code | The assembled context, with each dependency sliced |
| Context validator | `agents/validator.ts` | `contextValidatorPrompt.txt` | The assembled context | `VALID`, `FIXED` (with the fixed context) or `UNFIXED` (with the problems) |
| Code analyzer | `agents/codeAnalyzer.ts` | `codeAnalyzerPrompt.txt` | The context with the unit facts | Analysis following the common schema + OP-09: decisions, loops, how to instantiate, dependencies… |
| Test generator | `agents/testGenerator.ts` | `testGeneratorPrompt.txt` | The context with the unit facts and the analysis | The test code |
| Test validator | `agents/validator.ts` | `testValidatorPrompt.txt` | The test and the context | `VALID`, `FIXED` or `UNFIXED` |
| Fixer | `agents/chatFixer.ts` | `chatFixerPrompt.txt` | The test, the context and the errors (or the chat message) | `FIXED` with the fixed test, or `INFO` with an answer |

### 7.3 How a template is composed

The nine templates in `prompts/` are **neutral**: they name no language.
Instead, they have `{{name}}` markers that the adapter's profile fills in
(OP-08). Composition is in
[`src/core/prompts/composeTemplate.ts`](src/core/prompts/composeTemplate.ts):

- **Marker alone on its line** → it is a block. It is replaced by the fragment,
  with the same indentation. If the profile does not provide it, the line
  disappears.
- **Marker inside a line** → it is a word. It is replaced in place.

Then `src/prompts/promptBuilder.ts` replaces the run's data (the class, the
method, the code, the tree).

So, to make the agents work with another language, the templates are not
touched: a profile is written.

### 7.4 The language models

`src/llm/` has one module per provider: `claude.ts` (Anthropic), `chatgpt.ts`
(OpenAI) and `llamaLocal.ts` (Ollama, on the same machine). All of them return
the text and the input and output tokens. The cloud models are listed in
`models.ts`; Ollama's are read from the local installation (`ollamaModels.ts`).
The keys go in a `.env` file at the extension's root (`ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`).

---

## 8. The three adapters

Each adapter lives in its own folder, with a main file that implements the
interface and delegates to subfolders. Java and Python use the same layout:

| Subfolder | What it holds | Operations |
| --- | --- | --- |
| `identity/` | Project detection | OP-02 |
| `discovery/` | Project model and folder structure | OP-04 |
| `source/` | The language's own reader (declarations, comments and strings) | Basis for OP-05, OP-06, OP-18 |
| `analysis/` | Location, reading, dependencies and unit facts | OP-05, OP-06, OP-07, OP-18 |
| `profile/` | One file per template with its fragments, the vocabulary and the schema extension | OP-08, OP-09 |
| `artifact/` | Destination, normalization and preconditions | OP-10, OP-11, OP-12 |
| `build/` | The ecosystem's tools: commands, reading their reports | OP-13, OP-14, OP-15 |

The Unity adapter (`adapters/unity/`) predates that layout and has one file per
topic in a single folder. `adapters/shared/` holds what they share (the
artifact's `UTIA_…` name).

`adapters/template/` is not an ecosystem: it is the **scaffold** for adding a
new one. It implements the eleven required operations for a sample language,
passes the contract suite and is not registered. The step-by-step procedure is
in [ADDING-AN-ECOSYSTEM.md](ADDING-AN-ECOSYSTEM.md).

| | Unity / C# | Java | Python |
| --- | --- | --- | --- |
| Main file | `unity/unityAdapter.ts` | `java/javaAdapter.ts` | `python/pythonAdapter.ts` |
| Test framework | NUnit (Unity Test Framework, PlayMode) | JUnit 5 | pytest |
| Verification (OP-13) | `compile`: Unity editor in batch mode | `compile`: Maven or Gradle | `importCheck`: import review and `pytest --collect-only` |
| Execution (OP-14) | The editor's Test Runner in batch mode | Maven or Gradle | pytest |
| Coverage (OP-15) | Code Coverage package: lines only | JaCoCo: lines, decisions and instructions | coverage.py: lines and decisions |
| Dependency detection (OP-17) | Yes | No | No |
| Unit facts (OP-18) | Yes | Yes | Yes |
| Module functions | No | No | Yes |
| Lifecycle (OP-16) | No | No | No |
| Where the test goes | Test folder with `Tests.asmdef` (default `Assets/Tests`) | `src/test/java/<package>` | `tests/` or `test/` |
| Preconditions (OP-12) | A test folder with a valid `Tests.asmdef` that reaches the assembly of the code under test | The package folder inside the test folder | The test folder |

---

## 9. How the architecture is checked

- **Contract suite** ([`src/test/contract/`](src/test/contract/)): the same
  rules apply to every adapter (`adapterContract.ts`) and each one has its own
  file (`unity`, `java`, `python`, a fictitious adapter and the `template`). It
  checks the eleven required operations against a sample project.
- **Fictitious adapter** (`src/test/support/fictitiousAdapter.ts`): a made-up
  ecosystem that goes through the whole pipeline. It shows that the core does
  not need to know anything about a real language.
- **Capability consistency**: the registry rejects an adapter whose map does not
  match its operations (section 3.2).
- **Unit tests**: `npm run test:unit` compiles and runs all of `src/test/`,
  including snapshots of the composed prompts (`promptSnapshot.test.ts`), which
  catch any change in what the models see.
- **Boundary**: the search in section 2 must return only `src/extension.ts`.
- **A new ecosystem without touching the core**:
  `npm run check:adapter -- <commit>` (`scripts/checkAdapterChange.cjs`)
  classifies every file changed since that commit and ends with an error if any
  of them belongs to the core.
