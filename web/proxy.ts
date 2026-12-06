import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';

/**
 * Runs before every page request:
 *  1. Refreshes the Supabase session cookie (Server Components cannot write cookies).
 *  2. Sends signed-out visitors of private pages to /login (keeping ?invite=), and signed-in
 *     visitors of /login and /register to the app.
 * Pages re-check the session themselves; this only avoids rendering a page just to redirect.
 * Public on purpose: /guest/<token> (guest passes, no account) and /api/* (the ESP32 pairing
 * endpoint, which is excluded from the matcher so it never touches auth cookies).
 */
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    },
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname, searchParams } = request.nextUrl;
  const isAuthPage = pathname === '/login' || pathname === '/register';
  const inviteMatch = /^\/invite\/([A-Za-z0-9_-]{16,128})$/.exec(pathname);
  // Allow-list of guarded paths; everything else (/guest/*, /invite/* handled above) stays public.
  const isPrivate = pathname === '/' || pathname === '/gates' || pathname.startsWith('/gates/');

  const redirectTo = (path: string) => {
    const res = NextResponse.redirect(new URL(path, request.url));
    // Keep any refreshed session cookies on the redirect too.
    response.cookies.getAll().forEach((c) => res.cookies.set(c));
    return res;
  };

  if (!user && inviteMatch) return redirectTo(`/login?invite=${inviteMatch[1]}`);
  if (!user && isPrivate) return redirectTo('/login');
  if (user && isAuthPage) {
    const invite = searchParams.get('invite');
    return redirectTo(invite && /^[A-Za-z0-9_-]{16,128}$/.test(invite) ? `/invite/${invite}` : '/');
  }

  return response;
}

export const config = {
  matcher: [
    // Everything except static assets, the PWA files, the auth callback and API routes.
    '/((?!_next/static|_next/image|favicon.ico|manifest.json|icons/|auth/callback|api/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
