import { fixLatexEscapes } from "../../supabase/functions/_shared/ai-json";
// Conversão dos campos que a IA devolve em JSON para texto legível.
// Os modelos pequenos às vezes devolvem um objeto ou uma lista onde se pedia texto
// (ex.: resposta_final = {"num_atomos_O": "18.066 \\times 10^{23}", "num_atomos_N": "…"}),
// ou até o JSON dentro de uma string. Antes isso aparecia ao aluno como JSON em bruto.

const PALAVRAS_PT: Record<string, string> = {
  num: "n.º de", numero: "número de", n: "n.º de", atomos: "átomos", atomo: "átomo", moleculas: "moléculas",
  molecula: "molécula", massa: "massa", volume: "volume", concentracao: "concentração", quantidade: "quantidade",
  velocidade: "velocidade", aceleracao: "aceleração", tempo: "tempo", distancia: "distância", energia: "energia",
  forca: "força", potencia: "potência", temperatura: "temperatura", pressao: "pressão", area: "área",
  solucao: "solução", solucoes: "soluções", raiz: "raiz", raizes: "raízes", resposta: "resposta", valor: "valor",
  inicial: "inicial", final: "final", total: "total", media: "média", densidade: "densidade", carga: "carga",
  corrente: "corrente", resistencia: "resistência", frequencia: "frequência", periodo: "período", angulo: "ângulo",
};

/** "num_atomos_O" -> "N.º de átomos de O"; "x1" -> "x1"; "massaTotal" -> "Massa total". */
export function rotuloDaChave(chave: string): string {
  const partes = chave
    .replace(/([a-zà-ÿ])([A-Z][a-z])/g, "$1_$2")
    .split(/[_\s-]+/)
    .filter(Boolean);
  if (partes.length === 1 && partes[0].length <= 3) return partes[0]; // x1, x2, a, b, c
  const out: string[] = [];
  partes.forEach((p, i) => {
    const pt = PALAVRAS_PT[p.toLowerCase()];
    const simbolo = /^[A-Z][a-z]?\d*$/.test(p) || /^[a-z]\d*$/.test(p); // O, N, Na, H2, x, v0
    if (simbolo && i > 0) out.push(/de$/.test(out[out.length - 1] ?? "") ? p : `de ${p}`);
    else out.push(pt ?? p.toLowerCase());
  });
  const s = out.join(" ").replace(/\bde de\b/g, "de");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Se a string for um objeto/lista em JSON, devolve-o já lido; senão, undefined. */
function jsonDentroDeString(s: string): unknown {
  const t = s.trim();
  if (!/^[{[][\s\S]*[}\]]$/.test(t)) return undefined;
  try {
    const lido = JSON.parse(t);
    // "[0, 5]" é um intervalo, não uma lista: só listas com textos ou objetos contam como JSON da IA
    if (Array.isArray(lido) && !lido.some((x) => typeof x === "string" || (x && typeof x === "object"))) return undefined;
    return lido;
  } catch {
    return undefined;
  }
}

/**
 * Qualquer valor devolvido pela IA -> texto para o MathText.
 * Objetos passam a uma linha por campo ("Rótulo: valor"); listas, a uma linha por elemento (ou separadas por vírgulas).
 */
export function paraTexto(valor: unknown, separadorLista = "\n"): string {
  if (valor == null) return "";
  if (typeof valor === "string") {
    const lido = jsonDentroDeString(valor);
    return lido === undefined ? valor : paraTexto(lido, separadorLista);
  }
  if (typeof valor === "number" || typeof valor === "boolean") return String(valor);
  if (Array.isArray(valor)) return valor.map((v) => paraTexto(v, ", ")).filter(Boolean).join(separadorLista);
  if (typeof valor === "object") {
    return Object.entries(valor as Record<string, unknown>)
      .map(([k, v]) => {
        const texto = paraTexto(v, ", ");
        return texto ? `${rotuloDaChave(k)}: ${texto}` : "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

export type ItemResposta = { rotulo?: string; valor: string; unidade?: string };

/**
 * Resposta final + unidade -> lista de respostas.
 * Normal: [{ valor: "4", unidade: "m/s²" }]. Com várias respostas em objeto, junta cada uma à sua unidade:
 * resposta {"num_atomos_O": "…", "num_atomos_N": "…"} + unidade {"num_atomos_O": "átomos", …}.
 */
export function itensDaResposta(resposta: unknown, unidade: unknown): ItemResposta[] {
  const lerObjeto = (v: unknown) => {
    const lido = typeof v === "string" ? jsonDentroDeString(v) : v;
    return lido && typeof lido === "object" && !Array.isArray(lido) ? (lido as Record<string, unknown>) : undefined;
  };
  const objResposta = lerObjeto(resposta);
  const objUnidade = lerObjeto(unidade);
  if (objResposta) {
    const unidadeComum = objUnidade ? undefined : paraTexto(unidade, ", ") || undefined;
    return Object.entries(objResposta)
      .map(([k, v]) => ({
        rotulo: rotuloDaChave(k),
        valor: paraTexto(v, ", "),
        unidade: (objUnidade ? paraTexto(objUnidade[k], ", ") : unidadeComum) || undefined,
      }))
      .filter((i) => i.valor);
  }
  const listaResposta = typeof resposta === "string" ? jsonDentroDeString(resposta) : resposta;
  if (Array.isArray(listaResposta)) {
    const listaUnidade = Array.isArray(unidade) ? unidade : undefined;
    const unidadeComum = listaUnidade ? undefined : paraTexto(unidade, ", ") || undefined;
    return listaResposta
      .map((v, i) => ({ valor: paraTexto(v, ", "), unidade: (listaUnidade ? paraTexto(listaUnidade[i], ", ") : unidadeComum) || undefined }))
      .filter((i) => i.valor);
  }
  const valor = paraTexto(resposta);
  if (!valor) return [];
  const textoUnidade = objUnidade ? Object.values(objUnidade).map((u) => paraTexto(u, ", ")).filter(Boolean)[0] : paraTexto(unidade, ", ");
  return [{ valor, unidade: textoUnidade || undefined }];
}

// ---------- respostas em JSON que o servidor não conseguiu ler ----------


/**
 * Tenta ler o JSON de uma resposta que veio em "raw" (o servidor não a conseguiu ler).
 * 1) barras de LaTeX por escapar; 2) resposta cortada a meio (limite de tokens ou ciclo):
 *    fica-se com os elementos completos que chegaram e fecham-se as chavetas/parênteses retos.
 * Devolve { dados, cortada } ou null.
 */
export function recuperarJson(raw: unknown): { dados: Record<string, unknown>; cortada: boolean } | null {
  if (typeof raw !== "string") return null;
  let s = fixLatexEscapes(raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim());
  if (s.startsWith("[")) s = `{"passos": ${s}}`; // veio só a lista de passos
  const ini = s.indexOf("{");
  if (ini < 0) return null;
  const objeto = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  try {
    const fim = s.lastIndexOf("}");
    const d = objeto(JSON.parse(s.slice(ini, fim + 1)));
    if (d) return { dados: d, cortada: false };
  } catch { /* cortada: tenta abaixo */ }
  // percorre o texto e guarda o último ponto seguro: logo a seguir a um elemento completo de uma lista
  const pilha: string[] = [];
  let emTexto = false, escape = false, corte = -1, pilhaNoCorte: string[] = [];
  for (let i = ini; i < s.length; i++) {
    const c = s[i];
    if (emTexto) {
      if (escape) escape = false;
      else if (c === "\\") escape = true;
      else if (c === '"') emTexto = false;
      continue;
    }
    if (c === '"') emTexto = true;
    else if (c === "{" || c === "[") pilha.push(c);
    else if (c === "}" || c === "]") {
      pilha.pop();
      if (pilha[pilha.length - 1] === "[" && pilha.length >= 2) { corte = i; pilhaNoCorte = [...pilha]; }
      if (pilha.length === 0) break;
    }
  }
  if (corte < 0) return null;
  const fecho = pilhaNoCorte.reverse().map((c) => (c === "{" ? "}" : "]")).join("");
  try {
    const d = objeto(JSON.parse(s.slice(ini, corte + 1) + fecho));
    return d ? { dados: d, cortada: true } : null;
  } catch {
    return null;
  }
}
