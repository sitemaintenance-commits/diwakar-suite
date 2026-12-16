/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  /** 'r2' = files in Cloudflare R2 through the worker; else Supabase Storage. */
  readonly VITE_FILE_STORAGE?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
