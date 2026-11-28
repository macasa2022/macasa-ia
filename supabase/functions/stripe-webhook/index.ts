// Webhook do Stripe: atualiza o Premium pago assim que o Stripe avisa (pagamento, cancelamento,
// fatura anulada…), em vez de esperar até 24 h pela próxima verificação.
//
// Segurança: só aceita pedidos com assinatura válida (STRIPE_WEBHOOK_SECRET, "whsec_…").
// Sem o segredo configurado, recusa tudo (503). verify_jwt = false (o Stripe não envia JWT).
//
// No painel do Stripe: Developers → Webhooks → Add endpoint
//   URL: https://<projeto>.supabase.co/functions/v1/stripe-webhook
//   Eventos: invoice.paid, invoice.payment_failed, invoice.voided, invoice.marked_uncollectible,
//            customer.subscription.created, customer.subscription.updated, customer.subscription.deleted
import Stripe from "https://esm.sh/stripe@18.5.0";
import { createClient } from "npm:@supabase/supabase-js@2.57.2";
import { getStripeKey } from "../_shared/stripe-config.ts";
import { getStripePremium } from "../_shared/stripe-premium.ts";

const EVENTOS = new Set([
  "invoice.paid", "invoice.payment_failed", "invoice.voided", "invoice.marked_uncollectible",
  "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted",
]);

const resposta = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return resposta({ error: "Método não permitido" }, 405);

  const stripeKey = getStripeKey();
  const segredo = Deno.env.get("STRIPE_WEBHOOK_SECRET")?.trim();
  if (!stripeKey || !segredo?.startsWith("whsec_")) {
    console.error("[stripe-webhook] STRIPE_SECRET_KEY ou STRIPE_WEBHOOK_SECRET em falta");
    return resposta({ error: "Webhook não configurado" }, 503);
  }

  const assinatura = req.headers.get("stripe-signature");
  if (!assinatura) return resposta({ error: "Assinatura em falta" }, 400);

  const stripe = new Stripe(stripeKey, { apiVersion: "2025-08-27.basil" });
  const corpo = await req.text();
  let evento: Stripe.Event;
  try {
    evento = await stripe.webhooks.constructEventAsync(corpo, assinatura, segredo, undefined, Stripe.createSubtleCryptoProvider());
  } catch (e) {
    console.warn("[stripe-webhook] assinatura inválida:", e instanceof Error ? e.message : e);
    return resposta({ error: "Assinatura inválida" }, 400);
  }

  if (!EVENTOS.has(evento.type)) return resposta({ received: true, ignored: evento.type });

  try {
    // deno-lint-ignore no-explicit-any
    const obj = evento.data.object as any;
    const customerId: string | null = typeof obj.customer === "string" ? obj.customer : obj.customer?.id ?? null;
    if (!customerId) return resposta({ received: true, ignored: "sem cliente" });

    const cliente = await stripe.customers.retrieve(customerId);
    if ((cliente as Stripe.DeletedCustomer).deleted) return resposta({ received: true, ignored: "cliente apagado" });
    const email = (cliente as Stripe.Customer).email;
    if (!email) return resposta({ received: true, ignored: "cliente sem email" });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false },
    });
    // O aluno é encontrado pelo email (o mesmo usado no checkout)
    const { data: perfil } = await admin.from("profiles").select("user_id").ilike("email", email.replace(/[\\%_]/g, (c) => `\\${c}`)).maybeSingle();
    if (!perfil?.user_id) return resposta({ received: true, ignored: "aluno não encontrado" });

    // Recalcula o estado a partir do Stripe (a fonte da verdade), em vez de confiar só no evento
    const estado = await getStripePremium(stripe, email);
    const { error } = await admin.from("stripe_premium_cache").upsert({
      user_id: perfil.user_id, premium: estado.premium, checked_at: new Date().toISOString(),
    });
    if (error) throw error;
    console.log(`[stripe-webhook] ${evento.type}: premium=${estado.premium} (${estado.state})`);
    return resposta({ received: true, premium: estado.premium });
  } catch (e) {
    // 500 faz o Stripe repetir o envio mais tarde
    console.error("[stripe-webhook] erro ao processar", evento.type, e);
    return resposta({ error: "Erro ao processar" }, 500);
  }
});
