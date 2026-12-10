# UnityTestIA

A Visual Studio Code extension that generates unit tests with large language
models (LLMs). You give it a class and a method; it finds the code, asks a chain
of agents to analyze it and write a test, writes the test into your project,
compiles it, repairs it if needed, runs it and measures the method's coverage.

It works with three ecosystems:

| Ecosystem | Test framework | Build and run | Coverage |
| --- | --- | --- | --- |
| Unity / C# | Unity Test Framework (NUnit) | Unity editor in batch mode | Code Coverage package (lines) |
| Java | JUnit 5 | Maven or Gradle | JaCoCo (lines, decisions, instructions) |
| Python | pytest | pytest | coverage.py (lines, decisions) |

> [!NOTE]
> This project is part of an assistance program at **Tecnológico de Costa Rica
> (TEC)**, PROTEC area.

## Documentation

| Document | What it covers |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | How the extension is built: layers, the adapter interface (OP-01 to OP-18), the generation pipeline, the agents and the three adapters. |
| [ADDING-AN-ECOSYSTEM.md](ADDING-AN-ECOSYSTEM.md) | Step by step: add a new language without touching the core, starting from the scaffold in `src/adapters/template/`. |

## Requirements

- [Node.js](https://nodejs.org/) 22 or newer, and Git.
- Visual Studio Code 1.103 or newer.
- At least one language model:
  - **Anthropic** (Claude) or **OpenAI**: an API key (see [API keys](#api-keys)).
  - **Ollama**, running locally at `http://localhost:11434`, with at least one
    model pulled (the default is `qwen2.5:14b`).
- For the ecosystem you want to test (only needed to compile, run and measure;
  generation works without them):
  - **Unity**: the project's Unity version installed through Unity Hub, with
    the `com.unity.test-framework` package and, for coverage,
    `com.unity.testtools.codecoverage`. Close the Unity editor on that project
    while the extension compiles or runs tests.
  - **Java**: Maven or Gradle (or the project's `mvnw` / `gradlew` wrapper) and
    a JDK. JaCoCo does not need to be in the build file: the extension adds it
    for the run.
  - **Python**: an interpreter with `pytest` and `coverage` installed. A
    `.venv`, `venv` or `env` folder in the project is used first.

## Running the extension from source

1. Clone the repository and open its folder in VS Code.
2. Install the dependencies:

   ```powershell
   npm install
   ```

3. Create the `.env` file with your keys (next section).
4. Press `F5`. VS Code builds the extension and opens a second window
   (“Extension Development Host”) with it loaded.

The extension is not published in the VS Code Marketplace.

### API keys

Create a `.env` file at the repository root:

```ini
ANTHROPIC_API_KEY=your_anthropic_key
OPENAI_API_KEY=your_openai_key
```

You only need the key of the provider you use. Ollama needs no key. `.env` is in
`.gitignore`: never commit it.

## Using it

The panel's labels are in Spanish; they are quoted here as they appear.

1. In the Extension Development Host window, open the **root folder** of the
   project you want to test (the Unity project folder that contains `Assets/`
   and `ProjectSettings/`, the folder with `pom.xml` or `build.gradle`, or the
   Python project folder).
2. Open the Command Palette (`Ctrl+Shift+P`) and run
   **UnityTestIA: Generar Pruebas Unitarias** (generate unit tests).
3. The panel opens with the detected ecosystem. You can switch it in the
   ecosystem menu; the choice is remembered for that project. If no ecosystem
   recognizes the folder, the panel does not open and an error says so.
4. Type the class name and the method name. In Python you can leave the class
   empty to test a module-level function.
5. Pick the provider and the model, and choose «Contexto reducido» (reduced
   context: agents slice the code first) or «Contexto completo» (full context).
6. Press «Generar la prueba» (generate the test).

The extension writes the test into the project's test folder, named
`UTIA_<model>_<class>_<method>`. Then it compiles it (repairing it up to three
times), runs it and opens an HTML coverage report. If a step does not apply to
the ecosystem, the panel says so and moves on.

If a precondition is missing (for example, Unity's `Tests.asmdef`), the panel
says what to do and can create the missing file, or let you generate anyway.

To run and measure a test that was already generated, without calling the model
again, use «Ejecutar y medir» (run and measure).

### What is written to the project

Everything the extension produces goes to `AgentOutputs/` at the project root:
each agent's prompt and answer, the verification, test run and coverage of the
last run, and, in `AgentOutputs/corridas/`, a copy of every run with a summary
(`run-summary.json` and `.txt`: times, tokens, repairs, tests and coverage).
Add `AgentOutputs/` to the tested project's `.gitignore` if you do not want to
commit it.

## Development

| Command | What it does |
| --- | --- |
| `npm run watch` | Builds the extension and rebuilds it on every change (also run by `F5`). |
| `npm run test:unit` | Compiles and runs all the unit tests, including the adapter contract suite and the prompt snapshots. |
| `npm run snapshot:prompts` | Runs the tests and rewrites the prompt snapshots. Use it only when a change to what the models see is intended, and review the diff. |
| `npm run lint` | Runs ESLint on `src/`. |
| `npm run check:adapter -- <commit>` | Lists what changed since `<commit>` and fails if a file of the core was modified. Used when adding an ecosystem. |

The prompt templates are in `prompts/*.txt`. They are neutral: each ecosystem
fills them with its own prompt profile (see
[ARCHITECTURE.md, section 7](ARCHITECTURE.md#7-agents-and-templates)). Change a
template only if the change applies to every ecosystem, and update the
snapshots afterwards.

## Project structure

```
├── prompts/              # Neutral prompt templates, one per agent
├── scripts/              # Build and check scripts
├── src/
│   ├── extension.ts      # Entry point: registers the command and the adapters
│   ├── collectInputs.ts  # Reads the class and method typed in the panel
│   ├── webview/          # The panel: runs, model calls, chat
│   ├── pipeline/         # The generation pipeline, independent of VS Code
│   ├── agents/           # One file per agent
│   ├── prompts/          # Fills a template with the run's data
│   ├── utils/            # JSON cleanup for the agents' answers
│   ├── llm/              # Claude, OpenAI and Ollama clients, model lists
│   ├── core/             # Adapter interface, registry, shared stages
│   ├── adapters/         # unity/, java/, python/, shared/, template/
│   └── test/             # Unit tests and the adapter contract suite
├── ui/                   # Panel HTML, scripts and styles
└── assets/               # Logo
```

## License

No license file is included yet.
