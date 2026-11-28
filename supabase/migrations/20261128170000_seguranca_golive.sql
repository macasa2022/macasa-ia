-- ============================================================
-- Segurança antes do go-live (auditoria de 28 nov 2026)
--  1) Limite de taxa genérico (IA por conta, emails por conta) — só o servidor o usa.
--  2) Trilha de auditoria das ações de administração (quem, o quê, quando).
-- ============================================================

-- ------------------------------------------------------------
-- 1) LIMITE DE TAXA (janela fixa por chave, atómico)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rate_limits (
  key          text PRIMARY KEY,
  window_start timestamptz NOT NULL DEFAULT now(),
  count        int NOT NULL DEFAULT 0
);
ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;      -- sem políticas: nenhum acesso para alunos
REVOKE ALL ON public.rate_limits FROM anon, authenticated;
GRANT ALL ON public.rate_limits TO service_role;

-- Devolve true se o pedido ainda cabe no limite (e conta-o); false se o limite foi atingido.
CREATE OR REPLACE FUNCTION public.check_rate_limit(_key text, _max int, _window_seconds int)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r public.rate_limits%ROWTYPE;
  agora timestamptz := now();
BEGIN
  IF _key IS NULL OR _max IS NULL OR _max < 1 OR _window_seconds IS NULL OR _window_seconds < 1 THEN
    RETURN false;
  END IF;
  INSERT INTO public.rate_limits AS rl (key, window_start, count)
  VALUES (_key, agora, 0)
  ON CONFLICT (key) DO NOTHING;
  SELECT * INTO r FROM public.rate_limits WHERE key = _key FOR UPDATE;
  IF r.window_start <= agora - make_interval(secs => _window_seconds) THEN
    UPDATE public.rate_limits SET window_start = agora, count = 1 WHERE key = _key;
    RETURN true;
  END IF;
  IF r.count >= _max THEN
    RETURN false;
  END IF;
  UPDATE public.rate_limits SET count = r.count + 1 WHERE key = _key;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.check_rate_limit(text, int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(text, int, int) TO service_role;

-- ------------------------------------------------------------
-- 2) TRILHA DE AUDITORIA DAS AÇÕES DE ADMINISTRAÇÃO
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_audit_log (
  id         bigserial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  actor_id   uuid,                 -- quem fez (auth.uid()); NULL = servidor (service role)
  actor_role text,                 -- authenticated | service_role
  table_name text NOT NULL,
  operation  text NOT NULL,        -- INSERT | UPDATE | DELETE
  target_user_id uuid,             -- aluno afetado, quando a tabela tem user_id
  old_data   jsonb,
  new_data   jsonb
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_log_created ON public.admin_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_log_target ON public.admin_audit_log (target_user_id, created_at DESC);
ALTER TABLE public.admin_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_audit_log FROM anon, authenticated;
GRANT SELECT ON public.admin_audit_log TO authenticated;      -- filtrado pela política abaixo (só admins)
GRANT ALL ON public.admin_audit_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.admin_audit_log_id_seq TO service_role;
DROP POLICY IF EXISTS "Admins view audit log" ON public.admin_audit_log;
CREATE POLICY "Admins view audit log" ON public.admin_audit_log
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));
-- Sem políticas de INSERT/UPDATE/DELETE: só o trigger (SECURITY DEFINER) escreve, e ninguém apaga pela API.

CREATE OR REPLACE FUNCTION public.log_admin_action()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  novo jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  velho jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  alvo uuid := COALESCE((novo ->> 'user_id')::uuid, (velho ->> 'user_id')::uuid);
BEGIN
  -- Perfis e pedidos de disciplina: só interessa quando é outra pessoa (admin) a mexer no registo do aluno
  IF TG_TABLE_NAME IN ('profiles', 'subject_change_requests')
     AND auth.uid() IS NOT NULL AND auth.uid() = alvo THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  INSERT INTO public.admin_audit_log (actor_id, actor_role, table_name, operation, target_user_id, old_data, new_data)
  VALUES (auth.uid(), auth.role(), TG_TABLE_NAME, TG_OP, alvo, velho, novo);
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION public.log_admin_action() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['user_roles', 'manual_premium_members', 'account_suspensions',
                           'school_premium_members', 'school_clients', 'subject_change_requests', 'profiles']
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS audit_admin_action ON public.%I', t);
      IF t IN ('profiles', 'subject_change_requests') THEN
        EXECUTE format('CREATE TRIGGER audit_admin_action AFTER UPDATE OR DELETE ON public.%I
                        FOR EACH ROW EXECUTE FUNCTION public.log_admin_action()', t);
      ELSE
        EXECUTE format('CREATE TRIGGER audit_admin_action AFTER INSERT OR UPDATE OR DELETE ON public.%I
                        FOR EACH ROW EXECUTE FUNCTION public.log_admin_action()', t);
      END IF;
    END IF;
  END LOOP;
END $$;
