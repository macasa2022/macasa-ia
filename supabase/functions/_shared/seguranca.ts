// Regras de segurança partilhadas pelas Edge Functions (sem dependências de Deno nas funções puras,
// para poderem ser testadas com o vitest em src/test/seguranca-funcoes.test.ts).

// ---------------------------------------------------------------------------
// CORS: em produção, CORS_ORIGIN (ex.: https://macasa.pt) é a única origem aceite.
// Sem CORS_ORIGIN (desenvolvimento: localhost e 127.0.0.1) fica "*", como antes.
// SITE_URL é o endereço do site, usado para links de regresso (ex.: portal do Stripe).
// ---------------------------------------------------------------------------
const env = (k: string): string | undefined => {
  // deno-lint-ignore no-explicit-any
  const d = (globalThis as any).Deno;
  return d?.env?.get?.(k) ?? undefined;
};

export const SITE_URL = (env("SITE_URL") || "").replace(/\/+$/, "");
export const ORIGEM_PERMITIDA = (env("CORS_ORIGIN") || "").replace(/\/+$/, "") || "*";

// ---------------------------------------------------------------------------
// Quem está a chamar: o próprio servidor (service role) ou um utilizador.
// As chaves novas do Supabase (sb_secret_…) não são JWT, por isso compara-se também com a chave.
// ---------------------------------------------------------------------------
function iguaisTempoConstante(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export function eChamadaDoServidor(authHeader: string | null, chaveServico = env("SUPABASE_SERVICE_ROLE_KEY") || ""): boolean {
  if (!authHeader?.startsWith("Bearer ")) return false;
  const token = authHeader.slice(7).trim();
  // Só a chave configurada conta: o papel escrito dentro de um JWT não chega (a assinatura não é verificada aqui).
  return iguaisTempoConstante(token, chaveServico);
}

// ---------------------------------------------------------------------------
// Emails transacionais: quem pode enviar o quê, e para quem.
// ---------------------------------------------------------------------------
export type PoliticaEmail =
  | { permitido: false; status: number; motivo: string }
  | { permitido: true; destinatario: string | null };

/** Templates que um aluno com sessão pode pedir (sempre para o próprio email). */
const TEMPLATES_DO_ALUNO_PARA_SI = new Set(["school-request-confirmation", "subject-change-submitted"]);
/** Templates com destinatário fixo (o administrador) que um aluno com sessão pode disparar. */
const TEMPLATES_DO_ALUNO_PARA_ADMIN = new Set(["school-request-notification"]);

export function politicaEmail(opts: {
  servidor: boolean;
  emailUtilizador: string | null;   // null = sem sessão de utilizador
  template: string;
  destinatarioFixo?: string | null; // template.to
  destinatarioPedido?: string | null;
}): PoliticaEmail {
  const { servidor, emailUtilizador, template, destinatarioFixo, destinatarioPedido } = opts;
  if (servidor) return { permitido: true, destinatario: destinatarioFixo || destinatarioPedido || null };
  if (!emailUtilizador) return { permitido: false, status: 401, motivo: "Sessão necessária" };
  if (TEMPLATES_DO_ALUNO_PARA_SI.has(template)) return { permitido: true, destinatario: emailUtilizador };
  if (TEMPLATES_DO_ALUNO_PARA_ADMIN.has(template) && destinatarioFixo) return { permitido: true, destinatario: destinatarioFixo };
  return { permitido: false, status: 403, motivo: "Este email só pode ser enviado pelo servidor" };
}

/** Limita o tamanho dos dados do template (evita emails gigantes ou abuso de conteúdo). */
export function limparDadosTemplate(dados: unknown, maxTexto = 500, maxCampos = 20): Record<string, unknown> {
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(dados as Record<string, unknown>).slice(0, maxCampos)) {
    if (typeof v === "string") out[k] = v.slice(0, maxTexto);
    else if (typeof v === "number" || typeof v === "boolean" || v == null) out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pedidos à IA: tamanhos máximos e só mensagens de aluno/assistente vindas do browser.
// ---------------------------------------------------------------------------
export const LIMITES_IA = {
  mensagens: 20,          // últimas N mensagens do Tutor
  textoMensagem: 4000,    // caracteres por mensagem
  totalMensagens: 400_000, // bytes do histórico todo
  exercicio: 6000,        // caracteres do enunciado
  imagemBytes: 4 * 1024 * 1024, // imagem (depois de descodificada)
};

export type MensagemChat = { role: "user" | "assistant"; content: string };

export type ResultadoValidacao<T> = { ok: true; valor: T } | { ok: false; status: number; erro: string };

/** Mensagens do Tutor vindas do browser: só "user"/"assistant", texto, tamanhos limitados. */
export function validarMensagens(msgs: unknown): ResultadoValidacao<MensagemChat[]> {
  if (msgs == null) return { ok: true, valor: [] };
  if (!Array.isArray(msgs)) return { ok: false, status: 400, erro: "Formato de mensagens inválido." };
  msgs = msgs.slice(-LIMITES_IA.mensagens); // só as últimas mensagens vão para a IA
  let total = 0;
  for (const m of msgs as unknown[]) total += typeof (m as { content?: unknown })?.content === "string" ? ((m as { content: string }).content.length) : 0;
  if (total > LIMITES_IA.totalMensagens) return { ok: false, status: 413, erro: "A conversa é demasiado longa. Começa uma nova conversa." };
  const limpas: MensagemChat[] = [];
  const lista = msgs as unknown[];
  for (let i = 0; i < lista.length; i++) {
    const m = lista[i];
    if (!m || typeof m !== "object") continue;
    const role = (m as { role?: unknown }).role;
    const content = (m as { content?: unknown }).content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") continue; // "system" e outros: descartados
    if (content.length > LIMITES_IA.textoMensagem) {
      // só a mensagem nova do aluno é recusada; mensagens antigas longas são encurtadas
      if (role === "user" && i === lista.length - 1) return { ok: false, status: 413, erro: `A mensagem é demasiado longa (máximo ${LIMITES_IA.textoMensagem} caracteres).` };
      limpas.push({ role, content: content.slice(0, LIMITES_IA.textoMensagem) });
      continue;
    }
    limpas.push({ role, content });
  }
  return { ok: true, valor: limpas };
}

/** Imagem do exercício: só data:image/…;base64 e até 4 MB. */
export function validarImagem(img: unknown): ResultadoValidacao<string | null> {
  if (img == null || img === "") return { ok: true, valor: null };
  if (typeof img !== "string") return { ok: false, status: 400, erro: "Imagem inválida." };
  const m = /^data:image\/(png|jpe?g|webp|gif|heic|heif);base64,([A-Za-z0-9+/=\s]+)$/i.exec(img);
  if (!m) return { ok: false, status: 400, erro: "A imagem tem de ser PNG, JPEG, WEBP ou GIF." };
  const bytes = Math.floor((m[2].replace(/\s/g, "").length * 3) / 4);
  if (bytes > LIMITES_IA.imagemBytes) return { ok: false, status: 413, erro: "A imagem é demasiado grande (máximo 4 MB)." };
  return { ok: true, valor: img };
}

export function validarExercicio(t: unknown): ResultadoValidacao<string> {
  if (t == null) return { ok: true, valor: "" };
  if (typeof t !== "string") return { ok: false, status: 400, erro: "Enunciado inválido." };
  if (t.length > LIMITES_IA.exercicio) return { ok: false, status: 413, erro: `O enunciado é demasiado longo (máximo ${LIMITES_IA.exercicio} caracteres).` };
  return { ok: true, valor: t };
}

// ---------------------------------------------------------------------------
// Erros: detalhe só no log do servidor; o cliente recebe uma mensagem genérica.
// ---------------------------------------------------------------------------
export function respostaErroInterno(contexto: string, erro: unknown, cors: Record<string, string>, mensagem = "Ocorreu um erro. Tenta novamente.") {
  console.error(`[${contexto}]`, erro);
  return new Response(JSON.stringify({ error: mensagem }), { status: 500, headers: { ...cors, "Content-Type": "application/json" } });
}

// ---------------------------------------------------------------------------
// Limite de taxa (tabela rate_limits + função check_rate_limit, só service role).
// Bloqueia quando a verificação falha.
// ---------------------------------------------------------------------------
// deno-lint-ignore no-explicit-any
export async function dentroDoLimite(admin: any, chave: string, max: number, janelaSegundos: number): Promise<boolean> {
  try {
    const { data, error } = await admin.rpc("check_rate_limit", { _key: chave, _max: max, _window_seconds: janelaSegundos });
    if (error) {
      console.error("check_rate_limit falhou (pedido recusado). A migração 20261128170000_seguranca_golive foi aplicada?", error);
      return false;
    }
    return data === true;
  } catch (e) {
    console.error("check_rate_limit falhou (pedido recusado):", e);
    return false;
  }
}

/** Código numérico de 6 dígitos com gerador criptográfico. */
export function codigoSeisDigitos(): string {
  const a = new Uint32Array(1);
  let n: number;
  do { crypto.getRandomValues(a); n = a[0]; } while (n >= 4_294_000_000); // evita enviesamento
  return String(100000 + (n % 900000));
}
