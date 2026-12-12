import { AccountError, changePassword, checkFields, isDemoAccount, manageAccount, registerAccount } from './accounts.js';
import { createRecoveryCode, resetPassword } from './recovery.js';
import { accountsView, codeView, profileView, recoverView, registerView, type AccountRow } from './account-views.js';
import { endSession, type Session } from './auth.js';
import type { Database } from './database.js';
import { field, page, redirect, RequestError } from './http.js';
import type { SignedIn } from './views.js';

function failure(html: string, error: AccountError) {
  const response = page(html, error.status);
  if (error.retryAfter) response.headers.set('Retry-After', String(error.retryAfter));
  return response;
}

export async function registration(db: Database, request: Request, form?: FormData) {
  if (!form) return page(registerView());
  try {
    await registerAccount(db, request, form);
    return redirect('/?notice=requested');
  } catch (error) {
    if (!(error instanceof AccountError)) throw error;
    return failure(registerView(field(form, 'name').slice(0, 100), field(form, 'email').slice(0, 254), error.message), error);
  }
}

export async function recover(db: Database, request: Request, form?: FormData) {
  if (!form) return page(recoverView());
  try {
    await resetPassword(db, request, form);
    return redirect('/?notice=password');
  } catch (error) {
    if (!(error instanceof AccountError)) throw error;
    return failure(recoverView(field(form, 'email').slice(0, 254), error.message), error);
  }
}

export async function profile(db: Database, request: Request, session: Session, user: SignedIn, url: URL, form?: FormData) {
  const { id, tier } = session.user;
  let problem: AccountError | undefined;
  if (form) {
    try {
      if (url.pathname === '/account/password') {
        await changePassword(db, request, session, form);
        return redirect('/?notice=password', await endSession(db, request, session));
      }
      if (isDemoAccount(id)) throw new RequestError(403, 'Shared demo sessions are managed separately.');
      if (url.pathname === '/account/recovery') {
        return page(codeView(user, await createRecoveryCode(db, request, session, form)));
      }
      await db.prepare(`
        DELETE FROM sessions WHERE user_id = ?1 AND token_hash <> ?2
          AND EXISTS (SELECT 1 FROM sessions WHERE user_id = ?1 AND token_hash = ?2 AND expires_at > unixepoch())
      `).bind(id, session.tokenHash).run();
      return redirect('/account?notice=sessions');
    } catch (error) {
      if (!(error instanceof AccountError)) throw error;
      problem = error;
    }
  }
  const account = await db.prepare(`
    SELECT email, (SELECT count(*) FROM sessions WHERE user_id = users.id AND expires_at > unixepoch()) AS sessions
    FROM users WHERE id = ? AND status = 'active'
  `).bind(id).first<{ email: string; sessions: number }>();
  if (!account) return redirect('/');
  const notice = url.searchParams.get('notice') === 'sessions' ? 'Other sessions signed out.' : undefined;
  const html = profileView(user, { ...account, id, tier }, { notice: problem ? undefined : notice, error: problem?.message });
  return problem ? failure(html, problem) : page(html);
}

const messages: Record<string, string> = {
  approve: 'Account approved. The garage can now sign in at Bronze.',
  reject: 'Request removed. The garage can submit a new application.',
  suspend: 'Account suspended. All its sessions have ended.',
  restore: 'Access restored. The garage can sign in again.',
};
const accountsPerPage = 20;

export async function accountDirectory(db: Database, session: Session, url: URL, customerId?: string, form?: FormData) {
  if (session.user.role !== 'staff') throw new RequestError(403, 'Only staff can manage trade accounts.');
  const requested = url.searchParams.get('status') ?? '';
  const status = ['pending', 'active', 'suspended'].includes(requested) ? requested : '';
  const query = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  const requestedPage = Number(url.searchParams.get('page'));
  const target = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  let problem: AccountError | undefined;
  if (customerId && form) {
    const action = field(form, 'action');
    try {
      checkFields(form, ['csrf', 'action', 'version']);
      // Only suspension and restoration can cycle through the same status on one account.
      const version = action === 'suspend' || action === 'restore' ? field(form, 'version') : undefined;
      await manageAccount(db, session, customerId, action, version);
      const params = new URLSearchParams({ status, q: query, notice: action });
      if (target > 1) params.set('page', String(target));
      return redirect('/staff/accounts?' + params);
    } catch (error) {
      if (!(error instanceof AccountError)) throw error;
      problem = error;
    }
  }
  const scope = `FROM users WHERE role = 'trade'
      AND (?1 = '' OR status = ?1)
      AND (instr(lower(name), lower(?2)) OR instr(lower(email), lower(?2)))`;
  const count = await db.prepare(`SELECT count(*) AS total ${scope}`).bind(status, query).first<{ total: number }>();
  const pages = Math.max(1, Math.ceil((count?.total ?? 0) / accountsPerPage));
  const currentPage = Math.min(target, pages);
  const result = await db.prepare(`
    SELECT id, name, email, tier, status, status_version AS version ${scope}
    ORDER BY status = 'pending' DESC, name COLLATE NOCASE, id
    LIMIT ?3 OFFSET ?4
  `).bind(status, query, accountsPerPage, (currentPage - 1) * accountsPerPage).all<AccountRow>();
  const code = url.searchParams.get('notice') ?? '';
  const html = accountsView({ name: session.user.name, csrf: session.csrf, current: '/staff/accounts' }, {
    accounts: result.results, status, query, currentPage, pages, error: problem?.message,
    notice: !problem && Object.hasOwn(messages, code) ? messages[code] : undefined,
  });
  return problem ? failure(html, problem) : page(html);
}
