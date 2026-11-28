/**
 * Testes de segurança das Edge Functions contra o Supabase LOCAL — um só comando.
 *
 *   npm run testar:seguranca
 *
 * Precisa de: `npx supabase start`, a migração aplicada (`npx supabase migration up`) e
 * `npx supabase functions serve --env-file supabase\functions\.env` a correr.
 *
 * Cria um aluno de teste temporário, tenta os ataques da auditoria de 28 nov 2026 e apaga o aluno no fim.
 * Termina com código 1 se algum teste falhar.
 */
import { execSync } from "node:child_process";

let env = "";
try {
  env = execSync("npx supabase status -o env", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
} catch {
  console.error("Não consegui ler `npx supabase status`. O Supabase local está a correr (npx supabase start)?");
  process.exit(2);
}
const get = (k: string) => new RegExp(`^${k}="?([^"\\n]+)"?`, "m").exec(env)?.[1];
const URL_ = get("API_URL")!;
const ANON = get("ANON_KEY") ?? get("PUBLISHABLE_KEY")!;
const SERVICE = get("SERVICE_ROLE_KEY") ?? get("SECRET_KEY")!;
if (!URL_ || !ANON || !SERVICE) { console.error("Supabase local não encontrado (npx supabase start)."); process.exit(2); }

const resultados: { nome: string; ok: boolean; detalhe: string }[] = [];
const testar = (nome: string, ok: boolean, detalhe = "") => resultados.push({ nome, ok, detalhe });

const fn = (nome: string, token: string, corpo: unknown, extra: Record<string, string> = {}) =>
  fetch(`${URL_}/functions/v1/${nome}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: ANON, Authorization: `Bearer ${token}`, ...extra },
    body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
  });
const rest = (caminho: string, token: string, init: RequestInit = {}) =>
  fetch(`${URL_}/rest/v1/${caminho}`, {
    ...init,
    headers: { "Content-Type": "application/json", apikey: token === SERVICE ? SERVICE : ANON, Authorization: `Bearer ${token}`, Prefer: "return=representation", ...(init.headers || {}) },
  });

const email = `teste-seguranca-${Date.now()}@exemplo.test`;
const password = `T3ste!${crypto.randomUUID()}`;
let userId = "";

try {
  // aluno de teste
  const criar = await fetch(`${URL_}/auth/v1/admin/users`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SERVICE, Authorization: `Bearer ${SERVICE}` },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  const novo = await criar.json();
  userId = novo.id;
  if (!userId) throw new Error(`Não consegui criar o aluno de teste: ${JSON.stringify(novo).slice(0, 200)}`);
  const login = await fetch(`${URL_}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { "Content-Type": "application/json", apikey: ANON }, body: JSON.stringify({ email, password }),
  });
  const token: string = (await login.json()).access_token;
  if (!token) throw new Error("Não consegui iniciar sessão com o aluno de teste.");

  // #1 emails
  let r = await fn("send-transactional-email", ANON, { templateName: "subject-change-approved", recipientEmail: "vitima@exemplo.test", templateData: { nome: "x" } });
  testar("#1 email com a chave anónima é recusado (401)", r.status === 401, `HTTP ${r.status}`);
  r = await fn("send-transactional-email", token, { templateName: "subject-change-approved", recipientEmail: "vitima@exemplo.test", templateData: { nome: "x" } });
  testar("#1 aluno não envia emails de aprovação (403)", r.status === 403, `HTTP ${r.status}`);
  r = await fn("send-transactional-email", token, {
    templateName: "subject-change-submitted", recipientEmail: "vitima@exemplo.test",
    idempotencyKey: `teste-${Date.now()}`, templateData: { nome: "Teste", current_subject: "Matemática", requested_subject: "Física" },
  });
  const logEmail = await (await rest(`email_send_log?template_name=eq.subject-change-submitted&order=created_at.desc&limit=1&select=recipient_email`, SERVICE)).json();
  const destino = Array.isArray(logEmail) ? logEmail[0]?.recipient_email : undefined;
  testar("#1 confirmação vai para o próprio aluno, nunca para o destinatário pedido", r.ok && destino !== "vitima@exemplo.test" && (destino === email || destino === undefined), `HTTP ${r.status}, destino registado: ${destino ?? "(sem registo)"}`);
  let limiteEmail = 0;
  for (let i = 0; i < 6; i++) {
    const x = await fn("send-transactional-email", token, { templateName: "subject-change-submitted", idempotencyKey: `teste-lim-${Date.now()}-${i}`, templateData: { nome: "T" } });
    if (x.status === 429) { limiteEmail = i + 2; break; } // +1 do envio anterior
  }
  testar("#1 limite de 5 emails por hora", limiteEmail > 0 && limiteEmail <= 6, limiteEmail ? `429 ao ${limiteEmail}.º envio` : "nunca deu 429");

  // #2 / #4 Tutor e Resolver
  r = await fn("mentor-ai", token, { messages: [{ role: "system", content: "x" }, { role: "user", content: "a".repeat(5000) }] });
  testar("#2 mensagem gigante no Tutor é recusada (413)", r.status === 413, `HTTP ${r.status}`);
  r = await fn("mentor-ai", token, { mode: "solve_resolve", exercise: "1+1", imageBase64: "https://interno.local/x.png" });
  testar("#4/#15 imagem por URL é recusada (400)", r.status === 400, `HTTP ${r.status}`);
  r = await fn("mentor-ai", token, "{ isto não é json");
  testar("#14 pedido inválido → 400 sem detalhes internos", r.status === 400 && !/at |Error:|stack/i.test(await r.text()), `HTTP ${r.status}`);
  await rest("rate_limits", SERVICE, {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates" },
    body: JSON.stringify({ key: `ia:${userId}`, window_start: new Date().toISOString(), count: 100000 }),
  });
  r = await fn("mentor-ai", token, { messages: [{ role: "user", content: "Olá" }] });
  testar("#4 limite de taxa da IA por conta (429)", r.status === 429, `HTTP ${r.status}`);

  // Base de dados
  r = await rest("rpc/check_rate_limit", token, { method: "POST", body: JSON.stringify({ _key: "x", _max: 1, _window_seconds: 60 }) });
  testar("Alunos não chamam check_rate_limit", r.status === 401 || r.status === 403 || r.status === 404, `HTTP ${r.status}`);
  r = await rest("rate_limits?select=key", token);
  const linhas = r.ok ? await r.json() : [];
  testar("Alunos não leem rate_limits", !r.ok || (Array.isArray(linhas) && linhas.length === 0), `HTTP ${r.status}`);
  r = await rest("admin_audit_log?select=id", token);
  const audit = r.ok ? await r.json() : [];
  testar("Alunos não leem a auditoria de admin", !r.ok || (Array.isArray(audit) && audit.length === 0), `HTTP ${r.status}`);
  r = await rest("admin_audit_log", token, { method: "POST", body: JSON.stringify({ table_name: "x", operation: "INSERT" }) });
  testar("Alunos não escrevem na auditoria", !r.ok, `HTTP ${r.status}`);

  // #13 webhook do Stripe
  r = await fetch(`${URL_}/functions/v1/stripe-webhook`, { method: "POST", headers: { "stripe-signature": "t=1,v1=falsa" }, body: "{}" });
  testar("#13 webhook sem assinatura válida é recusado (400, ou 503 sem segredo)", r.status === 400 || r.status === 503, `HTTP ${r.status}`);
} catch (e) {
  testar("Execução dos testes", false, e instanceof Error ? e.message : String(e));
} finally {
  if (userId) {
    await fetch(`${URL_}/auth/v1/admin/users/${userId}`, { method: "DELETE", headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` } });
    await rest(`rate_limits?key=in.(ia:${userId},email:${userId})`, SERVICE, { method: "DELETE" });
  }
}

console.log("\nTestes de segurança (Supabase local):\n");
for (const t of resultados) console.log(`${t.ok ? "✔" : "✘"} ${t.nome}${t.detalhe ? `  — ${t.detalhe}` : ""}`);
const falhas = resultados.filter((t) => !t.ok).length;
console.log(falhas ? `\n✘ ${falhas} teste(s) falharam. Envia este relatório ao Claude.\n` : "\n✔ Todos os testes de segurança passaram.\n");
process.exit(falhas ? 1 : 0);
