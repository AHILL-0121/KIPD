import { randomBytes } from 'crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { ledgerAccounts } from '@/db/schema';

/** 24 URL-safe characters from 18 random bytes: far too many to guess, short enough for a WhatsApp message. */
export const SHARE_TOKEN = /^[A-Za-z0-9_-]{24}$/;
const newToken = () => randomBytes(18).toString('base64url');

/** The customer's public statement token, made the first time it is asked for. Two people asking at once get the same one. */
export async function ensureShareToken(tenantId: string, accountId: string): Promise<string> {
  const [row] = await db.update(ledgerAccounts)
    .set({ shareToken: sql`coalesce(${ledgerAccounts.shareToken}, ${newToken()})` })
    .where(and(eq(ledgerAccounts.id, accountId), eq(ledgerAccounts.tenantId, tenantId)))
    .returning({ token: ledgerAccounts.shareToken });
  return row!.token!;
}

/** A new token. The old link stops working at once. */
export async function resetShareToken(tenantId: string, accountId: string): Promise<string> {
  const token = newToken();
  await db.update(ledgerAccounts).set({ shareToken: token })
    .where(and(eq(ledgerAccounts.id, accountId), eq(ledgerAccounts.tenantId, tenantId)));
  return token;
}

/** "98765 43210" shown to the customer as "XXXXXX3210": enough to recognise, not enough to copy. */
export const maskPhone = (phone: string) => `${'X'.repeat(Math.max(0, phone.length - 4))}${phone.slice(-4)}`;
