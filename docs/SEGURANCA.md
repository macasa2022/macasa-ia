# Segurança — estado antes do go-live

Auditoria de 28 nov 2026 (AppSec + PRR). Este ficheiro diz o que já está resolvido no código
e o que falta fazer na infraestrutura de produção.

## Resolvido no código

| # | Problema | Correção | Onde |
|---|---|---|---|
| 1 | Emails oficiais enviados para qualquer endereço com a chave anónima | Sessão obrigatória; confirmações só para o próprio aluno; aprovação/rejeição só pelo servidor; 5 emails/hora | `send-transactional-email`, `_shared/seguranca.ts` |
| 2 | Tutor aceitava mensagens `system` e histórico sem limite | Só `user`/`assistant`, últimas 20 mensagens, 4000 caracteres cada | `mentor-ai`, `validarMensagens` |
| 3 | Limite gratuito ficava aberto se a base de dados falhasse | Recusa (503) quando não é possível confirmar o limite | `mentor-ai` |
| 4 | IA sem limite de taxa, tamanhos nem timeout | 120 chamadas/hora por conta (`check_rate_limit`), imagem até 4 MB, enunciado até 6000 caracteres, timeout de 300 s | `mentor-ai`, `_shared/ai.ts`, `anthropic.ts` |
| 6 | Dependências com 12 avisos altos | `npm audit fix` (fica 1: `zod`, só validação no browser; exige versão nova com alterações) | `package-lock.json` |
| 8 | `return_url` do portal Stripe vinha do pedido | Sempre `SITE_URL` | `customer-portal` |
| 9 | Preço de reserva podia cobrar o valor errado | Só com chaves de teste; com chave real exige `STRIPE_PREMIUM_PRICE_ID` | `create-checkout` |
| 10 | CORS `*` | `CORS_ORIGIN` em produção | todas as funções |
| 11 | Código de verificação com `Math.random()` | Gerador criptográfico | `send-verification-code` |
| 12 | Sem trilha das ações de admin | `admin_audit_log` (trigger; só admins leem; ninguém apaga pela API) | migração `20261128170000` |
| 13 | Premium pago só atualizava a cada 24 h | Webhook com assinatura verificada | `stripe-webhook` |
| 14 | Erros internos enviados ao browser | Mensagem genérica; detalhe só no log | funções de aluno |
| 15 | Imagem por URL externo (Anthropic) | Só `data:image/…;base64` | `anthropic.ts`, `validarImagem` |

Como confirmar: `npm test` e `npm run testar:seguranca` (Supabase local).

## Falta fazer (produção — em conjunto)

- [ ] **#5** Alojamento com HTTPS e cabeçalhos: HSTS, CSP (`script-src 'self'`), `X-Frame-Options: DENY`, `Referrer-Policy`.
- [ ] **#7** Projeto Supabase antigo da Lovable (URL no histórico git): desativar/apagar ou aplicar as migrações; confirmar que o repositório é privado.
- [ ] Variáveis de produção: `SITE_URL`, `CORS_ORIGIN`, `STRIPE_SECRET_KEY` (live), `STRIPE_PREMIUM_PRICE_ID`, `STRIPE_WEBHOOK_SECRET`, SMTP/Resend, IA.
- [ ] Webhook no painel do Stripe → `…/functions/v1/stripe-webhook` (eventos listados no topo da função).
- [ ] Auth de produção: confirmação de email, proteção contra passwords comprometidas, captcha no registo, `site_url` e redirecionamentos com o domínio real.
- [ ] Backups diários + ensaio de restauro.
- [ ] Observabilidade: logs, alertas de 5xx e de latência da IA.
- [ ] Rodar as chaves usadas em desenvolvimento antes de abrir ao público.
- [ ] Política de privacidade e apagamento de conta (alunos menores, RGPD).

## Em caso de abuso

- Emails: desativar `send-transactional-email` (deploy de uma versão que devolve 503) e ver `email_send_log`.
- IA: baixar `IA_PEDIDOS_POR_HORA` e suspender contas em `account_suspensions`.
- Chave comprometida: rodar chaves Supabase/Stripe/Anthropic e terminar sessões (`auth.sessions`).
