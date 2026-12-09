import { NextResponse, after } from 'next/server';
import { createClient, requireUser } from '@/lib/supabase/server';
import { checkRateLimit } from '@/lib/rate-limit';
import { loadPlanner, refreshPlanner } from '@/lib/opportunities/server';

// Seasonal Opportunity Planner data (logged-in users).
// The first visit of the day starts the daily update in the background; a database lock
// makes sure it runs only once, however many people open the page.
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function GET() {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  if (!checkRateLimit(`opps:${user.id}`, 30, 60_000).allowed) {
    return NextResponse.json({ error: { code: 'rate_limited', message: 'Too many requests. Please wait a minute.' } }, { status: 429, headers: NO_STORE });
  }
  try {
    const data = await loadPlanner();
    if (data.due) {
      after(async () => {
        await refreshPlanner(false).catch(() => undefined);
      });
    }
    const { due, ...rest } = data;
    return NextResponse.json({ ...rest, refreshing: rest.refreshing || due }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: { code: 'failed', message: 'Could not load the planner. Please try again.' } }, { status: 500, headers: NO_STORE });
  }
}

// Admins: run the update now (for example after a holiday list change)
export async function POST() {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const supabase = await createClient();
  const { data: isAdmin } = await supabase.rpc('mp_is_admin');
  if (isAdmin !== true) {
    return NextResponse.json({ error: { code: 'forbidden', message: 'Only admins can do this.' } }, { status: 403, headers: NO_STORE });
  }
  if (!checkRateLimit(`opps-refresh:${user.id}`, 3, 3_600_000).allowed) {
    return NextResponse.json({ error: { code: 'rate_limited', message: 'Please wait before running it again.' } }, { status: 429, headers: NO_STORE });
  }
  after(async () => {
    await refreshPlanner(true).catch(() => undefined);
  });
  return NextResponse.json({ started: true }, { headers: NO_STORE });
}
