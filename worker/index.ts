// The Cloudflare worker in front of the Suite. Everything is the built
// single-page app (static assets) except /api/*, which runs here:
//   /api/connect/forms/daily-generation   Diwakar Connect channel forms
//   /api/connect/forms/insolation
//   /api/recruitment/intake               CVs from the HR mailbox (Apps Script)
//   /api/files/*                          files in Cloudflare R2 (docs/R2_STORAGE.md)
// and the scheduled job that posts the all-sites daily report to Connect.
import { handleConnectForm, makeRpc, postDueReports, type ConnectEnv } from './connect/handler.ts';
import { handleRecruitment, type RecruitmentEnv } from './recruitment/intake.ts';
import { handleFiles, makeAccessCheck, type FilesEnv } from './files/handler.ts';

interface Env extends ConnectEnv, RecruitmentEnv, FilesEnv {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
}
interface ExecutionContext { waitUntil(promise: Promise<unknown>): void }

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/connect/forms/')) {
      return handleConnectForm(request, env, { rpc: makeRpc(env), fetch, waitUntil: (p) => ctx.waitUntil(p) });
    }
    if (pathname === '/api/recruitment/intake') {
      return handleRecruitment(request, env, { rpc: makeRpc(env) });
    }
    if (pathname.startsWith('/api/files/')) {
      return handleFiles(request, env, { access: makeAccessCheck(env) });
    }
    if (pathname.startsWith('/api/')) {
      return new Response(JSON.stringify({ ok: false, message: 'Not found.' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(_controller: unknown, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(postDueReports(env, { rpc: makeRpc(env), fetch, waitUntil: (p) => ctx.waitUntil(p) }));
  },
};
