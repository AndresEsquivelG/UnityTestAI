import * as path from "path";
import type {
  EcosystemAdapter,
  ProjectModel,
  SymbolCandidate,
  UnitTarget,
} from "../core/contracts";

/** Archivos que nombra como máximo el aviso de una función repetida. */
const MAX_LISTED_FILES = 5;

export type UnitChoice =
  | { readonly found: true; readonly location: SymbolCandidate }
  | { readonly found: false; readonly reason: string };

/**
 * OP-05, and the declaration to test among the ones it found.
 *
 * With a class, the first candidate, as always: with overloads or a class
 * repeated in two modules, the choice belongs to the user interface, and there
 * is no place to ask yet.
 *
 * Without a class, only if the adapter declares `moduleLevelUnits`: in Java and
 * C# every method belongs to a class, and their locators would look for it in
 * any class. And the open file breaks ties: a name like `main` can be in dozens
 * of files. If the open file has none, the user is asked to open the right one,
 * naming where they are.
 *
 * Generation, «Ejecutar y medir» and the panel (when it validates the names)
 * use it: all three must pick the same one, or the test that is found would
 * not be the one that was generated.
 */
export async function locateUnit(
  adapter: EcosystemAdapter,
  project: ProjectModel,
  target: UnitTarget,
  editorPath?: string,
): Promise<UnitChoice> {
  if (target.className === null && !adapter.capabilities.moduleLevelUnits) {
    return {
      found: false,
      reason: `En ${adapter.descriptor.displayName} cada método pertenece a una clase: escribí el nombre de la clase.`,
    };
  }

  const location = await adapter.locateSymbol(project, target);
  if (!location.found) {
    return location;
  }
  const { candidates } = location;
  if (target.className !== null) {
    return { found: true, location: candidates[0] };
  }

  // Si un archivo la declara dos veces, vale la última, como en Python.
  const files = [...new Set(candidates.map((candidate) => candidate.filePath))];
  const lastIn = (filePath: string) =>
    candidates.filter((candidate) => candidate.filePath === filePath).pop()!;

  if (files.length === 1) {
    return { found: true, location: lastIn(files[0]) };
  }
  const opened =
    editorPath === undefined
      ? undefined
      : files.find((filePath) => samePath(absolutePath(project, filePath), editorPath));
  if (opened !== undefined) {
    return { found: true, location: lastIn(opened) };
  }

  const shown = files.slice(0, MAX_LISTED_FILES).join(", ");
  const more =
    files.length > MAX_LISTED_FILES ? ` y ${files.length - MAX_LISTED_FILES} más` : "";
  return {
    found: false,
    reason:
      `Hay una función "${target.methodName}" fuera de toda clase en ${files.length} archivos: ${shown}${more}. ` +
      `Abrí el archivo de la que querés probar y volvé a pedirla.`,
  };
}

/** Ruta absoluta de un archivo del modelo, que usa «/» en sus rutas relativas. */
export function absolutePath(project: ProjectModel, relativePath: string): string {
  return path.join(project.rootPath, ...relativePath.split("/"));
}

/**
 * Compara dos rutas absolutas del mismo sistema de archivos.
 *
 * En Windows y macOS el nombre no distingue mayúsculas, y la ruta que entrega el
 * editor puede diferir en la letra de unidad de la que se compone aquí. Un
 * empate de más solo haría usar el texto del editor en lugar del disco; un
 * empate de menos, al contrario.
 */
export function samePath(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  if (process.platform === "win32" || process.platform === "darwin") {
    return left.toLowerCase() === right.toLowerCase();
  }
  return left === right;
}
