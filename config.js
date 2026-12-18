/* ─────────────────────────────────────────────────────────────
   CONFIGURATION DU SALON EN LIGNE (Supabase Realtime)
   1. Créez un projet gratuit sur https://supabase.com
   2. Project Settings → API (ou « Data API ») : copiez
      - l'URL du projet          → SUPABASE_URL
      - la clé publique « anon »  → SUPABASE_ANON_KEY
      (la clé anon est prévue pour être publique ; ne mettez JAMAIS
       la clé « service_role » ici)
   Laissés vides, le jeu passe en « mode test local » : les joueurs
   doivent alors être des onglets du même navigateur.
   ───────────────────────────────────────────────────────────── */
window.CONFIG = {
  SUPABASE_URL: 'https://wpccxzbqoebwnsstasjw.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_ec9_mMEIJJ5CzmQvbltmTA_4IcJgrx9'
};
