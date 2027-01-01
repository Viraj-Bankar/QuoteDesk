-- Separate from any previous SMS setup. No account is approved by default.
CREATE TABLE IF NOT EXISTS public.approved_mobiles (
  user_id TEXT PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  phone TEXT NOT NULL UNIQUE CHECK (phone ~ '^[+]91[6-9][0-9]{9}$'),
  approved_by TEXT NOT NULL REFERENCES public.users(id),
  approved_at TEXT NOT NULL,
  temporary_until TEXT
);
ALTER TABLE public.approved_mobiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.approved_mobiles FROM PUBLIC;
INSERT INTO public.schema_migrations (version) VALUES (330) ON CONFLICT (version) DO NOTHING;
