/**
 * Verificação da escrita das respostas da IA — um só comando, sobre TODAS as respostas guardadas.
 *
 *   npm run verificar:formulas                         → lê a base de dados local (Supabase a correr)
 *   npm run verificar:formulas -- --ficheiro dados.json → lê uma lista de textos/resultados em JSON
 *
 * Passa cada resposta guardada (exercise_attempts.result e chat_messages.content) pelo mesmo código
 * que o ecrã usa (partesMathText e itensDaResposta) e procura o que um aluno não deve ver:
 * fórmulas a vermelho, $ ou comandos LaTeX à vista, JSON em bruto, operações por extenso dentro das
 * fórmulas e fórmulas que só puderam ser mostradas como texto simples.
 * Termina com código 1 se encontrar algum problema (útil antes de um commit).
 */
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { partesMathText } from "../src/lib/math-text.ts";
import { itensDaResposta, recuperarJson } from "../src/lib/texto-ia.ts";

type Problema = { categoria: string; exemplo: string };

const tirarTags = (html: string) => html.replace(/<annotation[\s\S]*?<\/annotation>/g, "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&");
const recorte = (s: string, i: number) => s.slice(Math.max(0, i - 40), i + 40).replace(/\s+/g, " ");

/** Verifica um valor tal como o ecrã o mostra. */
function verificar(valor: unknown): Problema[] {
  const out: Problema[] = [];
  const partes = partesMathText(valor);
  const texto = partes.filter((p) => p.kind === "text").map((p) => (p as { value: string }).value).join("");
  const html = partes.filter((p) => p.kind === "math").map((p) => (p as { html: string }).html).join(" ");
  const formulas = tirarTags(html);
  const add = (categoria: string, s: string, re: RegExp) => {
    const m = re.exec(s);
    if (m) out.push({ categoria, exemplo: recorte(s, m.index) });
  };
  if (/katex-error|#cc0000/.test(html)) out.push({ categoria: "fórmula a vermelho", exemplo: formulas.slice(0, 80) });
  if (/class="font-mono"/.test(html)) out.push({ categoria: "fórmula mostrada como texto simples", exemplo: (typeof valor === "string" ? valor : JSON.stringify(valor)).slice(0, 80) });
  add("$ à vista", texto, /\$/);
  add("comando LaTeX à vista", texto, /\\[a-zA-Z]{2,}|\^\{|_\{|sqrt\(/);
  add("JSON em bruto", texto, /\[object Object\]|"\s*:\s*"|^\s*[{[]\s*"/);
  add("operação por extenso dentro de fórmula", formulas, /mais ou menos|raiz quadrada|raizquadrada|\bvezes\b|sqrt/);
  return out;
}

function percorrer(v: unknown, visitar: (x: unknown, chave?: string) => void, chave?: string) {
  visitar(v, chave);
  if (Array.isArray(v)) v.forEach((x) => percorrer(x, visitar));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) percorrer(x, visitar, k);
}

function lerDaBaseDeDados(): [string, string] {
  let env = "";
  try {
    env = execSync("npx supabase status -o env", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    console.error("Não consegui ler `npx supabase status`. O Supabase local está a correr (npx supabase start)?");
    process.exit(2);
  }
  const get = (k: string) => new RegExp(`^${k}="?([^"\\n]+)"?`, "m").exec(env)?.[1];
  const url = get("API_URL"), chave = get("SERVICE_ROLE_KEY") ?? get("SECRET_KEY");
  if (!url || !chave) { console.error("`npx supabase status -o env` não devolveu API_URL/SERVICE_ROLE_KEY."); process.exit(2); }
  return [url, chave];
}

async function carregar(): Promise<unknown[]> {
  const i = process.argv.indexOf("--ficheiro");
  if (i > 0) return JSON.parse(readFileSync(process.argv[i + 1], "utf8"));
  const [url, chave] = lerDaBaseDeDados();
  const h = { apikey: chave, Authorization: `Bearer ${chave}` };
  const ler = async (caminho: string) => {
    const r = await fetch(`${url}/rest/v1/${caminho}`, { headers: h });
    if (!r.ok) throw new Error(`${caminho}: HTTP ${r.status}`);
    return r.json() as Promise<Record<string, unknown>[]>;
  };
  const tentativas = await ler("exercise_attempts?select=result&order=created_at.desc&limit=5000");
  const mensagens = await ler("chat_messages?select=content&role=eq.assistant&order=created_at.desc&limit=5000");
  return [...tentativas.map((t) => t.result), ...mensagens.map((m) => m.content)];
}

const dados = await carregar();
const problemas = new Map<string, string[]>();
let verificados = 0;
const registar = (lista: Problema[]) => lista.forEach((p) => problemas.set(p.categoria, [...(problemas.get(p.categoria) ?? []), p.exemplo]));

let recuperadas = 0, incompletas = 0;
// Respostas que o servidor não conseguiu ler ({ raw: "…" }): o ecrã tenta recuperá-las (recuperarJson);
// as recuperadas são verificadas como as outras; as restantes mostram só um aviso ao aluno (não há código à vista).
function substituirRaw(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(substituirRaw);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.raw === "string") {
      const r = recuperarJson(o.raw);
      if (r) { recuperadas++; return substituirRaw(r.dados); }
      incompletas++;
      return {};
    }
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, substituirRaw(x)]));
  }
  return v;
}

for (const original of dados) {
  const item = substituirRaw(original);
  percorrer(item, (v, chave) => {
    // textos e objetos/listas "planos" (só com valores simples): é o que os cartões recebem num campo
    const plano = v && typeof v === "object" && Object.values(v as object).every((x) => x == null || typeof x !== "object");
    if (typeof v === "string" || (plano && chave)) {
      if (typeof v === "string" && !v.trim()) return;
      verificados++;
      registar(verificar(v));
    }
    // resposta final + unidade, como nos cartões "Verificação da Resposta" e "Resultado"
    if (v && typeof v === "object" && !Array.isArray(v) && "resposta_final" in (v as object)) {
      const o = v as Record<string, unknown>;
      for (const it of itensDaResposta(o.resposta_final, o.unidade)) {
        registar(verificar(it.valor));
        if (it.unidade) registar(verificar(it.unidade));
        if (it.rotulo && /[_{}"]/.test(it.rotulo)) registar([{ categoria: "rótulo de resposta estranho", exemplo: it.rotulo }]);
      }
    }
  });
}

console.log(`\nVerificação da escrita das respostas: ${dados.length} respostas, ${verificados} campos verificados.`);
if (recuperadas || incompletas)
  console.log(`Respostas que o servidor não conseguiu ler: ${recuperadas} recuperadas pelo ecrã (verificadas acima), ${incompletas} sem conteúdo aproveitável (o aluno vê só o aviso para tentar outra vez).`);
if (problemas.size === 0) {
  console.log("✔ Nenhum problema encontrado (0 a vermelho, 0 com $/LaTeX/JSON à vista, 0 operações por extenso nas fórmulas).\n");
  process.exit(0);
}
for (const [cat, ex] of problemas) {
  console.log(`\n✘ ${cat}: ${ex.length}`);
  for (const e of [...new Set(ex)].slice(0, 5)) console.log(`   … ${e}`);
}
console.log("\nEnvia este relatório ao Claude para corrigir estes casos de uma só vez.\n");
process.exit(1);
