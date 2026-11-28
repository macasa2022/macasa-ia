import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { itensDaResposta, paraTexto, rotuloDaChave } from "@/lib/texto-ia";
import ValidationSummaryCard from "@/components/solve/ValidationSummaryCard";
import ProfessorModeBlock from "@/components/solve/ProfessorModeBlock";
import { MathText } from "@/components/MathText";

// Caso real (exercício de química, gemma4:e2b): várias respostas num objeto, unidades noutro.
const RESPOSTA = { num_atomos_O: "18.066 \\times 10^{23}", num_atomos_N: "2.150 \\times 10^{24}" };
const UNIDADE = { num_atomos_O: "átomos", num_atomos_N: "átomos" };

const semJson = (c: HTMLElement) => {
  expect(c.textContent).not.toMatch(/[{}"]|\\\\|\\times|num_atomos|\[object/);
  expect(c.querySelector(".katex-error, [style*='#cc0000']")).toBeNull();
};

describe("rotuloDaChave", () => {
  it.each([
    ["num_atomos_O", "N.º de átomos de O"],
    ["num_atomos_N", "N.º de átomos de N"],
    ["massa_total", "Massa total"],
    ["x1", "x1"],
    ["velocidadeInicial", "Velocidade inicial"],
  ])("%s", (k, r) => expect(rotuloDaChave(k)).toBe(r));
});

describe("itensDaResposta", () => {
  it("objeto de respostas + objeto de unidades", () => {
    expect(itensDaResposta(RESPOSTA, UNIDADE)).toEqual([
      { rotulo: "N.º de átomos de O", valor: "18.066 \\times 10^{23}", unidade: "átomos" },
      { rotulo: "N.º de átomos de N", valor: "2.150 \\times 10^{24}", unidade: "átomos" },
    ]);
  });
  it("o mesmo, mas em JSON dentro de strings", () => {
    expect(itensDaResposta(JSON.stringify(RESPOSTA), JSON.stringify(UNIDADE))).toHaveLength(2);
  });
  it("resposta simples fica igual", () => {
    expect(itensDaResposta("4", "m/s²")).toEqual([{ valor: "4", unidade: "m/s²" }]);
    expect(itensDaResposta(12, undefined)).toEqual([{ valor: "12", unidade: undefined }]);
    expect(itensDaResposta(undefined, "m")).toEqual([]);
  });
  it("lista de respostas (ex.: duas raízes) com unidade comum", () => {
    expect(itensDaResposta(["x_1 = 0.2", "x_2 = -0.33"], "")).toEqual([{ valor: "x_1 = 0.2", unidade: undefined }, { valor: "x_2 = -0.33", unidade: undefined }]);
  });
});

describe("paraTexto", () => {
  it("objeto -> uma linha por campo; texto normal intacto", () => {
    expect(paraTexto({ a: 1, b_total: "2" })).toBe("a: 1\nB total: 2");
    expect(paraTexto("Texto {normal} com chavetas")).toBe("Texto {normal} com chavetas");
    expect(paraTexto("[0, 5]")).toBe("[0, 5]"); // intervalo
    expect(paraTexto("{x | x > 0}")).toBe("{x | x > 0}"); // conjunto
  });
});

describe("ecrã: resposta com várias partes", () => {
  it("Verificação da Resposta mostra cada resposta com rótulo e unidade, sem JSON", () => {
    const { container } = render(<ValidationSummaryCard data={{ resposta_final: RESPOSTA, unidade: UNIDADE, verificacao: "ok" }} />);
    semJson(container);
    expect(container.textContent).toContain("N.º de átomos de O");
    expect(container.textContent).toContain("N.º de átomos de N");
    expect(container.querySelectorAll(".katex").length).toBeGreaterThanOrEqual(2);
    expect(container.textContent).toContain("1023"); // 10^{23} formatado (texto do KaTeX)
  });
  it("também com JSON dentro de strings e barras duplicadas", () => {
    const dupla = JSON.stringify({ num_atomos_O: "18.066 \\\\times 10^{23}" });
    const { container } = render(<ValidationSummaryCard data={{ resposta_final: dupla, unidade: JSON.stringify(UNIDADE) }} />);
    semJson(container);
    expect(container.textContent).toContain("×");
  });
  it("Modo Professor (RESULTADO)", () => {
    const { container } = render(<ProfessorModeBlock data={{ resposta_final: RESPOSTA, unidade: UNIDADE }} />);
    semJson(container);
    expect(container.textContent).toContain("N.º de átomos de N");
  });
  it("resposta simples continua igual", () => {
    const { container } = render(<ValidationSummaryCard data={{ resposta_final: "$a = 4$", unidade: "m/s²" }} />);
    expect(container.textContent).toContain("(m/s²)");
  });
  it("MathText com objeto em qualquer campo não mostra JSON", () => {
    const { container } = render(<p><MathText text={RESPOSTA} /></p>);
    semJson(container);
  });
});

import { recuperarJson } from "@/lib/texto-ia";
describe("recuperarJson (respostas que o servidor não leu)", () => {
  const passo = (n: number) => `{"numero": ${n}, "titulo": "Passo ${n}", "calculo": "$\\Delta = 64$"}`;
  it("JSON completo com barras de LaTeX por escapar", () => {
    expect(recuperarJson(`{"passos": [${passo(1)}], "resposta_final": "$x = 1$"}`)).toMatchObject({ cortada: false, dados: { resposta_final: "$x = 1$" } });
  });
  it("cortado a meio: fica com os passos completos", () => {
    const r = recuperarJson(`{"passos": [${passo(1)}, ${passo(2)}, {"numero": 3, "titulo": "Ide`);
    expect(r?.cortada).toBe(true);
    expect((r?.dados.passos as unknown[]).length).toBe(2);
  });
  it("só a lista de passos", () => {
    expect((recuperarJson(`[${passo(1)}]`)?.dados.passos as unknown[]).length).toBe(1);
  });
  it("sem nada aproveitável", () => {
    expect(recuperarJson(`{"passos": [ {"numero": 1, "tit`)).toBeNull();
    expect(recuperarJson("texto normal")).toBeNull();
  });
});
