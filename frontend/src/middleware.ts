import { authMiddleware } from '@clerk/nextjs';
import { NextResponse } from 'next/server';
import { getMaintenanceState } from '@/lib/maintenance';

const isProduction = process.env.NODE_ENV === 'production';

// Origins allowed to present a session token. The Android app loads the deployed site, so in
// production only the site itself and the app's own scheme are listed. Local origins and a
// generous clock tolerance (for emulators whose clock drifts) exist only in development.
const authorizedParties = Array.from(new Set([
  'https://sa-kipd.vercel.app',
  ...(process.env.NEXT_PUBLIC_APP_URL ? [new URL(process.env.NEXT_PUBLIC_APP_URL).origin] : []),
  'capacitor://com.kipd.android',
  ...(isProduction ? [] : ['capacitor://localhost', 'http://localhost', 'http://localhost:3000']),
]));

export default authMiddleware({
  ...(isProduction ? {} : { clockSkewInMs: 1000 * 60 * 5 }),
  authorizedParties,
  publicRoutes: [
    '/',
    '/sign-in(.*)',
    '/sign-up(.*)',
    '/book/(.*)',
    '/menu/(.*)',
    '/pay/(.*)',
    // A customer's own account statement, opened from the link sent to them. The link's token is the key.
    '/s/(.*)',
    '/privacy',
    '/terms',
    '/offline',
    '/onboarding',
    '/maintenance',
    '/api/maintenance',
    '/api/android/version',
    '/monitoring(.*)',
    // Webhooks run without a Clerk session; each verifies its own cryptographic signature.
    '/api/webhooks/razorpay/(.*)',
    '/api/webhooks/clerk(.*)',
    // Global soft announcement banner (non-sensitive platform notice).
    '/api/platform/announcement',
    // Guest-facing: the QR menu, ordering and hotel booking. These routes resolve the tenant from the
    // slug in the link, are rate limited, and expose nothing except the public menu / room types.
    '/api/public/(.*)',
    // The "request access" form on the sign-up page. Rate limited in the route.
    '/api/contact-admin',
    // Uptime checks. Reveals only whether the app and its database answer.
    '/api/health',
  ],

  async afterAuth(auth, req) {
    const path = req.nextUrl.pathname;

    // Platform admins, admin endpoints, auth pages, health checks, webhooks, and /maintenance bypass the maintenance gate.
    const bypassMaintenance =
      path === '/maintenance' ||
      path === '/api/maintenance' ||
      path === '/api/android/version' ||
      path === '/api/health' ||
      path.startsWith('/monitoring') ||
      path.startsWith('/api/webhooks/') ||
      path.startsWith('/admin') ||
      path.startsWith('/api/admin') ||
      path.startsWith('/sign-in') ||
      path.startsWith('/sign-up');

    if (!bypassMaintenance) {
      const maintenance = await getMaintenanceState();
      if (maintenance.enabled) {
        if (path.startsWith('/api/')) {
          return NextResponse.json(
            { error: maintenance.message, estimatedEnd: maintenance.estimatedEnd },
            { status: 503 },
          );
        }
        return NextResponse.redirect(new URL('/maintenance', req.url));
      }
    }

    // Not signed in and not on a public route: send to sign-in (APIs get a 401 from their own guards).
    if (!auth.userId && !auth.isPublicRoute) {
      const signInUrl = new URL('/sign-in', req.url);
      signInUrl.searchParams.set('redirect_url', req.url);
      return NextResponse.redirect(signInUrl);
    }

    // Signed-in users skip the marketing page and the auth pages.
    if (auth.userId && (path === '/' || path === '/sign-in' || path === '/sign-up')) {
      return NextResponse.redirect(new URL('/dashboard', req.url));
    }

    // Role and tenant checks happen in the API routes and the dashboard layout. A Clerk
    // lookup here added several seconds to every page transition on the edge runtime.
    return NextResponse.next();
  },
});

export const config = {
  matcher: [
    '/((?!.+\\.[\\w]+$|_next).*)',
    '/',
    '/(api|trpc)(.*)',
  ],
};
