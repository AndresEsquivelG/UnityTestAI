# Adding an ecosystem

This procedure takes you, step by step, to a **minimal adapter** for a new
ecosystem (another language with its test framework), **without modifying the
core** of the extension. It builds on the scaffold in
[`src/adapters/template/`](src/adapters/template/), which already works with a
sample language: the job is to replace what belongs to the sample with what
belongs to your ecosystem.

Before you start, read sections 1 to 3 of [ARCHITECTURE.md](ARCHITECTURE.md)
(about 15 minutes). Look up the rest when you need it.

**Contents**

- [What you will get](#what-you-will-get)
- [The rule: what you touch and what you don't](#the-rule-what-you-touch-and-what-you-dont)
- [Steps](#steps) (0 to 10)
- [If something fails](#if-something-fails)
- [After the minimal adapter](#after-the-minimal-adapter)

---

## What you will get

An adapter that implements the **eleven required operations**. With it, the
extension:

- recognizes a project of your ecosystem and shows it in the panel;
- finds the class and the method it is asked for;
- passes the code to the agents, with what they need to know about your
  language;
- writes the generated test into the project's test folder.

Compilation, execution and coverage show up as “not applicable”. Adding them is
separate work, described at the end.

**What you need to know:** basic TypeScript (reading and changing functions and
regular expressions) and the language you are adding. You do not need to know
anything about the agents or the language models.

---

## The rule: what you touch and what you don't

All the work fits in these places:

| Where | What |
| --- | --- |
| `src/adapters/<id>/` | New folder: your adapter, copied from the scaffold. |
| `src/test/contract/<id>.contract.test.ts` | New file: your adapter's sheet for the contract suite. |
| `src/extension.ts` | **Two added lines**: import your adapter and register it. This is where the list of adapters is put together, not part of the core. |

**Nothing else is touched.** In particular, do not change:

- `src/core/`, `src/pipeline/`, `src/agents/`, `src/prompts/`, `src/llm/`,
  `src/webview/`, `src/utils/`, `ui/` or the templates in `prompts/`;
- the contract suite, `src/test/contract/adapterContract.ts`;
- the other adapters or the scaffold.

If at some step it looks like something on that list has to change, stop and
write it down: it means the core is missing something, and that should be
solved separately, not inside your adapter.

From here on, `<id>` is your ecosystem's identifier, lowercase and without
spaces (for example, `typescript`), and `<Name>` is the same with a capital
first letter (`Typescript`).

---

## Steps

### Step 0 · Prepare

1. Install [Node.js](https://nodejs.org/) 22 or newer, and Git.
2. Clone the repository and enter its folder.
3. Install the dependencies:

   ```powershell
   npm install
   ```

4. Run the tests. All of them must pass before you start:

   ```powershell
   npm run test:unit
   ```

5. Write down the starting commit. You will need it in step 10:

   ```powershell
   git rev-parse HEAD
   ```

### Step 1 · Copy the scaffold

From the repository root, replacing `<id>` and `<Name>`:

```powershell
Copy-Item src\adapters\template src\adapters\<id> -Recurse
```

```powershell
Rename-Item src\adapters\<id>\templateAdapter.ts <id>Adapter.ts
```

```powershell
Copy-Item src\test\contract\template.contract.test.ts src\test\contract\<id>.contract.test.ts
```

Then, in the copied files (and only in them), replace:

| Find | Replace with | Where |
| --- | --- | --- |
| `TemplateAdapter` | `<Name>Adapter` | `src/adapters/<id>/<id>Adapter.ts` and your contract sheet |
| `templatePromptProfile` | `<id>PromptProfile` | `src/adapters/<id>/profile.ts` and `src/adapters/<id>/<id>Adapter.ts` |
| `adapters/template/templateAdapter` | `adapters/<id>/<id>Adapter` | your contract sheet |

In VS Code, “Replace in Files” (`Ctrl+Shift+H`) can limit the replacement to
those folders with the “files to include” field.

Check that everything compiles and that the copy passes the suite **before
changing anything else** (see [how to run only your sheet](#how-to-run-only-your-sheet)).
It must report 17 passing tests (the suite's 16 and the sheet's own one). It is
still the sample language, with the identifier `template`: that changes in
step 2. That is why registering it in `src/extension.ts` waits until step 9.

### Step 2 · Ecosystem data (`TODO-1`)

File: `src/adapters/<id>/ecosystem.ts`.

Change every constant: the identifier, the name the panel shows, the source
file extension, the files that give away a project at its root (for example
`package.json`), the source and test folders, and the folders to skip (for
example `node_modules`). Each constant has a comment with examples.

### Step 3 · How classes and methods are declared (`TODO-2`)

File: `src/adapters/<id>/language.ts`.

Change the two regular expressions (class and method), the line comment and, if
needed, how strings are written. The method expression must recognize **the
declaration and not a call**: that is what the suite checks with «localiza la
unidad conocida» and what keeps the extension from testing the wrong method.
The `TODO-2` comment lists three easy mistakes.

The suite checks that the method is found, but not that it is found **only
once**: if a comment or a call were taken for a declaration, it would still
pass. For that, the scaffold's sheet has a test of its own (“language
reading”) that requires a single declaration, in the file and on the line you
give it. That is why the sample project of step 8 should have a comment and a
string shaped like a declaration, and another file that calls the method.

If your language does not use braces for blocks (like Python), you also have to
change `scanDeclarations` so that it uses indentation. The file's comment
explains how.

### Step 4 · How a dependency is named (`TODO-3`)

File: `src/adapters/<id>/<id>Adapter.ts`, operation `resolveDependency`
(OP-07).

The resolver agent asks for the files it needs by their path in the tree or by
the name of a class. The scaffold already resolves both. Only change something
if a dependency is named differently in your language (for example, with dots,
or with the module path without extension).

### Step 5 · Name and shape of the test (`TODO-4`)

Same file, operations `specifyArtifact` (OP-10) and `normalizeGeneratedCode`
(OP-11).

- In `specifyArtifact`, if your ecosystem's test tool only picks up files with a
  certain name (Jest: `*.test.ts`; pytest: `test_*.py`), add it to the file
  name.
- In `normalizeGeneratedCode`, replace the word `class` with the one that
  declares a class in your language. If the test does not need a class with a
  fixed name, keep only the part that removes the markdown fence.

### Step 6 · Preconditions (`TODO-5`)

Same file, operation `checkPreconditions` (OP-12).

The scaffold requires the test folder to exist. Add whatever your ecosystem
needs for the test to work, each with a message and an instruction to resolve
it. If it needs nothing else, leave it as it is.

### Step 7 · What the agents need to know (`TODO-6`)

File: `src/adapters/<id>/profile.ts`.

Fill in the vocabulary (eight words) and the nine required fragments, in
English, like the templates. Each one has a comment with what it asks for and an
example from another language. The two optional blocks the scaffold brings (the
structure of the test file) are worth adapting too; the rest can wait.

### Step 8 · Sample project and contract suite (`TODO-7`)

File: `src/test/contract/<id>.contract.test.ts`.

1. Replace the files in `FILES` with a small project written in your language,
   with the root marker, the test folder, a class with a method and another
   class it depends on.
2. Change `KNOWN_UNIT` and `KNOWN_DECLARATION` (the class and the method, and
   the file and line where it is declared), and `name`, `knownDependency` and
   `generatedCode`.
3. Run your sheet until the 17 tests pass. **The adapter is done when it passes
   the suite without changing it.**

#### How to run only your sheet

```powershell
npx tsc -p tsconfig.test.json
```

```powershell
node scripts/copyPromptTemplates.cjs
```

```powershell
node --test out-test/test/contract/<id>.contract.test.js
```

At the end, run all the tests to confirm nothing broke:

```powershell
npm run test:unit
```

### Step 9 · Register it and try it in the editor

In `src/extension.ts` add two lines: the `import`, next to the other adapters'
imports, and the registration, at the end of `createRegistry()`:

```ts
import { <Name>Adapter } from "./adapters/<id>/<id>Adapter";
```

```ts
registry.register(new <Name>Adapter());
```

Registration order only matters if two adapters claim the same project with the
same confidence: the first one wins.

To see it working (optional, but recommended):

1. Create a `.env` file at the root with a provider key
   (`ANTHROPIC_API_KEY=...` or `OPENAI_API_KEY=...`), or install
   [Ollama](https://ollama.com/) with a model.
2. Open the repository in VS Code and press `F5`: it builds the extension and
   opens another window with it.
3. In that window, open a project of your ecosystem and a file with a class.
4. `Ctrl+Shift+P` → «UnityTestIA: Generar Pruebas Unitarias». The panel must
   show your ecosystem; type the class and the method and generate.
5. The test appears in the test folder, and compilation, execution and coverage
   say they do not apply.

### Step 10 · Confirm the core was not touched

With the commit you wrote down in step 0:

```powershell
npm run check:adapter -- <commit>
```

The command lists every file changed since that commit, committed or not, and
classifies it. The expected result is:

```
new adapter (4)         ← your folder
contract sheet (1)      ← your sheet
registration (1)        ← src/extension.ts, 2 added lines, all registrations
core (0)
RESULT: the ecosystem was added without modifying the core.
```

If any file shows up under “core”, the command ends with an error: the
ecosystem was **not** added with an adapter alone.

---

## If something fails

The contract suite's test names are in Spanish; the table quotes them as they
appear in the output.

| Symptom | Where to look |
| --- | --- |
| It does not compile after copying | Some name was not replaced in step 1. Search for `template` in your folder and your sheet. |
| «el registro lo acepta» fails | The `id` is empty or repeats another adapter's (`unity`, `java`, `python`, `template`), or you declared a capability as `true` without the operation. |
| «reclama su proyecto…» fails | The `ROOT_MARKERS` marker is not at the root of your sample project. |
| «las rutas son relativas…» fails | The sample project has no files with `SOURCE_EXTENSION`, or all of them are in excluded folders. |
| «localiza la unidad conocida» fails | The expressions in `language.ts` do not recognize the declaration, or the method is not directly inside the class. |
| “finds a single declaration…” fails | There is more than one candidate: some comment, string or call is taken for a declaration (step 3). Or `KNOWN_DECLARATION` has the wrong line. |
| «ante una unidad que no existe…» fails | The method expression also accepts calls: require what only a declaration has. |
| «resuelve la dependencia conocida» fails | `knownDependency` is not written the way `resolveDependency` resolves it (step 4). |
| «todas las plantillas se componen…» fails | A vocabulary word or one of the nine required fragments is missing or empty. The message names the template. |
| «normalizar dos veces…» fails | `normalizeGeneratedCode` changes something the second time (for example, it adds text on every pass). |
| «con una precondición rota…» fails | The sheet's `breakPreconditions` does not break what `checkPreconditions` checks. |
| The panel does not show the ecosystem | Step 9 is missing, or the open project does not have the marker at the root of the open folder. |

---

## After the minimal adapter

None of this is needed for the minimal adapter. Each item is added inside the
adapter's folder; the Java and Python adapters are the example to follow.

| To… | Implement | And declare in `capabilities` |
| --- | --- | --- |
| Compile the test and repair it automatically | `verifyArtifact` (OP-13) | `verification: "compile"` or `"importCheck"` |
| Run it | `runTests` (OP-14) | `runTests: true` |
| Measure coverage | `collectCoverage` (OP-15) | `coverage: true` |
| Give the agents the unit facts | `describeUnit` (OP-18) | `unitFacts: true` |
| Ecosystem fields in the analysis | `extendAnalysisSchema` (OP-09) | `analysisSchemaExtension: true` |
| Detect dependencies without the model | `detectDependencies` (OP-17) | `dependencyDetection: true` |
| Test functions outside a class | `locateSymbol` with `className: null` | `moduleLevelUnits: true`, and `knownModuleUnit` in the sheet |

Other improvements:

- **More blocks in the profile.** Every missing block is a rule the model does
  not get. The list is in `PromptExtensionPoint`
  (`src/core/contracts/generation.ts`).
- **Keep an eye on the full profile.** If you want a test to warn when your
  profile is missing a block, add it to the `PROFILES` list in
  `src/test/promptProfileCoverage.test.ts`. It is the only item in this section
  done outside your folder, and it is a test, not the core.

**A known limitation of the core.** In full-context mode (no slicing), the core
marks the parts of the context with headers that start with `//`, the comment
of C# and Java. In a language with another comment syntax, the model still sees
them; it does not prevent generation, and they do not appear in reduced-context
mode.
