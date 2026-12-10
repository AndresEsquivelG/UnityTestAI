import * as path from "path";
import type { ArtifactSpec } from "../../../core/contracts";

/**
 * What pytest and coverage are asked to do. Checked with pytest 9.1.1 and
 * coverage 7.17.0.
 */

/** Holgado: Python arranca en una décima de segundo, pero un módulo puede tardar en importarse. */
export const PYTHON_TIMEOUT_MS = 3 * 60 * 1000;

/**
 * What goes into every pytest run:
 *
 *   · `-m pytest` and not the `pytest` executable: `-m` puts the root on the
 *     module search path, so the test imports the project's modules whether or
 *     not there is a `tests/__init__.py` (with the executable and without that
 *     file, the import fails with «No module named …»);
 *   · `-o addopts=` clears the options the project adds to all its runs: they
 *     may require plugins that are not installed, and then pytest ends with
 *     code 4 without running anything, or fill the output with color codes.
 *     The rest of the project's configuration still applies;
 *   · `-p no:cacheprovider`: no `.pytest_cache` is left in the project.
 */
export const PYTEST = ["-m", "pytest", "-q", "-o", "addopts=", "-p", "no:cacheprovider"];

/**
 * The extension's own coverage configuration, instead of the project's. With a
 * project's configuration, coverage may ignore the requested file and measure
 * every file («--include is ignored because --source is set»), and rename the
 * data file.
 *
 * The project's exclusions are lost, except for the
 * `if __name__ == "__main__":` block, which is added back: it cannot be tested,
 * and the profile already tells the model so. `# pragma: no cover` still
 * works, because coverage always excludes it.
 *
 * The data file goes in the configuration and not in `--data-file`, which old
 * versions of coverage do not have.
 */
export function coverageConfig(dataFile: string): string {
  return `# Escrito por la extensión UnityTestAI para medir la prueba generada.
[run]
branch = True
data_file = ${dataFile}

[report]
exclude_also =
    if __name__ == .__main__.:
`;
}

/** La prueba, relativa a la raíz y con el separador del sistema, como la escribe pytest. */
export function testFileArg(spec: ArtifactSpec): string {
  return path.join(...spec.directory.split("/"), `${spec.fileName}${spec.extension}`);
}

/** Ruta relativa a la raíz con «/», como las guarda el contrato. */
export function artifactPath(spec: ArtifactSpec): string {
  return `${spec.directory}/${spec.fileName}${spec.extension}`;
}
