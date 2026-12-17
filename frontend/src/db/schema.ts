import { pgTable, uuid, text, timestamp, boolean, integer, decimal, jsonb, index, uniqueIndex, unique, check, foreignKey, primaryKey } from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';

/**
 * Design rules for this schema
 *
 * 1. TENANT ISOLATION IN THE DATABASE.
 *    Every tenant-owned table has `tenant_id NOT NULL`, and every table that others point at has
 *    UNIQUE (tenant_id, id). Foreign keys between tenant-owned tables are COMPOSITE:
 *    (tenant_id, parent_id) -> parent (tenant_id, id). So a row can only ever reference a parent from
 *    its own tenant, even if application code has a bug. Queries filter on `tenant_id` directly.
 *
 * 2. ALLOWED VALUES are enforced by CHECK constraints. To add a status/role/type, change the code AND
 *    the check, then `npm run db:generate`.
 *
 * 3. DELETES. Order lines cascade with their order. Everything else refuses deletion while referenced
 *    (the API reports a clear 409). Composite foreign keys cannot "set null" one column, so code that
 *    deletes a table first clears orders.table_id (see api/tables).
 *
 * 4. TIME is `timestamptz` (an exact instant). "Today" is computed in the tenant's own time zone
 *    (tenants.timezone), never the server's.
 *
 * 5. MONEY is numeric(10,2).
 *
 * 6. NO DOUBLE-BOOKING is enforced by the database, not just the code: bookings has an EXCLUDE constraint
 *    (bookings_no_overlap, in migration 0002) so two active bookings for one room can never overlap, even when
 *    two guests book the last room at the same instant. Drizzle cannot express it, so it lives in SQL.
 */

const tstz = (name: string) => timestamp(name, { withTimezone: true });

// ============= TENANTS & PLATFORM =============
export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  type: text('type').notNull().default('both'), // hotel, restaurant, both
  ownerEmail: text('owner_email').notNull(),
  ownerClerkId: text('owner_clerk_id'),
  plan: text('plan').notNull().default('basic'), // basic, pro, enterprise
  status: text('status').notNull().default('active'), // active, suspended, pending
  timezone: text('timezone').notNull().default('Asia/Kolkata'), // IANA name; decides what "today" means
  // Settings > Payments: which ways staff may record a payment, whether online payment links are on, and the
  // suggested deposit. Parsed with defaults in src/lib/payment-settings.ts, so an empty object means "all defaults".
  paymentSettings: jsonb('payment_settings').notNull().default(sql`'{}'::jsonb`),
  // Settings > Tax & invoices: GSTIN, address, state, how room GST is charged, invoice number prefix, footer text.
  // Parsed with defaults in src/lib/gst.ts, so an empty object means "no GST, nothing printed".
  taxSettings: jsonb('tax_settings').notNull().default(sql`'{}'::jsonb`),
  // Settings > Property: currency, check-in and check-out time (name and timezone have their own columns above).
  // Parsed with defaults in src/lib/property-settings.ts, so an empty object means "all defaults".
  propertySettings: jsonb('property_settings').notNull().default(sql`'{}'::jsonb`),
  // Settings > Receipt layout: header, subtext and footer printed on bills. {} = defaults.
  receiptSettings: jsonb('receipt_settings').notNull().default(sql`'{}'::jsonb`),
  // Settings > Kitchen: does this business run a Kitchen Display? Many do not (printed slips, or the waiter calls it out).
  // When false the screen is hidden and the orders screen lets staff mark an order served without the kitchen step.
  kdsEnabled: boolean('kds_enabled').notNull().default(true),
  deletedAt: tstz('deleted_at'), // soft delete: set instead of removing the row
  createdAt: tstz('created_at').defaultNow().notNull(),
  updatedAt: tstz('updated_at').defaultNow().notNull(),
}, (t) => [
  check('tenants_status_check', sql`${t.status} in ('active','suspended','pending')`),
  check('tenants_type_check', sql`${t.type} in ('hotel','restaurant','both')`),
  check('tenants_plan_check', sql`${t.plan} in ('basic','pro','enterprise')`),
]);

export const platformAuditLog = pgTable('platform_audit_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  adminClerkId: text('admin_clerk_id').notNull(),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id'),
  metadata: jsonb('metadata'),
  createdAt: tstz('created_at').defaultNow().notNull(),
});

export const platformSettings = pgTable('platform_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  updatedBy: text('updated_by'),
  updatedAt: tstz('updated_at').defaultNow().notNull(),
});

export const accessRequests = pgTable('access_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  company: text('company').notNull(),
  message: text('message').default('').notNull(),
  status: text('status').notNull().default('pending'), // pending, approved, rejected
  notes: text('notes'),
  reviewedBy: text('reviewed_by'),
  reviewedAt: tstz('reviewed_at'),
  tenantId: uuid('tenant_id').references(() => tenants.id),
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  index('idx_access_requests_status_created').on(t.status, t.createdAt),
  check('access_requests_status_check', sql`${t.status} in ('pending','approved','rejected')`),
]);

// ============= PROPERTIES =============
export const properties = pgTable('properties', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull(),
  address: text('address'),
  phone: text('phone'),
  email: text('email'),
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  unique('properties_tenant_id_uq').on(t.tenantId, t.id),
]);

// ============= ROOMS =============
export const roomTypes = pgTable('room_types', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  propertyId: uuid('property_id').notNull(),
  name: text('name').notNull(),
  basePrice: decimal('base_price', { precision: 10, scale: 2 }).notNull(),
  maxOccupancy: integer('max_occupancy').notNull().default(2),
  amenities: jsonb('amenities').$type<string[]>(),
  description: text('description'),
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  unique('room_types_tenant_id_uq').on(t.tenantId, t.id),
  foreignKey({ name: 'fk_room_types_property', columns: [t.tenantId, t.propertyId], foreignColumns: [properties.tenantId, properties.id] }),
  index('idx_room_types_property').on(t.propertyId),
  check('room_types_price_check', sql`${t.basePrice} >= 0`),
  check('room_types_occupancy_check', sql`${t.maxOccupancy} > 0`),
]);

export const rooms = pgTable('rooms', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  propertyId: uuid('property_id').notNull(),
  roomTypeId: uuid('room_type_id').notNull(),
  roomNumber: text('room_number').notNull(),
  floor: integer('floor'),
  status: text('status').notNull().default('available'), // available, occupied, dirty, cleaning, inspected, maintenance, blocked
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  unique('rooms_tenant_id_uq').on(t.tenantId, t.id),
  foreignKey({ name: 'fk_rooms_property', columns: [t.tenantId, t.propertyId], foreignColumns: [properties.tenantId, properties.id] }),
  foreignKey({ name: 'fk_rooms_room_type', columns: [t.tenantId, t.roomTypeId], foreignColumns: [roomTypes.tenantId, roomTypes.id] }),
  uniqueIndex('rooms_property_number_uq').on(t.propertyId, t.roomNumber),
  index('idx_rooms_room_type').on(t.roomTypeId),
  check('rooms_status_check', sql`${t.status} in ('available','occupied','dirty','cleaning','inspected','maintenance','blocked')`),
]);

// ============= GUESTS =============
export const guests = pgTable('guests', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  email: text('email').notNull(),
  name: text('name').notNull(),
  phone: text('phone'),
  preferences: jsonb('preferences'),
  notes: text('notes'),
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  unique('guests_tenant_id_uq').on(t.tenantId, t.id),
  // One guest per email per tenant, ignoring letter case. Also makes find-or-create race-safe.
  uniqueIndex('guests_tenant_email_uq').on(t.tenantId, sql`lower(${t.email})`),
]);

// ============= BOOKINGS =============
export const bookings = pgTable('bookings', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  propertyId: uuid('property_id').notNull(),
  roomId: uuid('room_id').notNull(),
  guestId: uuid('guest_id').notNull(),
  checkInDate: tstz('check_in_date').notNull(),
  checkOutDate: tstz('check_out_date').notNull(),
  numGuests: integer('num_guests').notNull().default(1),
  status: text('status').notNull().default('pending'), // pending, confirmed, checked_in, checked_out, cancelled
  totalAmount: decimal('total_amount', { precision: 10, scale: 2 }).notNull(),
  paidAmount: decimal('paid_amount', { precision: 10, scale: 2 }).default('0'),
  specialRequests: text('special_requests'),
  source: text('source').default('online'), // online, walk_in, staff
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  unique('bookings_tenant_id_uq').on(t.tenantId, t.id),
  foreignKey({ name: 'fk_bookings_property', columns: [t.tenantId, t.propertyId], foreignColumns: [properties.tenantId, properties.id] }),
  foreignKey({ name: 'fk_bookings_room', columns: [t.tenantId, t.roomId], foreignColumns: [rooms.tenantId, rooms.id] }),
  foreignKey({ name: 'fk_bookings_guest', columns: [t.tenantId, t.guestId], foreignColumns: [guests.tenantId, guests.id] }),
  index('idx_bookings_tenant_checkin').on(t.tenantId, t.checkInDate),
  index('idx_bookings_room_dates').on(t.roomId, t.checkInDate, t.checkOutDate),
  index('idx_bookings_guest').on(t.guestId),
  check('bookings_status_check', sql`${t.status} in ('pending','confirmed','checked_in','checked_out','cancelled')`),
  check('bookings_source_check', sql`${t.source} in ('online','walk_in','staff')`),
  check('bookings_dates_check', sql`${t.checkOutDate} > ${t.checkInDate}`),
  check('bookings_guests_check', sql`${t.numGuests} > 0`),
  check('bookings_total_check', sql`${t.totalAmount} >= 0`),
]);

// ============= RESTAURANTS =============
export const outlets = pgTable('outlets', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  propertyId: uuid('property_id').notNull(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  type: text('type').notNull().default('restaurant'), // restaurant, bar, cafe, room_service
  isActive: boolean('is_active').default(true),
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  unique('outlets_tenant_id_uq').on(t.tenantId, t.id),
  foreignKey({ name: 'fk_outlets_property', columns: [t.tenantId, t.propertyId], foreignColumns: [properties.tenantId, properties.id] }),
  // The guest QR link is /menu/<outlet slug>/<table>, so a slug must identify exactly one outlet.
  uniqueIndex('outlets_slug_uq').on(t.slug),
  index('idx_outlets_property').on(t.propertyId),
  check('outlets_type_check', sql`${t.type} in ('restaurant','bar','cafe','room_service')`),
]);

export const menuCategories = pgTable('menu_categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  outletId: uuid('outlet_id').notNull(),
  name: text('name').notNull(),
  sortOrder: integer('sort_order').default(0),
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  unique('menu_categories_tenant_id_uq').on(t.tenantId, t.id),
  foreignKey({ name: 'fk_menu_categories_outlet', columns: [t.tenantId, t.outletId], foreignColumns: [outlets.tenantId, outlets.id] }),
  index('idx_menu_categories_outlet').on(t.outletId),
]);

export const menuItems = pgTable('menu_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  outletId: uuid('outlet_id').notNull(),
  categoryId: uuid('category_id').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  price: decimal('price', { precision: 10, scale: 2 }).notNull(),
  imageUrl: text('image_url'),
  tags: jsonb('tags').$type<string[]>(), // veg, vegan, spicy, etc
  isAvailable: boolean('is_available').default(true),
  variants: jsonb('variants'), // [{name: 'Small', price: 5}, {name: 'Large', price: 8}]
  sortOrder: integer('sort_order').default(0),
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  unique('menu_items_tenant_id_uq').on(t.tenantId, t.id),
  foreignKey({ name: 'fk_menu_items_outlet', columns: [t.tenantId, t.outletId], foreignColumns: [outlets.tenantId, outlets.id] }),
  foreignKey({ name: 'fk_menu_items_category', columns: [t.tenantId, t.categoryId], foreignColumns: [menuCategories.tenantId, menuCategories.id] }),
  index('idx_menu_items_outlet').on(t.outletId),
  index('idx_menu_items_category').on(t.categoryId),
  check('menu_items_price_check', sql`${t.price} >= 0`),
]);

export const tables = pgTable('tables', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  outletId: uuid('outlet_id').notNull(),
  tableNumber: text('table_number').notNull(),
  qrCode: text('qr_code'),
  capacity: integer('capacity').default(4),
  section: text('section'), // e.g. 'AC Dine-in', 'Main Hall', 'Outdoor Patio'
  tags: jsonb('tags').$type<string[]>().default(sql`'[]'::jsonb`), // e.g. ['Window', 'Booth']
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  unique('tables_tenant_id_uq').on(t.tenantId, t.id),
  foreignKey({ name: 'fk_tables_outlet', columns: [t.tenantId, t.outletId], foreignColumns: [outlets.tenantId, outlets.id] }),
  uniqueIndex('tables_outlet_number_uq').on(t.outletId, t.tableNumber),
]);

// ============= ORDERS =============
export const orders = pgTable('orders', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  outletId: uuid('outlet_id').notNull(),
  tableId: uuid('table_id'),
  roomId: uuid('room_id'),
  guestId: uuid('guest_id'),
  billId: uuid('bill_id'), // set when the table is settled
  type: text('type').notNull().default('dine_in'), // dine_in, room_service, take_away
  source: text('source').notNull().default('staff'), // staff (entered by the team) or guest (QR menu)
  // new -> acknowledged -> preparing -> ready -> served -> closed (billed). cancelled at any point.
  status: text('status').notNull().default('new'),
  totalAmount: decimal('total_amount', { precision: 10, scale: 2 }).notNull(),
  specialInstructions: text('special_instructions'),
  createdAt: tstz('created_at').defaultNow().notNull(),
  updatedAt: tstz('updated_at').defaultNow().notNull(),
}, (t) => [
  unique('orders_tenant_id_uq').on(t.tenantId, t.id),
  foreignKey({ name: 'fk_orders_outlet', columns: [t.tenantId, t.outletId], foreignColumns: [outlets.tenantId, outlets.id] }),
  // Nullable links: a composite foreign key is not checked while any of its columns is NULL.
  foreignKey({ name: 'fk_orders_table', columns: [t.tenantId, t.tableId], foreignColumns: [tables.tenantId, tables.id] }),
  foreignKey({ name: 'fk_orders_room', columns: [t.tenantId, t.roomId], foreignColumns: [rooms.tenantId, rooms.id] }),
  foreignKey({ name: 'fk_orders_guest', columns: [t.tenantId, t.guestId], foreignColumns: [guests.tenantId, guests.id] }),
  foreignKey({ name: 'fk_orders_bill', columns: [t.tenantId, t.billId], foreignColumns: [bills.tenantId, bills.id] }),
  index('idx_orders_outlet_status_created').on(t.tenantId, t.outletId, t.status, t.createdAt),
  index('idx_orders_table').on(t.tableId),
  index('idx_orders_bill').on(t.billId),
  check('orders_status_check', sql`${t.status} in ('new','acknowledged','preparing','ready','served','cancelled','closed')`),
  check('orders_type_check', sql`${t.type} in ('dine_in','room_service','take_away')`),
  check('orders_source_check', sql`${t.source} in ('staff','guest')`),
  check('orders_total_check', sql`${t.totalAmount} >= 0`),
]);

export const orderItems = pgTable('order_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  orderId: uuid('order_id').notNull(),
  menuItemId: uuid('menu_item_id').notNull(),
  quantity: integer('quantity').notNull().default(1),
  price: decimal('price', { precision: 10, scale: 2 }).notNull(),
  variant: text('variant'),
  notes: text('notes'),
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  foreignKey({ name: 'fk_order_items_order', columns: [t.tenantId, t.orderId], foreignColumns: [orders.tenantId, orders.id] }).onDelete('cascade'),
  foreignKey({ name: 'fk_order_items_menu_item', columns: [t.tenantId, t.menuItemId], foreignColumns: [menuItems.tenantId, menuItems.id] }),
  index('idx_order_items_order').on(t.orderId),
  check('order_items_quantity_check', sql`${t.quantity} > 0`),
]);

// ============= BILLING =============
export const bills = pgTable('bills', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  bookingId: uuid('booking_id'),
  kind: text('kind').notNull().default('restaurant'), // stay (a hotel booking), restaurant (a table or walk-in)
  guestId: uuid('guest_id').notNull(),
  totalAmount: decimal('total_amount', { precision: 10, scale: 2 }).notNull(),
  paidAmount: decimal('paid_amount', { precision: 10, scale: 2 }).default('0'),
  status: text('status').notNull().default('open'), // open, partial, paid, void (a cancelled booking's bill), posted (charged to a room), on_account (put on a customer's ledger account)
  itemsBreakdown: jsonb('items_breakdown'),
  // The tax invoice for a stay bill, once issued. The number, date and a frozen copy of who billed whom (data) are set
  // together in one statement and never change, so a later edit to Settings cannot rewrite an invoice already given out.
  invoiceNumber: text('invoice_number'),
  invoiceSeq: integer('invoice_seq'),
  invoiceIssuedAt: tstz('invoice_issued_at'),
  invoiceData: jsonb('invoice_data'),
  // A restaurant bill charged to a guest's room: it is closed as 'posted' and its lines live on that stay bill.
  postedToBillId: uuid('posted_to_bill_id'),
  createdAt: tstz('created_at').defaultNow().notNull(),
  settledAt: tstz('settled_at'),
}, (t) => [
  unique('bills_tenant_id_uq').on(t.tenantId, t.id),
  uniqueIndex('bills_invoice_number_uq').on(t.tenantId, t.invoiceNumber).where(sql`${t.invoiceNumber} is not null`),
  check('bills_invoice_complete_check', sql`(${t.invoiceNumber} is null) = (${t.invoiceData} is null) and (${t.invoiceNumber} is null) = (${t.invoiceIssuedAt} is null)`),
  foreignKey({ name: 'fk_bills_guest', columns: [t.tenantId, t.guestId], foreignColumns: [guests.tenantId, guests.id] }),
  foreignKey({ name: 'fk_bills_booking', columns: [t.tenantId, t.bookingId], foreignColumns: [bookings.tenantId, bookings.id] }),
  foreignKey({ name: 'fk_bills_posted_to', columns: [t.tenantId, t.postedToBillId], foreignColumns: [t.tenantId, t.id] }),
  index('idx_bills_tenant_status').on(t.tenantId, t.status),
  index('idx_bills_guest').on(t.guestId),
  // A booking has at most one live stay bill, so confirming twice (or two staff at once) cannot bill a stay twice.
  uniqueIndex('bills_live_stay_uq').on(t.tenantId, t.bookingId).where(sql`${t.kind} = 'stay' and ${t.status} <> 'void'`),
  check('bills_status_check', sql`${t.status} in ('open','paid','partial','void','posted','on_account')`),
  check('bills_posted_check', sql`(${t.status} = 'posted') = (${t.postedToBillId} is not null)`),
  check('bills_kind_check', sql`${t.kind} in ('stay','restaurant')`),
  check('bills_stay_booking_check', sql`${t.kind} <> 'stay' or ${t.bookingId} is not null`),
  check('bills_total_check', sql`${t.totalAmount} >= 0`),
  check('bills_paid_check', sql`${t.paidAmount} >= 0 and ${t.paidAmount} <= ${t.totalAmount}`),
]);

/**
 * The last invoice number given out, per hotel and Indian financial year ("26-27"). Numbers must run 1, 2, 3 with no
 * gaps and no repeats, so a number is only ever taken by the single statement that also stamps it on the bill.
 */
export const invoiceCounters = pgTable('invoice_counters', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  fy: text('fy').notNull(),
  series: text('series').notNull().default('invoice'), // invoice, credit_note: each has its own 1, 2, 3
  last: integer('last').notNull().default(0),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.fy, t.series] }),
  check('invoice_counters_series_check', sql`${t.series} in ('invoice','credit_note')`),
  check('invoice_counters_last_check', sql`${t.last} >= 0`),
]);

/**
 * A credit note: reduces an issued invoice (a discount, a correction, a cancelled stay). Like an invoice it is numbered
 * with no gaps (its own series, CN/26-27/0001) and frozen when issued. `amount` is the whole credit, tax included.
 */
export const creditNotes = pgTable('credit_notes', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  billId: uuid('bill_id').notNull(),
  number: text('number').notNull(),
  seq: integer('seq').notNull(),
  amount: decimal('amount', { precision: 10, scale: 2 }).notNull(),
  reason: text('reason').notNull(),
  data: jsonb('data').notNull(), // seller, buyer, the invoice it corrects, and the tax split, frozen at issue
  issuedBy: text('issued_by'),
  issuedAt: tstz('issued_at').defaultNow().notNull(),
}, (t) => [
  unique('credit_notes_tenant_id_uq').on(t.tenantId, t.id),
  uniqueIndex('credit_notes_number_uq').on(t.tenantId, t.number),
  foreignKey({ name: 'fk_credit_notes_bill', columns: [t.tenantId, t.billId], foreignColumns: [bills.tenantId, bills.id] }),
  index('idx_credit_notes_bill').on(t.billId),
  check('credit_notes_amount_check', sql`${t.amount} > 0`),
]);

export const payments = pgTable('payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  billId: uuid('bill_id').notNull(),
  amount: decimal('amount', { precision: 10, scale: 2 }).notNull(),
  method: text('method').notNull(), // cash, upi, card, bank_transfer (all recorded by staff), razorpay (online payment link), stripe (retired, old rows only)
  reference: text('reference'), // UPI transaction id, last 4 digits of a card, bank reference
  receivedBy: text('received_by'), // who took it, as named at the time
  receivedByUserId: text('received_by_user_id'),
  note: text('note'),
  stripePaymentIntentId: text('stripe_payment_intent_id'), // retired with Stripe; kept so old rows stay readable
  razorpayPaymentId: text('razorpay_payment_id'),
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  foreignKey({ name: 'fk_payments_bill', columns: [t.tenantId, t.billId], foreignColumns: [bills.tenantId, bills.id] }),
  index('idx_payments_bill').on(t.billId),
  // A Stripe payment intent can back at most one payment row (webhook retries must not double-count).
  uniqueIndex('payments_stripe_intent_uq').on(t.stripePaymentIntentId).where(sql`${t.stripePaymentIntentId} is not null`),
  // A Razorpay payment id can back at most one payment row (webhook retries must not double-count).
  uniqueIndex('payments_razorpay_payment_uq').on(t.razorpayPaymentId).where(sql`${t.razorpayPaymentId} is not null`),
  check('payments_method_check', sql`${t.method} in ('cash','upi','card','bank_transfer','razorpay','stripe')`),
  check('payments_amount_check', sql`${t.amount} > 0`),
]);

/**
 * Customer ledger: regular customers who are allowed to pay later. One account per customer (their phone number is the
 * key). What an account owes is never stored as a number: it is the sum of its ledger_entries, so it cannot drift.
 */
export const ledgerAccounts = pgTable('ledger_accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: integer('code').notNull(), // the 4-digit customer ID staff type at billing (1001, 1002, ...), unique within a business
  name: text('name').notNull(),
  phone: text('phone').notNull(), // digits only, 10 digits for an Indian mobile number
  creditLimit: decimal('credit_limit', { precision: 10, scale: 2 }), // null = no limit
  notes: text('notes'),
  isActive: boolean('is_active').notNull().default(true), // an inactive account keeps its history but takes no new charges
  shareToken: text('share_token'), // the address of the customer's public statement page; made on first use, replaced to revoke
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  unique('ledger_accounts_tenant_id_uq').on(t.tenantId, t.id),
  uniqueIndex('ledger_accounts_phone_uq').on(t.tenantId, t.phone),
  uniqueIndex('ledger_accounts_code_uq').on(t.tenantId, t.code),
  uniqueIndex('ledger_accounts_share_token_uq').on(t.shareToken).where(sql`${t.shareToken} is not null`),
  check('ledger_accounts_code_check', sql`${t.code} between 1000 and 9999`),
  index('idx_ledger_accounts_tenant').on(t.tenantId),
  check('ledger_accounts_limit_check', sql`${t.creditLimit} is null or ${t.creditLimit} >= 0`),
]);

/**
 * Append-only. `amount` is signed from the customer's side: a charge is positive (they owe more), a payment is negative
 * (they owe less), an adjustment is either (a write-off is negative). Mistakes are corrected with a new adjustment,
 * never by editing or deleting a row.
 */
export const ledgerEntries = pgTable('ledger_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  accountId: uuid('account_id').notNull(),
  kind: text('kind').notNull(), // charge (a bill put on the account), payment (money received), adjustment
  amount: decimal('amount', { precision: 10, scale: 2 }).notNull(),
  billId: uuid('bill_id'), // set on a charge
  method: text('method'), // set on a payment: cash, upi, card, bank_transfer
  reference: text('reference'),
  note: text('note'),
  recordedBy: text('recorded_by'),
  recordedByUserId: text('recorded_by_user_id'),
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  unique('ledger_entries_tenant_id_uq').on(t.tenantId, t.id),
  foreignKey({ name: 'fk_ledger_entries_account', columns: [t.tenantId, t.accountId], foreignColumns: [ledgerAccounts.tenantId, ledgerAccounts.id] }),
  foreignKey({ name: 'fk_ledger_entries_bill', columns: [t.tenantId, t.billId], foreignColumns: [bills.tenantId, bills.id] }),
  index('idx_ledger_entries_account').on(t.accountId, t.createdAt),
  // A bill can be put on an account once.
  uniqueIndex('ledger_entries_bill_charge_uq').on(t.tenantId, t.billId).where(sql`${t.kind} = 'charge'`),
  check('ledger_entries_kind_check', sql`${t.kind} in ('charge','payment','adjustment')`),
  check('ledger_entries_shape_check', sql`(${t.kind} = 'charge' and ${t.amount} > 0 and ${t.billId} is not null) or (${t.kind} = 'payment' and ${t.amount} < 0 and ${t.method} is not null) or (${t.kind} = 'adjustment' and ${t.amount} <> 0)`),
  check('ledger_entries_method_check', sql`${t.method} is null or ${t.method} in ('cash','upi','card','bank_transfer')`),
]);

/**
 * Recorded refunds for cancelled bookings (deposits) or overpaid bills.
 * Gives an immutable accounting trail instead of ad-hoc hand refunds.
 */
export const refunds = pgTable('refunds', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  billId: uuid('bill_id').notNull(),
  bookingId: uuid('booking_id'),
  amount: decimal('amount', { precision: 10, scale: 2 }).notNull(),
  method: text('method').notNull(), // cash, upi, card, bank_transfer, razorpay
  reference: text('reference'),
  reason: text('reason').notNull(),
  processedBy: text('processed_by'),
  processedByUserId: text('processed_by_user_id'),
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  foreignKey({ name: 'fk_refunds_bill', columns: [t.tenantId, t.billId], foreignColumns: [bills.tenantId, bills.id] }),
  foreignKey({ name: 'fk_refunds_booking', columns: [t.tenantId, t.bookingId], foreignColumns: [bookings.tenantId, bookings.id] }),
  index('idx_refunds_bill').on(t.billId),
  check('refunds_method_check', sql`${t.method} in ('cash','upi','card','bank_transfer','razorpay')`),
  check('refunds_amount_check', sql`${t.amount} > 0`),
]);

/** Tenant-scoped audit log for sensitive staff operations (bill voids, refunds, credit notes, PII actions). */
export const tenantAuditLogs = pgTable('tenant_audit_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  actorUserId: text('actor_user_id').notNull(),
  actorName: text('actor_name'),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id'),
  metadata: jsonb('metadata'),
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  index('idx_tenant_audit_tenant_created').on(t.tenantId, t.createdAt),
]);

// ============= STAFF =============
export const staff = pgTable('staff', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  propertyId: uuid('property_id'),
  clerkId: text('clerk_id').notNull().unique(), // always a real Clerk user id (invitations live in staff_invites)
  email: text('email').notNull(),
  name: text('name').notNull(),
  role: text('role').notNull(), // owner, manager, front_desk, waiter, kitchen, cashier
  areas: text('areas').notNull().default('both'), // hotel, restaurant, both
  isActive: boolean('is_active').default(true),
  createdAt: tstz('created_at').defaultNow().notNull(),
  updatedAt: tstz('updated_at').defaultNow().notNull(),
}, (t) => [
  unique('staff_tenant_id_uq').on(t.tenantId, t.id),
  foreignKey({ name: 'fk_staff_property', columns: [t.tenantId, t.propertyId], foreignColumns: [properties.tenantId, properties.id] }),
  check('staff_role_check', sql`${t.role} in ('owner','manager','front_desk','waiter','kitchen','cashier')`),
  check('staff_areas_check', sql`${t.areas} in ('hotel','restaurant','both')`),
]);

/**
 * Pending invitations. The emailed link carries a random token; only its SHA-256 hash is stored,
 * so a database leak does not leak working invite links. Invites expire and are bound to an email.
 */
export const staffInvites = pgTable('staff_invites', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  email: text('email').notNull(),
  name: text('name').notNull(),
  role: text('role').notNull(), // an invitation can never grant 'owner'
  areas: text('areas').notNull().default('both'), // hotel, restaurant, both
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: tstz('expires_at').notNull(),
  acceptedAt: tstz('accepted_at'),
  invitedBy: text('invited_by'), // Clerk id of the inviter
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  unique('staff_invites_tenant_id_uq').on(t.tenantId, t.id),
  // At most one open invitation per email per tenant; re-inviting replaces it.
  uniqueIndex('staff_invites_open_email_uq').on(t.tenantId, sql`lower(${t.email})`).where(sql`${t.acceptedAt} is null`),
  check('staff_invites_role_check', sql`${t.role} in ('manager','front_desk','waiter','kitchen','cashier')`),
  check('staff_invites_areas_check', sql`${t.areas} in ('hotel','restaurant','both')`),
]);

// ============= PAYMENTS & RAZORPAY =============
/**
 * A business's own Razorpay account. Money paid online goes straight to that business's bank account; Kipd never holds it.
 * The key secret and the webhook secret are stored encrypted (lib/secret-box.ts) and are never sent to a browser.
 * Kept out of the tenants table on purpose: tenant rows are read in many places and returned whole to the admin screen.
 */
export const razorpayAccounts = pgTable('razorpay_accounts', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  keyId: text('key_id').notNull(),
  keySecretEnc: text('key_secret_enc').notNull(),
  // Null until the owner generates one. Without it no payment can be confirmed, so online payments stay unavailable.
  webhookSecretEnc: text('webhook_secret_enc'),
  updatedBy: text('updated_by'),
  createdAt: tstz('created_at').defaultNow().notNull(),
  updatedAt: tstz('updated_at').defaultNow().notNull(),
}, (t) => [
  check('razorpay_accounts_key_id_check', sql`${t.keyId} ~ '^rzp_(test|live)_[A-Za-z0-9]+$'`),
]);

export const paymentEvents = pgTable('payment_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  propertyId: uuid('property_id'),
  source: text('source').notNull(), // webhook, notification
  sourceApp: text('source_app'),
  rawPayload: text('raw_payload').notNull(), // json format string
  parsedAmount: decimal('parsed_amount', { precision: 10, scale: 2 }),
  parsedReference: text('parsed_reference'),
  matchedBillId: uuid('matched_bill_id'),
  matchConfidence: text('match_confidence'), // exact, probable, unmatched
  deviceId: text('device_id'),
  createdAt: tstz('created_at').defaultNow().notNull(),
}, (t) => [
  foreignKey({ name: 'fk_payment_events_property', columns: [t.tenantId, t.propertyId], foreignColumns: [properties.tenantId, properties.id] }),
  foreignKey({ name: 'fk_payment_events_bill', columns: [t.tenantId, t.matchedBillId], foreignColumns: [bills.tenantId, bills.id] }),
  // The same UPI reference can only be recorded once per tenant. Race-proof de-duplication.
  uniqueIndex('payment_events_tenant_ref_uq').on(t.tenantId, t.parsedReference).where(sql`${t.parsedReference} is not null`),
  index('idx_payment_events_bill').on(t.matchedBillId),
  check('payment_events_source_check', sql`${t.source} in ('webhook','notification')`),
  check('payment_events_match_check', sql`${t.matchConfidence} in ('exact','probable','unmatched')`),
]);

// ============= INVENTORY & RECIPES =============
export const ingredients = pgTable('ingredients', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  outletId: uuid('outlet_id').notNull(),
  name: text('name').notNull(),
  unit: text('unit').notNull().default('unit'),
  stockQty: decimal('stock_qty', { precision: 12, scale: 3 }).notNull().default('0'),
  lowStockThreshold: decimal('low_stock_threshold', { precision: 12, scale: 3 }).notNull().default('10'),
  costPerUnit: decimal('cost_per_unit', { precision: 10, scale: 2 }),
  createdAt: tstz('created_at').defaultNow().notNull(),
  updatedAt: tstz('updated_at').defaultNow().notNull(),
}, (t) => [
  unique('ingredients_tenant_id_uq').on(t.tenantId, t.id),
  foreignKey({ name: 'fk_ingredients_outlet', columns: [t.tenantId, t.outletId], foreignColumns: [outlets.tenantId, outlets.id] }),
  index('idx_ingredients_tenant').on(t.tenantId),
  index('idx_ingredients_outlet').on(t.outletId),
  check('ingredients_stock_check', sql`${t.stockQty} >= 0`),
  check('ingredients_threshold_check', sql`${t.lowStockThreshold} >= 0`),
  check('ingredients_cost_check', sql`${t.costPerUnit} is null or ${t.costPerUnit} >= 0`),
]);

export const recipeItems = pgTable('recipe_items', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  menuItemId: uuid('menu_item_id').notNull(),
  ingredientId: uuid('ingredient_id').notNull(),
  quantityPerUnit: decimal('quantity_per_unit', { precision: 10, scale: 3 }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.menuItemId, t.ingredientId] }),
  foreignKey({ name: 'fk_recipe_items_menu_item', columns: [t.tenantId, t.menuItemId], foreignColumns: [menuItems.tenantId, menuItems.id] }).onDelete('cascade'),
  foreignKey({ name: 'fk_recipe_items_ingredient', columns: [t.tenantId, t.ingredientId], foreignColumns: [ingredients.tenantId, ingredients.id] }).onDelete('cascade'),
  index('idx_recipe_items_ingredient').on(t.ingredientId),
  check('recipe_items_qty_check', sql`${t.quantityPerUnit} > 0`),
]);

// ============= PAY AT TABLE =============
export const upiPaymentIntents = pgTable('upi_payment_intents', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  billId: uuid('bill_id').notNull(),
  amount: decimal('amount', { precision: 10, scale: 2 }).notNull(),
  currency: text('currency').notNull().default('INR'),
  razorpayOrderId: text('razorpay_order_id'),
  razorpayPaymentId: text('razorpay_payment_id'),
  razorpayPaymentLinkId: text('razorpay_payment_link_id'),
  paymentLinkUrl: text('payment_link_url'),
  shortUrl: text('short_url'),
  status: text('status').notNull().default('created'),
  expiresAt: tstz('expires_at'),
  createdAt: tstz('created_at').defaultNow().notNull(),
  updatedAt: tstz('updated_at').defaultNow().notNull(),
}, (t) => [
  foreignKey({ name: 'fk_upi_intents_bill', columns: [t.tenantId, t.billId], foreignColumns: [bills.tenantId, bills.id] }),
  index('idx_upi_intent_bill').on(t.billId),
  index('idx_upi_intent_tenant').on(t.tenantId),
  check('upi_intent_status_check', sql`${t.status} in ('created','paid','expired','failed')`),
  check('upi_intent_amount_check', sql`${t.amount} > 0`),
]);

// ============= RELATIONS (for db.query.* helpers) =============
// Relations are application-level hints for joins; the real constraints are the foreign keys above.
export const tenantsRelations = relations(tenants, ({ many }) => ({
  properties: many(properties),
  guests: many(guests),
  staff: many(staff),
}));

export const propertiesRelations = relations(properties, ({ one, many }) => ({
  tenant: one(tenants, { fields: [properties.tenantId], references: [tenants.id] }),
  rooms: many(rooms),
  roomTypes: many(roomTypes),
  bookings: many(bookings),
  outlets: many(outlets),
}));

export const roomTypesRelations = relations(roomTypes, ({ one, many }) => ({
  property: one(properties, { fields: [roomTypes.propertyId], references: [properties.id] }),
  rooms: many(rooms),
}));

export const roomsRelations = relations(rooms, ({ one }) => ({
  property: one(properties, { fields: [rooms.propertyId], references: [properties.id] }),
  roomType: one(roomTypes, { fields: [rooms.roomTypeId], references: [roomTypes.id] }),
}));

export const guestsRelations = relations(guests, ({ one }) => ({
  tenant: one(tenants, { fields: [guests.tenantId], references: [tenants.id] }),
}));

export const bookingsRelations = relations(bookings, ({ one, many }) => ({
  property: one(properties, { fields: [bookings.propertyId], references: [properties.id] }),
  room: one(rooms, { fields: [bookings.roomId], references: [rooms.id] }),
  guest: one(guests, { fields: [bookings.guestId], references: [guests.id] }),
  bills: many(bills),
}));

export const outletsRelations = relations(outlets, ({ one, many }) => ({
  property: one(properties, { fields: [outlets.propertyId], references: [properties.id] }),
  menuCategories: many(menuCategories),
  menuItems: many(menuItems),
  tables: many(tables),
  orders: many(orders),
}));

export const menuCategoriesRelations = relations(menuCategories, ({ one, many }) => ({
  outlet: one(outlets, { fields: [menuCategories.outletId], references: [outlets.id] }),
  items: many(menuItems),
}));

export const menuItemsRelations = relations(menuItems, ({ one }) => ({
  outlet: one(outlets, { fields: [menuItems.outletId], references: [outlets.id] }),
  category: one(menuCategories, { fields: [menuItems.categoryId], references: [menuCategories.id] }),
}));

export const tablesRelations = relations(tables, ({ one }) => ({
  outlet: one(outlets, { fields: [tables.outletId], references: [outlets.id] }),
}));

export const ordersRelations = relations(orders, ({ one, many }) => ({
  outlet: one(outlets, { fields: [orders.outletId], references: [outlets.id] }),
  table: one(tables, { fields: [orders.tableId], references: [tables.id] }),
  room: one(rooms, { fields: [orders.roomId], references: [rooms.id] }),
  guest: one(guests, { fields: [orders.guestId], references: [guests.id] }),
  bill: one(bills, { fields: [orders.billId], references: [bills.id] }),
  orderItems: many(orderItems),
}));

export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  order: one(orders, { fields: [orderItems.orderId], references: [orders.id] }),
  menuItem: one(menuItems, { fields: [orderItems.menuItemId], references: [menuItems.id] }),
}));

export const billsRelations = relations(bills, ({ one, many }) => ({
  booking: one(bookings, { fields: [bills.bookingId], references: [bookings.id] }),
  guest: one(guests, { fields: [bills.guestId], references: [guests.id] }),
  payments: many(payments),
  refunds: many(refunds),
  orders: many(orders),
  creditNotes: many(creditNotes),
}));

export const refundsRelations = relations(refunds, ({ one }) => ({
  bill: one(bills, { fields: [refunds.billId], references: [bills.id] }),
  booking: one(bookings, { fields: [refunds.bookingId], references: [bookings.id] }),
}));

export const tenantAuditLogsRelations = relations(tenantAuditLogs, ({ one }) => ({
  tenant: one(tenants, { fields: [tenantAuditLogs.tenantId], references: [tenants.id] }),
}));

export const creditNotesRelations = relations(creditNotes, ({ one }) => ({
  bill: one(bills, { fields: [creditNotes.billId], references: [bills.id] }),
}));

export const ledgerAccountsRelations = relations(ledgerAccounts, ({ many }) => ({
  entries: many(ledgerEntries),
}));

export const ledgerEntriesRelations = relations(ledgerEntries, ({ one }) => ({
  account: one(ledgerAccounts, { fields: [ledgerEntries.accountId], references: [ledgerAccounts.id] }),
  bill: one(bills, { fields: [ledgerEntries.billId], references: [bills.id] }),
}));

export const paymentsRelations = relations(payments, ({ one }) => ({
  bill: one(bills, { fields: [payments.billId], references: [bills.id] }),
}));

export const staffRelations = relations(staff, ({ one }) => ({
  tenant: one(tenants, { fields: [staff.tenantId], references: [tenants.id] }),
  property: one(properties, { fields: [staff.propertyId], references: [properties.id] }),
}));

export const ingredientsRelations = relations(ingredients, ({ one, many }) => ({
  outlet: one(outlets, { fields: [ingredients.outletId], references: [outlets.id] }),
  recipeItems: many(recipeItems),
}));

export const recipeItemsRelations = relations(recipeItems, ({ one }) => ({
  menuItem: one(menuItems, { fields: [recipeItems.menuItemId], references: [menuItems.id] }),
  ingredient: one(ingredients, { fields: [recipeItems.ingredientId], references: [ingredients.id] }),
}));

export const upiPaymentIntentsRelations = relations(upiPaymentIntents, ({ one }) => ({
  bill: one(bills, { fields: [upiPaymentIntents.billId], references: [bills.id] }),
}));
