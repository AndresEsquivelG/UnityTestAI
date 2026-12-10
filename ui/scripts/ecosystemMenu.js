/**
 * @file ecosystemMenu.js
 * @description
 * Menú del adaptador, en la cabecera. Está siempre, con el que eligió la
 * extensión ya puesto, y deja cambiarlo por cualquiera de los registrados: se ve
 * y se usa como el menú de modelos, solo que se abre hacia abajo.
 */

/**
 * Lo que dice el menú al pasar el cursor. Los marcadores van para que una
 * detección equivocada se pueda diagnosticar.
 *
 * @param {object} ecosystem
 * @returns {string}
 */
function describe(ecosystem) {
  const evidence = (ecosystem.evidence ?? []).join(", ");
  const lines = [];

  if (ecosystem.detected === false) {
    lines.push("Elegido a mano: este adaptador no reconoció el proyecto.");
    if (evidence) lines.push(`Marcadores que sí encontró: ${evidence}`);
  } else {
    const confidence = Math.round((ecosystem.confidence ?? 0) * 100);
    lines.push(`Ecosistema detectado con ${confidence} % de confianza`);
    if (evidence) lines.push(`Marcadores: ${evidence}`);
  }
  lines.push(`Adaptador ${ecosystem.version}`);
  lines.push(
    ecosystem.locked
      ? "Se fijó al empezar a generar. Para cambiarlo, abrí otro panel."
      : "Se puede cambiar por otro desde este menú."
  );
  return lines.join("\n");
}

/** Qué tan seguro está cada adaptador de que el proyecto es suyo. */
function noteOf(choice) {
  return choice.detected === false ? "no detectado" : `${Math.round((choice.confidence ?? 0) * 100)} %`;
}

/**
 * Dibuja el menú con el adaptador activo. La extensión lo manda otra vez cada
 * vez que algo cambia —una elección, o el bloqueo al empezar a generar—, así
 * que se arma de nuevo en el mismo contenedor.
 *
 * @param {{ id: string, displayName: string, version: string, confidence?: number,
 *           evidence?: string[], detected?: boolean, locked?: boolean,
 *           choices?: { id: string, displayName: string, confidence?: number, detected?: boolean }[] }} ecosystem
 * @param {HTMLElement} container - Contenedor de la cabecera.
 * @param {(adapterId: string) => void} onChoose - Avisa qué adaptador se pidió. Quien
 *   decide si el cambio vale es la extensión, que responde con el que quedó.
 */
export function setEcosystemMenu(ecosystem, container, onChoose) {
  if (!container || !ecosystem) return;

  const locked = ecosystem.locked === true;
  const dropdown = document.createElement("div");
  dropdown.className = `dropdown dropdown--down${locked ? " dropdown--locked" : ""}`;

  const trigger = document.createElement("button");
  trigger.className = "dropbtn";
  trigger.id = "ecosystemBtn";
  trigger.textContent = ecosystem.displayName;
  trigger.title = describe(ecosystem);
  trigger.disabled = locked;
  if (ecosystem.detected === false) {
    const note = document.createElement("span");
    note.className = "dropbtn__note";
    note.textContent = "no detectado";
    trigger.appendChild(note);
  }

  const content = document.createElement("div");
  content.className = "dropdown-content";

  for (const choice of ecosystem.choices ?? []) {
    const active = choice.id === ecosystem.id;

    const item = document.createElement("a");
    item.className = `dropdown-item${active ? " dropdown-item--active" : ""}`;
    item.dataset.adapter = choice.id;

    const name = document.createElement("span");
    name.textContent = choice.displayName;
    const note = document.createElement("span");
    note.className = "dropdown-item__note";
    note.textContent = noteOf(choice);
    item.append(name, note);

    item.addEventListener("click", () => {
      // El menú se abre con el cursor encima: sin esto seguiría abierto después
      // de elegir, hasta que el cursor salga.
      container.classList.add("dropdown-suppressed");
      container.addEventListener(
        "mouseleave",
        () => container.classList.remove("dropdown-suppressed"),
        { once: true }
      );
      if (!active) onChoose(choice.id);
    });
    content.appendChild(item);
  }

  dropdown.append(trigger, content);
  container.replaceChildren(dropdown);
}
