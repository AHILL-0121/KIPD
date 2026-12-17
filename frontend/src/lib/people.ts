/**
 * How a person is named on screen and in the records ("received by", "recorded by"). An email address is never a display
 * name: when someone has no name on their profile, they are shown by their role ("Owner", "Cashier").
 */
export const ROLE_NAME: Record<string, string> = {
  owner: 'Owner',
  manager: 'Manager',
  front_desk: 'Front Desk',
  cashier: 'Cashier',
  waiter: 'Waiter',
  kitchen: 'Kitchen Staff',
  platform_admin: 'Platform Admin',
};

export const looksLikeEmail = (value: string | null | undefined) => Boolean(value && value.includes('@'));

/** A name safe to show and to store: the given name, or the role's name when there is none (or it is an email). */
export function displayName(name: string | null | undefined, role?: string | null): string {
  const clean = (name ?? '').trim();
  if (clean && !looksLikeEmail(clean)) return clean;
  return (role && ROLE_NAME[role]) || 'Staff';
}

/**
 * For names already stored in old records, where an email address may have been saved as the name.
 * Nothing is known about the role of such a record, so it reads "Staff".
 */
export function actorLabel(name: string | null | undefined): string | null {
  if (!name || !name.trim()) return null;
  return looksLikeEmail(name) ? 'Staff' : name;
}
