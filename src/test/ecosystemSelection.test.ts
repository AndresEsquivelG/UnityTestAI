import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chooseEcosystem, ecosystemOptions, selectEcosystem } from "../core/adapters";
import type { DetectionContext } from "../core/contracts";
import { applicable, createStubAdapter } from "./support/stubAdapter";

const CONTEXT: DetectionContext = { rootPath: "/proyecto" };

describe("selección del ecosistema", () => {
  it("elige la candidata de mayor confianza", async () => {
    const flojo = createStubAdapter({ id: "flojo", detect: applicable(0.4) });
    const seguro = createStubAdapter({ id: "seguro", detect: applicable(0.9, ["marcador"]) });

    const selection = await selectEcosystem([flojo, seguro], CONTEXT);

    assert.ok(selection.selected);
    assert.equal(selection.active.adapter.descriptor.id, "seguro");
    assert.equal(selection.ambiguous, false);
    assert.deepEqual(
      selection.candidates.map((candidate) => candidate.adapter.descriptor.id),
      ["seguro", "flojo"]
    );
  });

  it("a igual confianza gana el registrado primero, y lo señala como ambiguo", async () => {
    const primero = createStubAdapter({ id: "primero", detect: applicable(0.6) });
    const segundo = createStubAdapter({ id: "segundo", detect: applicable(0.6) });

    const selection = await selectEcosystem([primero, segundo], CONTEXT);

    assert.ok(selection.selected);
    assert.equal(selection.active.adapter.descriptor.id, "primero");
    assert.equal(selection.ambiguous, true);
  });

  it("conserva la raíz con la que se detectó, para pasarla a OP-04", async () => {
    const adapter = createStubAdapter({ id: "unico", detect: applicable(0.5) });

    const selection = await selectEcosystem([adapter], { rootPath: "/otro/sitio" });

    assert.ok(selection.selected);
    assert.equal(selection.active.rootPath, "/otro/sitio");
  });

  it("no elige nada cuando ningún adaptador reclama el proyecto", async () => {
    const ajeno = createStubAdapter({ id: "ajeno" });

    const selection = await selectEcosystem([ajeno], CONTEXT);

    if (selection.selected) {
      assert.fail("no debería haber elegido un ecosistema");
    }
    assert.deepEqual(
      selection.rejected.map((entry) => entry.adapter.descriptor.id),
      ["ajeno"]
    );
  });

  it("no elige nada cuando no hay adaptadores registrados", async () => {
    const selection = await selectEcosystem([], CONTEXT);

    if (selection.selected) {
      assert.fail("no debería haber elegido un ecosistema");
    }
    assert.deepEqual(selection.rejected, []);
  });

  it("descarta al adaptador que lanza sin perder a los demás", async () => {
    const roto = createStubAdapter({ id: "roto", detect: new Error("disco ilegible") });
    const sano = createStubAdapter({ id: "sano", detect: applicable(0.7) });

    const selection = await selectEcosystem([roto, sano], CONTEXT);

    assert.ok(selection.selected);
    assert.equal(selection.active.adapter.descriptor.id, "sano");
    assert.deepEqual(
      selection.rejected.map((entry) => ({
        id: entry.adapter.descriptor.id,
        error: entry.error,
      })),
      [{ id: "roto", error: "disco ilegible" }]
    );
  });

  describe("elección manual entre las candidatas", () => {
    const propuesto = createStubAdapter({ id: "propuesto", detect: applicable(0.9) });
    const otro = createStubAdapter({ id: "otro", detect: applicable(0.4, ["script suelto"]) });
    const ajeno = createStubAdapter({ id: "ajeno" });

    it("sustituye lo propuesto por otra candidata, con su evidencia y la misma raíz", async () => {
      const selection = await selectEcosystem([propuesto, otro, ajeno], CONTEXT);
      assert.ok(selection.selected);

      const chosen = chooseEcosystem(selection.candidates, "otro", selection.active.rootPath);

      assert.equal(chosen?.adapter.descriptor.id, "otro");
      assert.deepEqual(chosen?.applicability.evidence, ["script suelto"]);
      assert.equal(chosen?.rootPath, "/proyecto");
    });

    it("no acepta a un adaptador que no reclamó el proyecto", async () => {
      const selection = await selectEcosystem([propuesto, otro, ajeno], CONTEXT);
      assert.ok(selection.selected);

      assert.equal(chooseEcosystem(selection.candidates, "ajeno", "/proyecto"), undefined);
      assert.equal(chooseEcosystem(selection.candidates, "inventado", "/proyecto"), undefined);
    });

    it("sin elección guardada no cambia nada", async () => {
      const selection = await selectEcosystem([propuesto, otro], CONTEXT);
      assert.ok(selection.selected);

      assert.equal(chooseEcosystem(selection.candidates, undefined, "/proyecto"), undefined);
    });
  });

  describe("lo que ofrece el menú del panel", () => {
    const seguro = createStubAdapter({ id: "seguro", detect: applicable(0.9) });
    const flojo = createStubAdapter({ id: "flojo", detect: applicable(0.4) });
    const ajeno = createStubAdapter({ id: "ajeno" });
    const casi = createStubAdapter({
      id: "casi",
      detect: { applicable: false, confidence: 0, evidence: ["la carpeta, sin el manifiesto"] },
    });
    const roto = createStubAdapter({ id: "roto", detect: new Error("disco ilegible") });

    const opciones = async (...adapters: Parameters<typeof selectEcosystem>[0]) => {
      const selection = await selectEcosystem(adapters, CONTEXT);
      assert.ok(selection.selected);
      return ecosystemOptions(selection);
    };

    it("lista todos los adaptadores: primero los que reclamaron el proyecto, por confianza", async () => {
      const options = await opciones(ajeno, flojo, seguro);

      assert.deepEqual(
        options.map((option) => option.adapter.descriptor.id),
        ["seguro", "flojo", "ajeno"]
      );
      assert.deepEqual(
        options.map((option) => option.applicability.applicable),
        [true, true, false]
      );
    });

    it("conserva la evidencia de quien no lo reclamó", async () => {
      const options = await opciones(seguro, casi);

      assert.deepEqual(options[1].applicability, {
        applicable: false,
        confidence: 0,
        evidence: ["la carpeta, sin el manifiesto"],
      });
    });

    it("deja fuera al adaptador cuya detección lanzó", async () => {
      const options = await opciones(roto, seguro);
      assert.deepEqual(options.map((option) => option.adapter.descriptor.id), ["seguro"]);
    });

    it("deja elegir a mano uno que no reclamó el proyecto, sin darlo por detectado", async () => {
      const chosen = chooseEcosystem(await opciones(seguro, ajeno), "ajeno", "/proyecto");

      assert.equal(chosen?.adapter.descriptor.id, "ajeno");
      assert.equal(chosen?.applicability.applicable, false);
      assert.equal(chosen?.rootPath, "/proyecto");
    });

    it("no ofrece un adaptador que no está registrado", async () => {
      assert.equal(chooseEcosystem(await opciones(seguro, ajeno), "inventado", "/proyecto"), undefined);
    });
  });

  it("conserva la evidencia de quien se declaró no aplicable", async () => {
    const casi = createStubAdapter({
      id: "casi",
      detect: {
        applicable: false,
        confidence: 0,
        evidence: ["encontró la carpeta pero no el manifiesto"],
      },
    });

    const selection = await selectEcosystem([casi], CONTEXT);

    if (selection.selected) {
      assert.fail("no debería haber elegido un ecosistema");
    }
    assert.deepEqual(selection.rejected[0].evidence, [
      "encontró la carpeta pero no el manifiesto",
    ]);
  });
});
