import type {
  ApplicabilityResult,
  DetectionContext,
  EcosystemAdapter,
} from "../contracts";

/**
 * Selección del ecosistema activo — consume OP-02.
 *
 * Recibe la lista de adaptadores como parámetro y no un registro, para que se
 * pueda ejercitar con adaptadores inventados sin dar nada de alta.
 *
 * No consulta un solo identificador de ecosistema: pregunta a cada adaptador si
 * reconoce el proyecto y ordena las respuestas por confianza. Añadir un
 * ecosistema no toca este archivo.
 */

/** Adaptador que reclamó el proyecto, con la evidencia que lo sustenta. */
export interface EcosystemCandidate {
  readonly adapter: EcosystemAdapter;
  readonly applicability: ApplicabilityResult;
}

/** Adaptador que no reclamó el proyecto, con el motivo, para diagnóstico. */
export interface RejectedEcosystem {
  readonly adapter: EcosystemAdapter;
  /** Marcadores que sí encontró, cuando encontró alguno. */
  readonly evidence: readonly string[];
  /** Mensaje del fallo cuando la detección lanzó en lugar de responder. */
  readonly error?: string;
}

/** Ecosistema elegido y raíz desde la que se detectó. */
export interface ActiveEcosystem {
  readonly adapter: EcosystemAdapter;
  readonly applicability: ApplicabilityResult;
  /**
   * Raíz con la que se detectó el ecosistema. Viaja con la elección porque es
   * la misma que hay que pasar a OP-04: el adaptador puede reanclar el modelo
   * a partir de ella, y el núcleo no debe recalcularla por su cuenta.
   */
  readonly rootPath: string;
}

export type EcosystemSelection =
  | {
      readonly selected: true;
      readonly active: ActiveEcosystem;
      /** Todas las candidatas aplicables, de mayor a menor confianza. */
      readonly candidates: readonly [EcosystemCandidate, ...EcosystemCandidate[]];
      /**
       * Dos candidatas o más empataron en la confianza más alta. La elección
       * sigue siendo determinista, pero es el caso en el que corresponde
       * preguntar a la persona usuaria en lugar de decidir por ella.
       */
      readonly ambiguous: boolean;
      readonly rejected: readonly RejectedEcosystem[];
    }
  | {
      readonly selected: false;
      /** Todos los adaptadores consultados, ninguno aplicable. */
      readonly rejected: readonly RejectedEcosystem[];
    };

/**
 * Un adaptador que se le ofrece a la persona para elegir, haya reclamado el
 * proyecto o no. La aplicabilidad dice cuál de las dos cosas pasó.
 */
export interface EcosystemOption {
  readonly adapter: EcosystemAdapter;
  readonly applicability: ApplicabilityResult;
}

/**
 * El ecosistema que la persona eligió en lugar del propuesto, entre los que se
 * le pasan. Quien llama decide la lista:
 *
 *   · al abrir el panel, solo los que reclamaron el proyecto: una elección
 *     guardada puede nombrar a un adaptador que ya no lo reconoce, y entonces se
 *     vuelve a lo propuesto;
 *   · desde el menú del panel, todos los registrados (`ecosystemOptions`): ahí
 *     la persona ve cuál no reconoció el proyecto y lo elige sabiéndolo.
 */
export function chooseEcosystem(
  options: readonly EcosystemOption[],
  adapterId: string | undefined,
  rootPath: string
): ActiveEcosystem | undefined {
  const chosen = options.find((option) => option.adapter.descriptor.id === adapterId);
  return chosen && { adapter: chosen.adapter, applicability: chosen.applicability, rootPath };
}

/**
 * Lo que el menú del panel ofrece: primero los que reclamaron el proyecto, de
 * mayor a menor confianza, y después los demás, en orden de registro y con la
 * evidencia que hayan encontrado.
 *
 * Elegir uno que no reclamó el proyecto no rompe nada: su modelo sale sin
 * fuentes y la localización de la unidad lo dice antes de la primera llamada al
 * modelo. Queda fuera el adaptador cuya detección lanzó, porque incumple el
 * contrato y nada dice que el resto de sus operaciones se comporte mejor.
 */
export function ecosystemOptions(
  selection: Extract<EcosystemSelection, { selected: true }>
): EcosystemOption[] {
  return [
    ...selection.candidates,
    ...selection.rejected
      .filter((entry) => entry.error === undefined)
      .map(({ adapter, evidence }) => ({
        adapter,
        applicability: { applicable: false, confidence: 0, evidence },
      })),
  ];
}

export async function selectEcosystem(
  adapters: readonly EcosystemAdapter[],
  context: DetectionContext
): Promise<EcosystemSelection> {
  const candidates: EcosystemCandidate[] = [];
  const rejected: RejectedEcosystem[] = [];

  for (const adapter of adapters) {
    let applicability: ApplicabilityResult;
    try {
      applicability = await adapter.detectApplicability(context);
    } catch (error) {
      // El contrato pide que OP-02 no lance, pero el registro es un punto de
      // extensión: un adaptador que incumple se descarta y se anota, en lugar
      // de tumbar la detección de los demás.
      rejected.push({
        adapter,
        evidence: [],
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    if (applicability.applicable) {
      candidates.push({ adapter, applicability });
    } else {
      rejected.push({ adapter, evidence: applicability.evidence });
    }
  }

  if (candidates.length === 0) {
    return { selected: false, rejected };
  }

  // Orden estable: a igual confianza gana el que se registró primero, que es la
  // preferencia que declaró quien compuso el registro.
  const ordered = [...candidates].sort(
    (a, b) => b.applicability.confidence - a.applicability.confidence
  );

  const [best, ...rest] = ordered;
  const ambiguous =
    rest.length > 0 && rest[0].applicability.confidence === best.applicability.confidence;

  return {
    selected: true,
    active: {
      adapter: best.adapter,
      applicability: best.applicability,
      rootPath: context.rootPath,
    },
    candidates: [best, ...rest],
    ambiguous,
    rejected,
  };
}
