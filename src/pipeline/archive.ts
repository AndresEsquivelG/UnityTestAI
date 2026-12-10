import * as fs from "fs";
import * as path from "path";

/**
 * Copia de cada corrida.
 *
 * `AgentOutputs` guarda lo que hizo cada agente con nombres fijos, así que la
 * corrida siguiente lo pisa: sirve para mirar la última, no para comparar dos.
 * Esto deja una copia aparte cuando la corrida termina, bien o mal, y no cambia
 * nada de lo que ven los modelos.
 */

const OUTPUTS_FOLDER = "AgentOutputs";
const RUNS_FOLDER = "corridas";

/**
 * La prueba se copia con un nombre fijo y sin la extensión de su lenguaje: dentro
 * del proyecto, un `.py` o un `.java` más podría entrar en la recolección o en la
 * búsqueda de símbolos. El nombre de la carpeta ya dice de qué prueba es.
 */
const TEST_COPY = "generated-test.txt";

/**
 * Margen para no perder archivos en un disco con fechas poco precisas. No alcanza
 * a mezclar corridas: entre una y otra alguien tiene que volver a pedir la prueba.
 */
const TIMESTAMP_MARGIN_MS = 2000;

export interface RunArchiveRequest {
  /** La raíz en la que los agentes escribieron `AgentOutputs`. */
  readonly outputRoot: string;
  /** Cuándo empezó: lo que sea anterior quedó de otra corrida. */
  readonly startedAt: number;
  readonly modelId: string;
  readonly className: string | null;
  readonly methodName: string;
  /** La prueba escrita, si se llegó a escribir. */
  readonly testFile?: string;
  /** Lo que el panel midió. Sin esto no se escribe el resumen. */
  readonly measures?: RunMeasures;
}

/** Tiempo y tokens de un tramo de la corrida. */
export interface Measure {
  readonly elapsedMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface RunMeasures {
  /** Lo que muestra el panel: hasta que la prueba queda escrita, sin corregirla. */
  readonly generation?: Measure;
  /** De punta a punta: con la corrección, la compilación, la ejecución y la cobertura. */
  readonly total: Measure;
  readonly reduceContext: boolean;
  readonly ecosystem: string;
}

/**
 * Summary of the run, one field per result worth comparing between runs. The
 * time and tokens the panel shows are not stored anywhere else: without this,
 * they would be lost when the panel closes.
 */
const SUMMARY_JSON = "run-summary.json";
const SUMMARY_TEXT = "run-summary.txt";

/**
 * Copia lo que escribió esta corrida a su propia carpeta y devuelve esa carpeta.
 *
 * Se filtra por fecha porque una corrida que se corta a la mitad deja en
 * `AgentOutputs` lo que escribieron los agentes siguientes en la corrida anterior.
 * Sin nada nuevo, como cuando faltan requisitos y ningún agente llegó a correr, no
 * crea nada.
 */
export function archiveRun(request: RunArchiveRequest): string | undefined {
  const outputs = path.join(request.outputRoot, OUTPUTS_FOLDER);
  if (!fs.existsSync(outputs)) {
    return undefined;
  }

  const files = filesWrittenSince(outputs, request.startedAt - TIMESTAMP_MARGIN_MS);
  if (files.length === 0) {
    return undefined;
  }

  const target = createRunFolder(path.join(outputs, RUNS_FOLDER), runName(request));
  for (const relative of files) {
    const destination = path.join(target, relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(outputs, relative), destination);
  }
  if (request.testFile && fs.existsSync(request.testFile)) {
    fs.copyFileSync(request.testFile, path.join(target, TEST_COPY));
  }
  if (request.measures) {
    writeSummary(target, request, request.measures);
  }
  return target;
}

// ── Resumen ────────────────────────────────────────────────────────────────

/**
 * Lo medido por el panel más lo que dicen los archivos ya copiados. Lo que la
 * corrida no alcanzó —no compiló, no se ejecutó— queda en `null` y no en cero,
 * para no confundirlo con un resultado.
 */
function writeSummary(target: string, request: RunArchiveRequest, measures: RunMeasures): void {
  const read = (relative: string): any => {
    try {
      return JSON.parse(fs.readFileSync(path.join(target, relative), "utf8"));
    } catch {
      return undefined;
    }
  };
  const repair = read("repair/repair-output.json");
  const verification = read("verification/verification-output.json");
  const testRun = read("test-run/test-run-output.json");
  const coverage = read("coverage/coverage-output.json");

  const compiles =
    verification?.status === "passed" ? true : verification?.status === "failed" ? false : null;
  const tests =
    typeof testRun?.total === "number" && typeof testRun?.passed === "number"
      ? { total: testRun.total, passed: testRun.passed }
      : null;
  const methodCoverage =
    coverage?.status === "measured" && coverage.target
      ? { line: coverage.target.line ?? null, decision: coverage.target.decision ?? null }
      : null;

  const summary = {
    startedAt: new Date(request.startedAt).toISOString(),
    ecosystem: measures.ecosystem,
    model: request.modelId,
    unit: [request.className, request.methodName].filter(Boolean).join("."),
    context: measures.reduceContext ? "Reducido" : "Completo",
    generation: measures.generation ? describeMeasure(measures.generation) : null,
    total: describeMeasure(measures.total),
    // The fixer's repair cycles.
    corrections: Array.isArray(repair?.cycles) ? repair.cycles.length : 0,
    compiles,
    tests,
    methodCoverage,
  };
  fs.writeFileSync(path.join(target, SUMMARY_JSON), JSON.stringify(summary, null, 2), "utf8");

  const percentage = (metric: any) =>
    metric ? `${metric.covered} de ${metric.total} (${metric.percentage} %)` : "no disponible";
  const lines = [
    `Fecha: ${summary.startedAt}`,
    `Nombre de la metodo-clase: ${summary.unit}`,
    `Contexto: ${summary.context}`,
    `Modelo: ${summary.model}`,
    `Correcciones: ${summary.corrections}`,
    `Clase de prueba compila: ${compiles === null ? "no se verificó" : compiles ? "Sí" : "No"}`,
    `Número de casos de prueba generados: ${tests ? tests.total : "no se ejecutó"}`,
    `Número de casos de prueba exitosos: ${tests ? tests.passed : "no se ejecutó"}`,
    `% Cobertura de código (método): ${methodCoverage ? percentage(methodCoverage.line) : "no se midió"}`,
    `Decisiones del método: ${methodCoverage ? percentage(methodCoverage.decision) : "no se midió"}`,
    `Tiempo de respuesta: ${summary.generation?.elapsed ?? "la generación no terminó"}`,
    `Número de tokens: ${summary.generation?.tokensText ?? "la generación no terminó"}`,
    `De punta a punta (con corrección, compilación, ejecución y cobertura): ${summary.total.elapsed}, ${summary.total.tokensText}`,
  ];
  fs.writeFileSync(path.join(target, SUMMARY_TEXT), lines.join("\n") + "\n", "utf8");
}

/** Con el mismo formato que el panel: «9 m 15 s» y «19.6k tok». */
function describeMeasure(measure: Measure) {
  const tokens = measure.inputTokens + measure.outputTokens;
  return {
    elapsedMs: measure.elapsedMs,
    elapsed: formatElapsed(measure.elapsedMs),
    inputTokens: measure.inputTokens,
    outputTokens: measure.outputTokens,
    tokens,
    tokensText: tokens < 1000 ? `${tokens} tok` : `${(tokens / 1000).toFixed(1)}k tok`,
  };
}

function formatElapsed(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)} s`;
  }
  return `${Math.floor(seconds / 60)} m ${Math.round(seconds % 60)} s`;
}

/** Rutas relativas a `AgentOutputs`, sin entrar en las copias de otras corridas. */
function filesWrittenSince(outputs: string, since: number): string[] {
  const found: string[] = [];
  const visit = (relative: string) => {
    for (const entry of fs.readdirSync(path.join(outputs, relative), { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) {
        if (child !== RUNS_FOLDER) {
          visit(child);
        }
      } else if (entry.isFile() && fs.statSync(path.join(outputs, child)).mtimeMs >= since) {
        found.push(child);
      }
    }
  };
  visit("");
  return found;
}

/** `2026-11-10_14-30-05_modelo_Clase_metodo`, en hora local. */
function runName(request: RunArchiveRequest): string {
  const date = new Date(request.startedAt);
  const two = (value: number) => String(value).padStart(2, "0");
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  const time = `${two(date.getHours())}-${two(date.getMinutes())}-${two(date.getSeconds())}`;
  const unit = [request.modelId, request.className, request.methodName]
    .filter((part): part is string => !!part)
    .join("_")
    .replace(/[^A-Za-z0-9_-]/g, "_");
  return `${day}_${time}_${unit}`;
}

/** Crea la carpeta sin reutilizar una existente: una copia nunca toca a otra. */
function createRunFolder(parent: string, name: string): string {
  fs.mkdirSync(parent, { recursive: true });
  for (let attempt = 1; ; attempt++) {
    const candidate = path.join(parent, attempt === 1 ? name : `${name}_${attempt}`);
    try {
      fs.mkdirSync(candidate);
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
    }
  }
}
