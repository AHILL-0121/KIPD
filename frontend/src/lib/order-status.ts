/**
 * Every status an order can have, in the order it moves through them. This is the one list:
 * the database CHECK constraint, the API and the screens all use these words.
 */
export const ORDER_STATUSES = ['new', 'acknowledged', 'preparing', 'ready', 'served', 'cancelled', 'closed'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * What a person may set from a screen. 'closed' is missing on purpose: an order closes when its
 * bill is settled, never by hand. 'delivered' is the old word for 'served' and is still accepted.
 */
export const ORDER_STATUS_INPUT = ['new', 'acknowledged', 'preparing', 'ready', 'served', 'delivered', 'cancelled'] as const;
export type OrderStatusInput = (typeof ORDER_STATUS_INPUT)[number];

export type StatusTone = 'amber' | 'terra' | 'sage' | 'stone';

/**
 * How an order's status reads on every screen: new is highlighted, in progress is neutral, ready is green.
 * Red is kept for cancelled; a normal step in an order's life must never look like an error.
 */
export const ORDER_STATUS: Record<string, { label: string; tone: StatusTone }> = {
  new: { label: 'New', tone: 'amber' },
  acknowledged: { label: 'New', tone: 'amber' },
  preparing: { label: 'Preparing', tone: 'stone' },
  ready: { label: 'Ready', tone: 'sage' },
  served: { label: 'Served', tone: 'stone' },
  // A closed order has been handed to billing. That says nothing about payment: the bill may be unpaid, part paid, or put on a customer's account.
  closed: { label: 'Billed', tone: 'stone' },
  cancelled: { label: 'Cancelled', tone: 'terra' },
};

/**
 * When may staff mark an order served? Normally once the kitchen has marked it ready. A business without a Kitchen Display
 * has no one to mark it ready, so the waiter may serve it at any point after it is placed.
 */
export function canMarkServed(status: string, kdsEnabled = true) {
  if (status === 'ready') return true;
  return !kdsEnabled && (status === 'new' || status === 'acknowledged' || status === 'preparing');
}

export function orderStatus(status: string) {
  return ORDER_STATUS[status] ?? { label: status.charAt(0).toUpperCase() + status.slice(1), tone: 'stone' as StatusTone };
}
