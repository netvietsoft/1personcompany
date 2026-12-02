/**
 * NextAI Unified Customer Data Hub Service (Shared MySQL `customer_crm` with D:\SetupC\WWW\crm)
 * - Zero breaking schema changes to Prisma tables (`users`, `orders`, `order_items`, `viettel_customers`,
 *   `customer_contact_identities`, `msg_contacts`, `msg_pages`, `store_integrations`, `order_sources`, `rank_configs`).
 * - Adds only `crm_portal_sync_logs` (CREATE TABLE IF NOT EXISTS) for transparent sync audit trail.
 * - Supports LIVE sync from Pancake POS (`pos.pages.fm/api/v1`), Viettel Post (`partner.viettelpost.vn/v2`),
 *   Zalo/Messenger identity merge, and Shopee/TikTok/Zalo batch/CSV import.
 */

import crypto from "crypto";
import fs from "fs";
import type { RowDataPacket } from "mysql2/promise";
import { getCrmMySqlConfig, getCrmPool, probeCrmMySql } from "./db";
import type { DbStatus } from "./types";

export type CustomerHubView =
  | "overview"
  | "pancake"
  | "viettel_post"
  | "zalo_messenger"
  | "shopee_tiktok"
  | "sync_channels";

export interface CustomerSummaryRow {
  id: string;
  name: string;
  phone: string;
  email: string;
  gender: string | null;
  dob: string | null;
  address: string;
  province: string;
  rank: string;
  points: number;
  total_spent: number;
  order_count: number;
  orders_revenue: number;
  channels: string[];
  last_order_at: string | null;
  zalo_user_id: string | null;
  fb_user_id: string | null;
  vtp_cancel_count: number;
  created_at: string;
}

export interface ViettelShipmentRow {
  id: string;
  tracking_code: string;
  order_reference: string | null;
  status: number | null;
  status_name: string | null;
  status_group: "DELIVERED" | "PENDING_RESCUE" | "RETURNING_CANCELLED" | "IN_TRANSIT";
  receiver_fullname: string | null;
  receiver_phone: string | null;
  receiver_address: string | null;
  product_name: string | null;
  cod: number;
  cod_pay_status: string | null;
  cod_pay_status_name: string | null;
  is_returning: boolean;
  return_check: string | null;
  return_note: string | null;
  location_currently: string | null;
  send_date: string | null;
  status_date: string | null;
  updated_at: string;
  phone_cancel_count: number;
}

export interface MsgContactRow {
  id: string;
  page_id: string;
  page_name: string;
  platform: string;
  psid: string;
  name: string;
  phone: string | null;
  gender: string | null;
  dob: string | null;
  avatar_url: string | null;
  linked_user_id: string | null;
  linked_user_rank: string | null;
  linked_total_spent: number;
  updated_at: string;
}

export interface ChannelMetric {
  code: string;
  label: string;
  customers: number;
  orders: number;
  revenue: number;
  integration_active: boolean;
  shop_or_account: string;
  last_synced_at: string | null;
}

export interface SyncLogRow {
  id: string;
  channel: string;
  mode: string;
  status: "SUCCESS" | "PARTIAL" | "NEEDS_CONFIG" | "ERROR";
  fetched_count: number;
  upserted_customers: number;
  upserted_orders: number;
  detail: string;
  actor: string;
  created_at: string;
}

export interface CustomerHubResponse {
  ok: boolean;
  view: CustomerHubView;
  db_status: DbStatus;
  crm_repo_link: string;
  summary: {
    total_customers: number;
    customers_with_phone: number;
    total_orders: number;
    total_revenue: number;
    viettel_shipments: number;
    viettel_pending_rescue: number;
    viettel_returning: number;
    messenger_contacts: number;
    zalo_identities: number;
    shopee_orders: number;
    tiktok_orders: number;
    ranks: Array<{ rank: string; count: number; total_spent: number }>;
    channels: ChannelMetric[];
  };
  pagination: {
    page: number;
    page_size: number;
    total: number;
    total_pages: number;
  };
  customers?: CustomerSummaryRow[];
  viettel_shipments?: ViettelShipmentRow[];
  viettel_summary?: {
    total: number;
    delivered: number;
    pending_rescue: number;
    returning_cancelled: number;
    in_transit: number;
    total_cod: number;
    blacklist_phones: Array<{ phone: string; name: string; cancel_count: number }>;
  };
  messenger_contacts?: MsgContactRow[];
  msg_pages?: Array<{ id: string; name: string; platform: string; external_id: string; contacts_count: number; last_synced_at: string | null }>;
  contact_identities?: Array<{ type: string; count: number }>;
  integrations?: Array<{ platform: string; shop_id: string; is_active: boolean; updated_at: string | null }>;
  order_sources?: Array<{ code: string; name: string; type: string; is_active: boolean }>;
  sync_logs?: SyncLogRow[];
  provinces?: string[];
  error?: string;
}

const VTP_DELIVERED = new Set([501]);
const VTP_PENDING_RESCUE = new Set([505, 506, 507, 509]);
const VTP_RETURNING_CANCELLED = new Set([101, 102, 107, 201, 502, 503, 504, 510, 515, 551]);

function classifyVtpStatus(status: number | null, isReturning: boolean): ViettelShipmentRow["status_group"] {
  if (status !== null && VTP_DELIVERED.has(status)) return "DELIVERED";
  if (status !== null && VTP_PENDING_RESCUE.has(status)) return "PENDING_RESCUE";
  if (isReturning || (status !== null && VTP_RETURNING_CANCELLED.has(status))) return "RETURNING_CANCELLED";
  return "IN_TRANSIT";
}

export function normalizeVietnamPhone(phone?: string | null): string {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("84") && digits.length >= 11) return `0${digits.slice(2)}`;
  if (digits.length === 9) return `0${digits}`;
  return digits;
}

function readLegacyCrmEnvVar(key: string): string {
  if (process.env[key]) return String(process.env[key]).trim();
  const envPath = process.env.CRM_BACKEND_ENV_PATH || "D:\\SetupC\\WWW\\crm\\backend-nestjs\\.env";
  try {
    if (!fs.existsSync(envPath)) return "";
    const raw = fs.readFileSync(envPath, "utf-8");
    const rx = new RegExp(`^\\s*${key}\\s*=\\s*(.+)$`, "m");
    const m = raw.match(rx);
    return m?.[1] ? m[1].trim().replace(/^["']|["']$/g, "") : "";
  } catch {
    return "";
  }
}

async function ensureSyncAuxSchema(): Promise<void> {
  const pool = getCrmPool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS crm_portal_sync_logs (
      id VARCHAR(64) PRIMARY KEY,
      channel VARCHAR(40) NOT NULL,
      mode VARCHAR(40) NOT NULL DEFAULT 'API_LIVE',
      status VARCHAR(24) NOT NULL,
      fetched_count INT NOT NULL DEFAULT 0,
      upserted_customers INT NOT NULL DEFAULT 0,
      upserted_orders INT NOT NULL DEFAULT 0,
      detail TEXT NULL,
      actor VARCHAR(120) NOT NULL DEFAULT 'Chủ tịch Tony Phạm',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_crm_sync_channel_created (channel, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // Ensure standard omnichannel sources exist in order_sources (non-destructive INSERT IGNORE)
  const desiredSources = [
    { code: "ZALO", name: "Zalo OA", type: "integration", color: "#0068ff", sort: 10 },
    { code: "SHOPEE", name: "Shopee", type: "integration", color: "#ee4d2d", sort: 11 },
    { code: "TIKTOK", name: "TikTok Shop", type: "integration", color: "#111827", sort: 12 },
  ];
  for (const s of desiredSources) {
    try {
      await pool.query(
        `INSERT IGNORE INTO order_sources (id, code, name, type, color, is_active, sort_order, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, 1, ?, NOW(), NOW())`,
        [crypto.randomUUID(), s.code, s.name, s.type, s.color, s.sort]
      );
    } catch {
      // Ignore if order_sources table schema differs on fresh/template DB
    }
  }
}

async function recordSyncLog(entry: Omit<SyncLogRow, "id" | "created_at">): Promise<SyncLogRow> {
  const id = `SYNC-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
  try {
    await ensureSyncAuxSchema();
    const pool = getCrmPool();
    await pool.query(
      `INSERT INTO crm_portal_sync_logs (id, channel, mode, status, fetched_count, upserted_customers, upserted_orders, detail, actor, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        id,
        entry.channel,
        entry.mode,
        entry.status,
        entry.fetched_count,
        entry.upserted_customers,
        entry.upserted_orders,
        entry.detail,
        entry.actor,
      ]
    );
  } catch {}
  return { id, ...entry, created_at: new Date().toISOString() };
}

function generateReferralCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 8; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));
  return code;
}

/**
 * Upserts a customer into `users` (dedup by normalized phone / email) compatible 100% with Prisma schema in D:\SetupC\WWW\crm.
 */
async function upsertCrmCustomer(input: {
  phone?: string | null;
  name?: string | null;
  email?: string | null;
  address?: string | null;
  street?: string | null;
  ward?: string | null;
  district?: string | null;
  province?: string | null;
  zaloUserId?: string | null;
  fbUserId?: string | null;
}): Promise<{ id: string; created: boolean }> {
  const pool = getCrmPool();
  const phone = normalizeVietnamPhone(input.phone);
  const email = input.email?.trim().toLowerCase() || null;
  const name = input.name?.trim() || phone || "Khách hàng";

  let existingId: string | null = null;
  if (phone) {
    const alt84 = phone.startsWith("0") ? `84${phone.slice(1)}` : phone;
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id FROM users WHERE phone IN (?, ?) LIMIT 1`,
      [phone, alt84]
    );
    if (rows[0]) existingId = String(rows[0].id);
  }
  if (!existingId && email) {
    const [rows] = await pool.query<RowDataPacket[]>(`SELECT id FROM users WHERE email = ? LIMIT 1`, [email]);
    if (rows[0]) existingId = String(rows[0].id);
  }
  if (!existingId && input.zaloUserId) {
    const [rows] = await pool.query<RowDataPacket[]>(`SELECT id FROM users WHERE zalo_user_id = ? LIMIT 1`, [input.zaloUserId]);
    if (rows[0]) existingId = String(rows[0].id);
  }

  if (existingId) {
    await pool.query(
      `UPDATE users SET
        name = CASE WHEN (name IS NULL OR name = '' OR name = phone) AND ? IS NOT NULL AND ? != '' THEN ? ELSE name END,
        email = COALESCE(email, ?),
        address = COALESCE(NULLIF(address, ''), ?),
        address_street = COALESCE(NULLIF(address_street, ''), ?),
        address_ward = COALESCE(NULLIF(address_ward, ''), ?),
        address_district = COALESCE(NULLIF(address_district, ''), ?),
        address_province = COALESCE(NULLIF(address_province, ''), ?),
        zalo_user_id = COALESCE(zalo_user_id, ?),
        fb_user_id = COALESCE(fb_user_id, ?),
        updatedAt = NOW()
      WHERE id = ?`,
      [
        name,
        name,
        name,
        email,
        input.address || null,
        input.street || null,
        input.ward || null,
        input.district || null,
        input.province || null,
        input.zaloUserId || null,
        input.fbUserId || null,
        existingId,
      ]
    );
    return { id: existingId, created: false };
  }

  const newId = crypto.randomUUID();
  const refCode = generateReferralCode();
  await pool.query(
    `INSERT INTO users (
       id, role, name, email, phone, address, address_street, address_ward, address_district, address_province,
       zalo_user_id, fb_user_id, totalSpent, \`rank\`, points, spin_turns, commission_balance,
       referral_code, onboarding_complete, is_active, createdAt, updatedAt
     ) VALUES (?, 'CUSTOMER', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'MEMBER', 0, 0, 0, ?, 0, 1, NOW(), NOW())`,
    [
      newId,
      name,
      email,
      phone || null,
      input.address || null,
      input.street || null,
      input.ward || null,
      input.district || null,
      input.province || null,
      input.zaloUserId || null,
      input.fbUserId || null,
      refCode,
    ]
  );
  return { id: newId, created: true };
}

async function upsertContactIdentity(
  userId: string,
  type: "PHONE" | "EMAIL" | "ZALO_UID" | "MESSENGER_PSID" | "WHATSAPP_PHONE" | "TIKTOK_UID" | "SHOPEE_UID",
  value: string,
  label?: string | null
): Promise<void> {
  const cleaned = String(value || "").trim();
  if (!cleaned) return;
  const pool = getCrmPool();
  await pool.query(
    `INSERT INTO customer_contact_identities (id, user_id, type, value, label, is_primary, is_verified, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, 1, 1, NOW(), NOW())
     ON DUPLICATE KEY UPDATE label = COALESCE(VALUES(label), label), updatedAt = NOW()`,
    [crypto.randomUUID(), userId, type, cleaned, label || null]
  );
}

/**
 * Main unified query powering the "Data Khách Hàng" menu and all 6 submenus.
 */
export async function getCustomerHubData(params: {
  view?: CustomerHubView;
  search?: string;
  channel?: string;
  rank?: string;
  province?: string;
  vtpGroup?: string;
  page?: number;
  pageSize?: number;
}): Promise<CustomerHubResponse> {
  const view: CustomerHubView = params.view || "overview";
  const page = Math.max(1, Number(params.page || 1));
  const pageSize = Math.min(200, Math.max(10, Number(params.pageSize || 40)));
  const offset = (page - 1) * pageSize;
  const search = (params.search || "").trim();
  const dbStatus = await probeCrmMySql();
  const cfg = getCrmMySqlConfig();

  const emptySummary: CustomerHubResponse["summary"] = {
    total_customers: 0,
    customers_with_phone: 0,
    total_orders: 0,
    total_revenue: 0,
    viettel_shipments: 0,
    viettel_pending_rescue: 0,
    viettel_returning: 0,
    messenger_contacts: 0,
    zalo_identities: 0,
    shopee_orders: 0,
    tiktok_orders: 0,
    ranks: [],
    channels: [],
  };

  if (!dbStatus.connected) {
    return {
      ok: false,
      view,
      db_status: dbStatus,
      crm_repo_link: "D:\\SetupC\\WWW\\crm",
      summary: emptySummary,
      pagination: { page, page_size: pageSize, total: 0, total_pages: 0 },
      error: `Chưa kết nối được MySQL (${cfg.host}:${cfg.port}/${cfg.database}). Hãy bật MySQL Laragon/Docker rồi bấm Làm mới.`,
    };
  }

  const pool = getCrmPool();
  await ensureSyncAuxSchema().catch(() => {});

  // 1. Global summary stats (fast indexed aggregates across customer_crm)
  const [userAggRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total_customers,
            SUM(CASE WHEN phone IS NOT NULL AND phone != '' THEN 1 ELSE 0 END) AS customers_with_phone,
            SUM(CASE WHEN zalo_user_id IS NOT NULL AND zalo_user_id != '' THEN 1 ELSE 0 END) AS has_zalo
     FROM users WHERE role = 'CUSTOMER'`
  );
  const [rankRows] = await pool.query<RowDataPacket[]>(
    `SELECT \`rank\` AS rank_name, COUNT(*) AS cnt, COALESCE(ROUND(SUM(totalSpent), 0), 0) AS spent
     FROM users WHERE role = 'CUSTOMER' GROUP BY \`rank\` ORDER BY cnt DESC`
  );
  const [orderSourceRows] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(UPPER(source), 'OTHER') AS src,
            COUNT(*) AS orders_cnt,
            COUNT(DISTINCT COALESCE(user_id, shipping_phone)) AS cust_cnt,
            COALESCE(ROUND(SUM(total_amount), 0), 0) AS rev
     FROM orders GROUP BY COALESCE(UPPER(source), 'OTHER')`
  );
  const [vtpAggRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN status IN (505,506,507,509) THEN 1 ELSE 0 END) AS pending_rescue,
            SUM(CASE WHEN is_returning = 1 OR status IN (101,102,107,201,502,503,504,510,515,551) THEN 1 ELSE 0 END) AS returning_cnt,
            SUM(CASE WHEN status = 501 THEN 1 ELSE 0 END) AS delivered_cnt,
            COALESCE(ROUND(SUM(cod), 0), 0) AS total_cod,
            MAX(updatedAt) AS last_at
     FROM viettel_customers`
  );
  const [msgAggRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS cnt, MAX(updated_at) AS last_at FROM msg_contacts`
  );
  const [idTypeRows] = await pool.query<RowDataPacket[]>(
    `SELECT type, COUNT(*) AS cnt FROM customer_contact_identities GROUP BY type`
  );
  const [integRows] = await pool.query<RowDataPacket[]>(
    `SELECT platform, COALESCE(shop_id, '') AS shop_id, is_active, updatedAt FROM store_integrations ORDER BY platform ASC`
  );
  const [orderSourcesTableRows] = await pool.query<RowDataPacket[]>(
    `SELECT code, name, type, is_active FROM order_sources ORDER BY sort_order ASC`
  );
  const [provinceRows] = await pool.query<RowDataPacket[]>(
    `SELECT DISTINCT address_province AS prov FROM users
     WHERE role = 'CUSTOMER' AND address_province IS NOT NULL AND address_province != ''
     ORDER BY address_province ASC LIMIT 80`
  );

  const srcMap = new Map<string, { orders: number; customers: number; revenue: number }>();
  let totalOrders = 0;
  let totalRevenue = 0;
  for (const r of orderSourceRows) {
    const code = String(r.src || "OTHER");
    const orders = Number(r.orders_cnt || 0);
    const customers = Number(r.cust_cnt || 0);
    const revenue = Number(r.rev || 0);
    srcMap.set(code, { orders, customers, revenue });
    totalOrders += orders;
    totalRevenue += revenue;
  }

  const integMap = new Map<string, { active: boolean; shop_id: string; updated_at: string | null }>();
  for (const r of integRows) {
    integMap.set(String(r.platform || "").toUpperCase(), {
      active: Boolean(r.is_active),
      shop_id: String(r.shop_id || ""),
      updated_at: r.updatedAt ? new Date(r.updatedAt).toISOString() : null,
    });
  }

  const idTypeMap = new Map<string, number>();
  for (const r of idTypeRows) idTypeMap.set(String(r.type), Number(r.cnt || 0));

  const vtpStats = vtpAggRows[0] || {};
  const msgCount = Number(msgAggRows[0]?.cnt || 0);
  const zaloCount = Number(userAggRows[0]?.has_zalo || 0) + (idTypeMap.get("ZALO_UID") || 0);

  const channels: ChannelMetric[] = [
    {
      code: "PANCAKE",
      label: "Pancake POS",
      customers: srcMap.get("PANCAKE")?.customers || 0,
      orders: srcMap.get("PANCAKE")?.orders || 0,
      revenue: srcMap.get("PANCAKE")?.revenue || 0,
      integration_active: Boolean(integMap.get("PANCAKE")?.active || process.env.PANCAKE_API_KEY),
      shop_or_account: integMap.get("PANCAKE")?.shop_id || process.env.PANCAKE_SHOP_ID || "",
      last_synced_at: integMap.get("PANCAKE")?.updated_at || null,
    },
    {
      code: "VIETTEL",
      label: "Viettel Post",
      customers: Number(vtpStats.total || 0),
      orders: Math.max(Number(vtpStats.total || 0), srcMap.get("VIETTEL")?.orders || 0),
      revenue: Number(vtpStats.total_cod || 0) || srcMap.get("VIETTEL")?.revenue || 0,
      integration_active: Boolean(integMap.get("VIETTELPOST")?.active || process.env.VIETTELPOST_TOKEN),
      shop_or_account: readLegacyCrmEnvVar("VIETTELPOST_USERNAME") || "VTP Partner",
      last_synced_at: vtpStats.last_at ? new Date(vtpStats.last_at).toISOString() : integMap.get("VIETTELPOST")?.updated_at || null,
    },
    {
      code: "ZALO",
      label: "Zalo OA",
      customers: Math.max(zaloCount, srcMap.get("ZALO")?.customers || 0),
      orders: srcMap.get("ZALO")?.orders || 0,
      revenue: srcMap.get("ZALO")?.revenue || 0,
      integration_active: Boolean(integMap.get("ZALO")?.active),
      shop_or_account: integMap.get("ZALO")?.shop_id || "Zalo OA CRM",
      last_synced_at: integMap.get("ZALO")?.updated_at || null,
    },
    {
      code: "MESSENGER",
      label: "Facebook / Messenger",
      customers: msgCount,
      orders: srcMap.get("FACEBOOK")?.orders || 0,
      revenue: srcMap.get("FACEBOOK")?.revenue || 0,
      integration_active: Boolean(integMap.get("META_ADS")?.active || process.env.FACEBOOK_PAGE_ACCESS_TOKEN),
      shop_or_account: "3 Fanpage LIVE",
      last_synced_at: msgAggRows[0]?.last_at ? new Date(msgAggRows[0].last_at).toISOString() : null,
    },
    {
      code: "SHOPEE",
      label: "Shopee",
      customers: Math.max(srcMap.get("SHOPEE")?.customers || 0, idTypeMap.get("SHOPEE_UID") || 0),
      orders: srcMap.get("SHOPEE")?.orders || 0,
      revenue: srcMap.get("SHOPEE")?.revenue || 0,
      integration_active: Boolean(integMap.get("SHOPEE")?.active),
      shop_or_account: integMap.get("SHOPEE")?.shop_id || "Sẵn sàng Import / Webhook",
      last_synced_at: integMap.get("SHOPEE")?.updated_at || null,
    },
    {
      code: "TIKTOK",
      label: "TikTok Shop",
      customers: Math.max(srcMap.get("TIKTOK")?.customers || 0, idTypeMap.get("TIKTOK_UID") || 0),
      orders: srcMap.get("TIKTOK")?.orders || 0,
      revenue: srcMap.get("TIKTOK")?.revenue || 0,
      integration_active: Boolean(integMap.get("TIKTOK")?.active),
      shop_or_account: integMap.get("TIKTOK")?.shop_id || "Sẵn sàng Import / Webhook",
      last_synced_at: integMap.get("TIKTOK")?.updated_at || null,
    },
  ];

  const summary: CustomerHubResponse["summary"] = {
    total_customers: Number(userAggRows[0]?.total_customers || 0),
    customers_with_phone: Number(userAggRows[0]?.customers_with_phone || 0),
    total_orders: totalOrders,
    total_revenue: totalRevenue,
    viettel_shipments: Number(vtpStats.total || 0),
    viettel_pending_rescue: Number(vtpStats.pending_rescue || 0),
    viettel_returning: Number(vtpStats.returning_cnt || 0),
    messenger_contacts: msgCount,
    zalo_identities: zaloCount,
    shopee_orders: srcMap.get("SHOPEE")?.orders || 0,
    tiktok_orders: srcMap.get("TIKTOK")?.orders || 0,
    ranks: rankRows.map((r) => ({
      rank: String(r.rank_name || "MEMBER"),
      count: Number(r.cnt || 0),
      total_spent: Number(r.spent || 0),
    })),
    channels,
  };

  const baseResp: CustomerHubResponse = {
    ok: true,
    view,
    db_status: dbStatus,
    crm_repo_link: "D:\\SetupC\\WWW\\crm",
    summary,
    pagination: { page, page_size: pageSize, total: 0, total_pages: 0 },
    provinces: provinceRows.map((r) => String(r.prov)),
    contact_identities: idTypeRows.map((r) => ({ type: String(r.type), count: Number(r.cnt || 0) })),
  };

  /* -------- VIEW: VIETTEL POST -------- */
  if (view === "viettel_post") {
    const clauses: string[] = [];
    const args: any[] = [];
    if (search) {
      clauses.push("(tracking_code LIKE ? OR receiver_fullname LIKE ? OR receiver_phone LIKE ? OR product_name LIKE ?)");
      const like = `%${search}%`;
      args.push(like, like, like, like);
    }
    if (params.vtpGroup === "DELIVERED") clauses.push("status = 501");
    else if (params.vtpGroup === "PENDING_RESCUE") clauses.push("status IN (505,506,507,509)");
    else if (params.vtpGroup === "RETURNING_CANCELLED")
      clauses.push("(is_returning = 1 OR status IN (101,102,107,201,502,503,504,510,515,551))");
    else if (params.vtpGroup === "IN_TRANSIT")
      clauses.push("(is_returning = 0 AND (status IS NULL OR status NOT IN (501,505,506,507,509,101,102,107,201,502,503,504,510,515,551)))");

    const whereSql = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const [cntRows] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS cnt FROM viettel_customers ${whereSql}`, args);
    const total = Number(cntRows[0]?.cnt || 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT vc.*,
              (SELECT COUNT(*) FROM viettel_customers vc2
               WHERE vc2.receiver_phone IS NOT NULL AND vc2.receiver_phone = vc.receiver_phone
                 AND vc2.status IN (502,503,504,510,515,551)) AS phone_cancel_count
       FROM viettel_customers vc
       ${whereSql}
       ORDER BY COALESCE(vc.send_date, vc.createdAt) DESC
       LIMIT ? OFFSET ?`,
      [...args, pageSize, offset]
    );

    const [blRows] = await pool.query<RowDataPacket[]>(
      `SELECT receiver_phone AS phone, MAX(receiver_fullname) AS name, COUNT(*) AS cancel_count
       FROM viettel_customers
       WHERE receiver_phone IS NOT NULL AND receiver_phone != '' AND status IN (502,503,504,510,515,551)
       GROUP BY receiver_phone ORDER BY cancel_count DESC LIMIT 20`
    );

    const delivered = Number(vtpStats.delivered_cnt || 0);
    const pendingRescue = Number(vtpStats.pending_rescue || 0);
    const returningCancelled = Number(vtpStats.returning_cnt || 0);
    const totalVtp = Number(vtpStats.total || 0);

    return {
      ...baseResp,
      pagination: { page, page_size: pageSize, total, total_pages: Math.ceil(total / pageSize) },
      viettel_summary: {
        total: totalVtp,
        delivered,
        pending_rescue: pendingRescue,
        returning_cancelled: returningCancelled,
        in_transit: Math.max(0, totalVtp - delivered - pendingRescue - returningCancelled),
        total_cod: Number(vtpStats.total_cod || 0),
        blacklist_phones: blRows.map((b) => ({
          phone: String(b.phone || ""),
          name: String(b.name || "Chưa có tên"),
          cancel_count: Number(b.cancel_count || 0),
        })),
      },
      viettel_shipments: rows.map((r) => ({
        id: String(r.id),
        tracking_code: String(r.tracking_code),
        order_reference: r.order_reference ? String(r.order_reference) : null,
        status: r.status !== null && r.status !== undefined ? Number(r.status) : null,
        status_name: r.status_name ? String(r.status_name) : null,
        status_group: classifyVtpStatus(r.status !== null ? Number(r.status) : null, Boolean(r.is_returning)),
        receiver_fullname: r.receiver_fullname ? String(r.receiver_fullname) : null,
        receiver_phone: r.receiver_phone ? String(r.receiver_phone) : null,
        receiver_address: r.receiver_address ? String(r.receiver_address) : null,
        product_name: r.product_name ? String(r.product_name) : null,
        cod: Number(r.cod || 0),
        cod_pay_status: r.cod_pay_status ? String(r.cod_pay_status) : null,
        cod_pay_status_name: r.cod_pay_status_name ? String(r.cod_pay_status_name) : null,
        is_returning: Boolean(r.is_returning),
        return_check: r.return_check ? String(r.return_check) : null,
        return_note: r.return_note ? String(r.return_note) : null,
        location_currently: r.location_currently ? String(r.location_currently) : null,
        send_date: r.send_date ? new Date(r.send_date).toISOString() : null,
        status_date: r.status_date ? new Date(r.status_date).toISOString() : null,
        updated_at: r.updatedAt ? new Date(r.updatedAt).toISOString() : "",
        phone_cancel_count: Number(r.phone_cancel_count || 0),
      })),
    };
  }

  /* -------- VIEW: ZALO & MESSENGER -------- */
  if (view === "zalo_messenger") {
    const clauses: string[] = [];
    const args: any[] = [];
    if (search) {
      clauses.push("(mc.name LIKE ? OR mc.phone LIKE ? OR mc.psid LIKE ? OR mp.name LIKE ?)");
      const like = `%${search}%`;
      args.push(like, like, like, like);
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const [cntRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM msg_contacts mc LEFT JOIN msg_pages mp ON mc.page_id = mp.id ${whereSql}`,
      args
    );
    const total = Number(cntRows[0]?.cnt || 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT mc.id, mc.page_id, COALESCE(mp.name, 'Fanpage') AS page_name, COALESCE(mp.platform, 'META') AS platform,
              mc.psid, mc.name, mc.phone, mc.gender, mc.dob, mc.avatar_url, mc.updated_at,
              u.id AS linked_user_id, u.\`rank\` AS linked_user_rank, COALESCE(u.totalSpent, 0) AS linked_total_spent
       FROM msg_contacts mc
       LEFT JOIN msg_pages mp ON mc.page_id = mp.id
       LEFT JOIN users u ON mc.phone IS NOT NULL AND mc.phone != '' AND u.phone = mc.phone AND u.role = 'CUSTOMER'
       ${whereSql}
       ORDER BY mc.updated_at DESC
       LIMIT ? OFFSET ?`,
      [...args, pageSize, offset]
    );

    const [pages] = await pool.query<RowDataPacket[]>(
      `SELECT mp.id, mp.name, mp.platform, mp.external_id, mp.last_synced_at, COUNT(mc.id) AS contacts_count
       FROM msg_pages mp LEFT JOIN msg_contacts mc ON mc.page_id = mp.id
       GROUP BY mp.id ORDER BY contacts_count DESC`
    );

    return {
      ...baseResp,
      pagination: { page, page_size: pageSize, total, total_pages: Math.ceil(total / pageSize) },
      msg_pages: pages.map((p) => ({
        id: String(p.id),
        name: String(p.name || p.external_id),
        platform: String(p.platform || "META"),
        external_id: String(p.external_id || ""),
        contacts_count: Number(p.contacts_count || 0),
        last_synced_at: p.last_synced_at ? new Date(p.last_synced_at).toISOString() : null,
      })),
      messenger_contacts: rows.map((r) => ({
        id: String(r.id),
        page_id: String(r.page_id),
        page_name: String(r.page_name || "Fanpage"),
        platform: String(r.platform || "META"),
        psid: String(r.psid || ""),
        name: String(r.name || "(Chưa có tên)"),
        phone: r.phone ? String(r.phone) : null,
        gender: r.gender ? String(r.gender) : null,
        dob: r.dob ? new Date(r.dob).toISOString().slice(0, 10) : null,
        avatar_url: r.avatar_url ? String(r.avatar_url) : null,
        linked_user_id: r.linked_user_id ? String(r.linked_user_id) : null,
        linked_user_rank: r.linked_user_rank ? String(r.linked_user_rank) : null,
        linked_total_spent: Number(r.linked_total_spent || 0),
        updated_at: r.updated_at ? new Date(r.updated_at).toISOString() : "",
      })),
    };
  }

  /* -------- VIEW: SYNC & CHANNELS CONFIG -------- */
  if (view === "sync_channels") {
    const [logs] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM crm_portal_sync_logs ORDER BY created_at DESC LIMIT 40`
    );
    return {
      ...baseResp,
      integrations: integRows.map((i) => ({
        platform: String(i.platform),
        shop_id: String(i.shop_id || ""),
        is_active: Boolean(i.is_active),
        updated_at: i.updatedAt ? new Date(i.updatedAt).toISOString() : null,
      })),
      order_sources: orderSourcesTableRows.map((o) => ({
        code: String(o.code),
        name: String(o.name),
        type: String(o.type),
        is_active: Boolean(o.is_active),
      })),
      sync_logs: logs.map((l) => ({
        id: String(l.id),
        channel: String(l.channel),
        mode: String(l.mode),
        status: l.status,
        fetched_count: Number(l.fetched_count || 0),
        upserted_customers: Number(l.upserted_customers || 0),
        upserted_orders: Number(l.upserted_orders || 0),
        detail: String(l.detail || ""),
        actor: String(l.actor || ""),
        created_at: l.created_at ? new Date(l.created_at).toISOString() : "",
      })),
    };
  }

  /* -------- VIEWS: OVERVIEW | PANCAKE | SHOPEE_TIKTOK (Unified Customer List) -------- */
  const clauses: string[] = ["u.role = 'CUSTOMER'"];
  const args: any[] = [];

  if (search) {
    clauses.push("(u.name LIKE ? OR u.phone LIKE ? OR u.email LIKE ? OR u.address LIKE ?)");
    const like = `%${search}%`;
    args.push(like, like, like, like);
  }
  if (params.rank) {
    clauses.push("u.`rank` = ?");
    args.push(params.rank);
  }
  if (params.province) {
    clauses.push("u.address_province = ?");
    args.push(params.province);
  }

  const effectiveChannel =
    view === "pancake"
      ? "PANCAKE"
      : view === "shopee_tiktok"
        ? params.channel && ["SHOPEE", "TIKTOK"].includes(params.channel.toUpperCase())
          ? params.channel.toUpperCase()
          : "SHOPEE_OR_TIKTOK"
        : (params.channel || "").toUpperCase();

  if (effectiveChannel === "SHOPEE_OR_TIKTOK") {
    clauses.push(
      `(EXISTS (SELECT 1 FROM orders o2 WHERE o2.user_id = u.id AND UPPER(o2.source) IN ('SHOPEE','TIKTOK'))
        OR EXISTS (SELECT 1 FROM customer_contact_identities ci WHERE ci.user_id = u.id AND ci.type IN ('SHOPEE_UID','TIKTOK_UID')))`
    );
  } else if (effectiveChannel === "ZALO") {
    clauses.push(
      `(u.zalo_user_id IS NOT NULL OR EXISTS (SELECT 1 FROM orders o2 WHERE o2.user_id = u.id AND UPPER(o2.source) = 'ZALO')
        OR EXISTS (SELECT 1 FROM customer_contact_identities ci WHERE ci.user_id = u.id AND ci.type = 'ZALO_UID'))`
    );
  } else if (effectiveChannel === "VIETTEL") {
    clauses.push(
      `(EXISTS (SELECT 1 FROM orders o2 WHERE o2.user_id = u.id AND UPPER(o2.source) = 'VIETTEL')
        OR EXISTS (SELECT 1 FROM viettel_customers vc WHERE vc.receiver_phone IS NOT NULL AND vc.receiver_phone = u.phone))`
    );
  } else if (effectiveChannel) {
    clauses.push(`EXISTS (SELECT 1 FROM orders o2 WHERE o2.user_id = u.id AND UPPER(o2.source) = ?)`);
    args.push(effectiveChannel);
  }

  const whereSql = `WHERE ${clauses.join(" AND ")}`;
  const [cntRows] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS cnt FROM users u ${whereSql}`, args);
  const total = Number(cntRows[0]?.cnt || 0);

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT u.id, u.name, u.phone, u.email, u.gender, u.dob, u.address, u.address_province,
            u.\`rank\` AS cust_rank, u.points, u.totalSpent, u.zalo_user_id, u.fb_user_id, u.createdAt,
            COUNT(o.id) AS order_count,
            COALESCE(ROUND(SUM(o.total_amount), 0), 0) AS orders_revenue,
            GROUP_CONCAT(DISTINCT UPPER(o.source) ORDER BY o.source SEPARATOR ',') AS sources_csv,
            MAX(o.createdAt) AS last_order_at,
            (SELECT COUNT(*) FROM viettel_customers vc
             WHERE vc.receiver_phone IS NOT NULL AND vc.receiver_phone = u.phone
               AND vc.status IN (502,503,504,510,515,551)) AS vtp_cancel_count
     FROM users u
     LEFT JOIN orders o ON o.user_id = u.id
     ${whereSql}
     GROUP BY u.id
     ORDER BY COALESCE(MAX(o.createdAt), u.createdAt) DESC
     LIMIT ? OFFSET ?`,
    [...args, pageSize, offset]
  );

  return {
    ...baseResp,
    pagination: { page, page_size: pageSize, total, total_pages: Math.ceil(total / pageSize) },
    customers: rows.map((r) => {
      const channelsSet = new Set<string>(
        String(r.sources_csv || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      );
      if (r.zalo_user_id) channelsSet.add("ZALO");
      if (r.fb_user_id) channelsSet.add("FACEBOOK");
      return {
        id: String(r.id),
        name: String(r.name || r.phone || "(Chưa có tên)"),
        phone: String(r.phone || ""),
        email: String(r.email || ""),
        gender: r.gender ? String(r.gender) : null,
        dob: r.dob ? new Date(r.dob).toISOString().slice(0, 10) : null,
        address: String(r.address || ""),
        province: String(r.address_province || ""),
        rank: String(r.cust_rank || "MEMBER"),
        points: Number(r.points || 0),
        total_spent: Number(r.totalSpent || 0),
        order_count: Number(r.order_count || 0),
        orders_revenue: Number(r.orders_revenue || 0),
        channels: Array.from(channelsSet),
        last_order_at: r.last_order_at ? new Date(r.last_order_at).toISOString() : null,
        zalo_user_id: r.zalo_user_id ? String(r.zalo_user_id) : null,
        fb_user_id: r.fb_user_id ? String(r.fb_user_id) : null,
        vtp_cancel_count: Number(r.vtp_cancel_count || 0),
        created_at: r.createdAt ? new Date(r.createdAt).toISOString() : "",
      };
    }),
  };
}

/**
 * Full 360-degree Customer Profile for Modal Drawer
 */
export async function getCustomer360Profile(customerId: string) {
  const pool = getCrmPool();
  const [userRows] = await pool.query<RowDataPacket[]>(
    `SELECT id, name, phone, email, gender, dob, address, address_street, address_ward, address_district,
            address_province, \`rank\` AS cust_rank, points, totalSpent, referral_code, zalo_user_id, fb_user_id,
            createdAt, updatedAt
     FROM users WHERE id = ? LIMIT 1`,
    [customerId]
  );
  const u = userRows[0];
  if (!u) return null;

  const phone = normalizeVietnamPhone(u.phone);
  const [orders] = await pool.query<RowDataPacket[]>(
    `SELECT id, order_code, source, status, payment_status, total_amount, shipping_name, shipping_phone,
            shipping_province, note, createdAt
     FROM orders WHERE user_id = ? ORDER BY createdAt DESC LIMIT 50`,
    [customerId]
  );

  const orderIds = orders.map((o) => String(o.id));
  let itemsByOrder = new Map<string, any[]>();
  if (orderIds.length > 0) {
    const placeholders = orderIds.map(() => "?").join(",");
    const [items] = await pool.query<RowDataPacket[]>(
      `SELECT order_id, product_name, quantity, price, size, color FROM order_items WHERE order_id IN (${placeholders})`,
      orderIds
    );
    for (const it of items) {
      const oid = String(it.order_id);
      if (!itemsByOrder.has(oid)) itemsByOrder.set(oid, []);
      itemsByOrder.get(oid)!.push({
        product_name: it.product_name || "Sản phẩm",
        quantity: Number(it.quantity || 1),
        price: Number(it.price || 0),
        size: it.size || "",
        color: it.color || "",
      });
    }
  }

  const [identities] = await pool.query<RowDataPacket[]>(
    `SELECT id, type, value, label, is_verified, updatedAt AS updated_at FROM customer_contact_identities WHERE user_id = ?`,
    [customerId]
  );

  let vtpShipments: any[] = [];
  let messengerContacts: any[] = [];
  if (phone) {
    const [vRows] = await pool.query<RowDataPacket[]>(
      `SELECT tracking_code, status, status_name, cod, product_name, location_currently, is_returning, send_date, updatedAt
       FROM viettel_customers WHERE receiver_phone = ? ORDER BY COALESCE(send_date, createdAt) DESC LIMIT 20`,
      [phone]
    );
    vtpShipments = vRows.map((v) => ({
      tracking_code: v.tracking_code,
      status: v.status,
      status_name: v.status_name,
      cod: Number(v.cod || 0),
      product_name: v.product_name,
      location_currently: v.location_currently,
      is_returning: Boolean(v.is_returning),
      send_date: v.send_date ? new Date(v.send_date).toISOString() : null,
    }));

    const [mRows] = await pool.query<RowDataPacket[]>(
      `SELECT mc.psid, mc.name, mc.phone, mp.name AS page_name, mc.updated_at
       FROM msg_contacts mc LEFT JOIN msg_pages mp ON mc.page_id = mp.id
       WHERE mc.phone = ? LIMIT 10`,
      [phone]
    );
    messengerContacts = mRows;
  }

  return {
    customer: {
      id: String(u.id),
      name: String(u.name || u.phone || "Khách hàng"),
      phone: String(u.phone || ""),
      email: String(u.email || ""),
      gender: u.gender || null,
      dob: u.dob ? new Date(u.dob).toISOString().slice(0, 10) : null,
      address: String(u.address || [u.address_street, u.address_ward, u.address_district, u.address_province].filter(Boolean).join(", ")),
      province: String(u.address_province || ""),
      rank: String(u.cust_rank || "MEMBER"),
      points: Number(u.points || 0),
      total_spent: Number(u.totalSpent || 0),
      referral_code: String(u.referral_code || ""),
      zalo_user_id: u.zalo_user_id || null,
      fb_user_id: u.fb_user_id || null,
      created_at: u.createdAt ? new Date(u.createdAt).toISOString() : "",
    },
    orders: orders.map((o) => ({
      id: String(o.id),
      order_code: String(o.order_code),
      source: String(o.source || "OTHER"),
      status: String(o.status || "PENDING"),
      payment_status: String(o.payment_status || "UNPAID"),
      total_amount: Number(o.total_amount || 0),
      note: o.note || "",
      created_at: o.createdAt ? new Date(o.createdAt).toISOString() : "",
      items: itemsByOrder.get(String(o.id)) || [],
    })),
    identities,
    viettel_shipments: vtpShipments,
    messenger_contacts: messengerContacts,
    vtp_cancel_count: vtpShipments.filter((v) => v.is_returning || [502, 503, 504, 510, 515, 551].includes(Number(v.status))).length,
  };
}

/**
 * REAL LIVE Channel Sync into shared MySQL `customer_crm` (NEVER fakes sync results — ERR-003!).
 */
export async function syncChannelData(input: {
  channel: "pancake" | "viettel_post" | "zalo_messenger" | "shopee" | "tiktok" | "zalo" | "all";
  days?: number;
  actor?: string;
  importRows?: Array<{
    name?: string;
    phone?: string;
    email?: string;
    address?: string;
    province?: string;
    order_code?: string;
    total_amount?: number;
    channel_uid?: string;
    product_name?: string;
  }>;
}): Promise<{ ok: boolean; results: SyncLogRow[] }> {
  const actor = input.actor || "Chủ tịch Tony Phạm";
  const dbStatus = await probeCrmMySql(true);
  if (!dbStatus.connected) {
    return {
      ok: false,
      results: [
        {
          id: "ERR-DB",
          channel: input.channel.toUpperCase(),
          mode: "API_LIVE",
          status: "ERROR",
          fetched_count: 0,
          upserted_customers: 0,
          upserted_orders: 0,
          detail: dbStatus.detail,
          actor,
          created_at: new Date().toISOString(),
        },
      ],
    };
  }

  await ensureSyncAuxSchema();
  const results: SyncLogRow[] = [];

  const runPancake = async () => {
    const pool = getCrmPool();
    let apiKey = (process.env.PANCAKE_API_KEY || process.env.PANCAKE_API_TOKEN || "").trim();
    let shopId = (process.env.PANCAKE_SHOP_ID || "").trim();

    if (!apiKey || !shopId) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT api_key, shop_id FROM store_integrations WHERE platform = 'PANCAKE' AND is_active = 1 LIMIT 1`
      );
      if (rows[0]) {
        apiKey = apiKey || String(rows[0].api_key || "").trim();
        shopId = shopId || String(rows[0].shop_id || "").trim();
      }
    }

    if (!apiKey || !shopId) {
      results.push(
        await recordSyncLog({
          channel: "PANCAKE",
          mode: "API_LIVE",
          status: "NEEDS_CONFIG",
          fetched_count: 0,
          upserted_customers: 0,
          upserted_orders: 0,
          detail: "Thiếu PANCAKE_API_KEY hoặc PANCAKE_SHOP_ID trong .env.local / store_integrations.",
          actor,
        })
      );
      return;
    }

    const days = Math.min(30, Math.max(1, Number(input.days || 7)));
    const endUnix = Math.floor(Date.now() / 1000);
    const startUnix = endUnix - days * 86400;
    const url = `https://pos.pages.fm/api/v1/shops/${encodeURIComponent(shopId)}/orders?api_key=${encodeURIComponent(apiKey)}&startDateTime=${startUnix}&endDateTime=${endUnix}&page=1&page_size=100`;

    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      const json: any = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(json?.data)) {
        results.push(
          await recordSyncLog({
            channel: "PANCAKE",
            mode: "API_LIVE",
            status: "ERROR",
            fetched_count: 0,
            upserted_customers: 0,
            upserted_orders: 0,
            detail: `Pancake POS trả HTTP ${res.status}: ${String(json?.message || "Không lấy được danh sách đơn").slice(0, 180)}`,
            actor,
          })
        );
        return;
      }

      const orders = json.data as any[];
      let upsertedCust = 0;
      let upsertedOrd = 0;

      for (const o of orders) {
        const phone = normalizeVietnamPhone(o.bill_phone_number || o.customer?.phone_numbers?.[0] || o.shipping_address?.phone_number);
        const name = String(o.bill_full_name || o.customer?.name || o.shipping_address?.full_name || phone || "Khách Pancake").trim();
        const fullAddr = String(o.shipping_address?.full_address || o.shipping_address?.address || "").trim();
        const province = String(o.shipping_address?.province_name || "").trim();
        const ward = String(o.shipping_address?.commune_name || "").trim();
        const district = String(o.shipping_address?.district_name || "").trim();

        let userId: string | null = null;
        if (phone || name) {
          const c = await upsertCrmCustomer({
            phone,
            name,
            email: o.customer?.emails?.[0] || null,
            address: fullAddr || null,
            street: fullAddr || null,
            ward: ward || null,
            district: district || null,
            province: province || null,
          });
          userId = c.id;
          upsertedCust++;
          if (phone) await upsertContactIdentity(c.id, "PHONE", phone, "Pancake POS").catch(() => {});
        }

        const orderCode = `PK-${String(o.id || o.display_id || "")}`;
        const totalAmount = Number(o.total_price_after_sub_discount ?? o.total_price ?? o.cod ?? 0);
        if (orderCode !== "PK-") {
          const [ex] = await pool.query<RowDataPacket[]>(`SELECT id FROM orders WHERE order_code = ? LIMIT 1`, [orderCode]);
          if (ex[0]) {
            await pool.query(
              `UPDATE orders SET user_id = COALESCE(user_id, ?), total_amount = ?, updatedAt = NOW() WHERE id = ?`,
              [userId, totalAmount, ex[0].id]
            );
          } else {
            await pool.query(
              `INSERT INTO orders (id, user_id, order_code, source, shipping_name, shipping_phone, shipping_street, shipping_ward, shipping_province, subtotal, discount_amount, shipping_fee, shipping_discount, total_amount, status, payment_status, createdAt, updatedAt)
               VALUES (?, ?, ?, 'PANCAKE', ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, 'CONFIRMED', 'UNPAID', COALESCE(?, NOW()), NOW())`,
              [
                crypto.randomUUID(),
                userId,
                orderCode,
                name,
                phone || null,
                fullAddr || null,
                ward || null,
                province || null,
                totalAmount,
                totalAmount,
                o.inserted_at ? new Date(o.inserted_at) : null,
              ]
            );
          }
          upsertedOrd++;
        }
      }

      await pool.query(`UPDATE store_integrations SET updatedAt = NOW() WHERE platform = 'PANCAKE'`).catch(() => {});
      results.push(
        await recordSyncLog({
          channel: "PANCAKE",
          mode: "API_LIVE",
          status: "SUCCESS",
          fetched_count: orders.length,
          upserted_customers: upsertedCust,
          upserted_orders: upsertedOrd,
          detail: `Đồng bộ LIVE ${days} ngày gần nhất từ Pancake Shop #${shopId}: đọc ${orders.length} đơn, cập nhật ${upsertedCust} hồ sơ khách & ${upsertedOrd} đơn vào MySQL customer_crm.`,
          actor,
        })
      );
    } catch (err: any) {
      results.push(
        await recordSyncLog({
          channel: "PANCAKE",
          mode: "API_LIVE",
          status: "ERROR",
          fetched_count: 0,
          upserted_customers: 0,
          upserted_orders: 0,
          detail: `Lỗi gọi API Pancake: ${String(err?.message || err).slice(0, 180)}`,
          actor,
        })
      );
    }
  };

  const runViettelPost = async () => {
    const pool = getCrmPool();
    // 1. Link all viettel_customers with receiver_phone into unified `users` table
    const [vtpRows] = await pool.query<RowDataPacket[]>(
      `SELECT tracking_code, receiver_fullname, receiver_phone, receiver_address, cod, status FROM viettel_customers`
    );
    let linkedUsers = 0;
    for (const v of vtpRows) {
      const phone = normalizeVietnamPhone(v.receiver_phone);
      if (!phone) continue;
      const c = await upsertCrmCustomer({
        phone,
        name: v.receiver_fullname ? String(v.receiver_fullname) : phone,
        address: v.receiver_address ? String(v.receiver_address) : null,
      });
      await upsertContactIdentity(c.id, "PHONE", phone, "Viettel Post").catch(() => {});
      linkedUsers++;
    }

    // 2. Try LIVE enrich open shipments via ViettelPost partner API if token or login creds exist
    let token = (process.env.VIETTELPOST_TOKEN || "").trim();
    const apiUrl = (process.env.VIETTELPOST_API_URL || "https://partner.viettelpost.vn/v2").replace(/\/$/, "");
    if (!token) {
      const user = readLegacyCrmEnvVar("VIETTELPOST_USERNAME");
      const pass = readLegacyCrmEnvVar("VIETTELPOST_PASSWORD");
      if (user && pass) {
        try {
          const loginRes = await fetch(`${apiUrl}/user/Login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ USERNAME: user, PASSWORD: pass }),
            signal: AbortSignal.timeout(10_000),
          });
          const loginJson: any = await loginRes.json().catch(() => null);
          if (loginJson?.data?.token) token = String(loginJson.data.token);
        } catch {}
      }
    }

    let enriched = 0;
    if (token) {
      const openShipments = vtpRows.filter((r) => ![501, 504, 107].includes(Number(r.status || 0))).slice(0, 15);
      for (const s of openShipments) {
        try {
          const r = await fetch(`${apiUrl}/order/detail-v2?o=${encodeURIComponent(String(s.tracking_code))}`, {
            headers: { Token: token },
            signal: AbortSignal.timeout(8_000),
          });
          const j: any = await r.json().catch(() => null);
          const d = j?.data;
          if (r.ok && d) {
            await pool.query(
              `UPDATE viettel_customers SET
                receiver_fullname = COALESCE(?, receiver_fullname),
                receiver_phone = COALESCE(?, receiver_phone),
                receiver_address = COALESCE(?, receiver_address),
                product_name = COALESCE(?, product_name),
                detail_enriched_at = NOW(),
                updatedAt = NOW()
               WHERE tracking_code = ?`,
              [
                d.RECEIVER_FULLNAME || null,
                d.RECEIVER_PHONE ? normalizeVietnamPhone(d.RECEIVER_PHONE) : null,
                d.RECEIVER_HOME_NO || d.RECEIVER_ADDRESS || null,
                d.PRODUCT_NAME || null,
                s.tracking_code,
              ]
            );
            enriched++;
          }
        } catch {}
      }
    }

    results.push(
      await recordSyncLog({
        channel: "VIETTEL",
        mode: token ? "API_LIVE" : "DB_MERGE",
        status: "SUCCESS",
        fetched_count: vtpRows.length,
        upserted_customers: linkedUsers,
        upserted_orders: enriched,
        detail: `Đã hợp nhất ${linkedUsers}/${vtpRows.length} vận đơn Viettel Post sang bảng khách hàng users` +
          (token ? ` và đối soát LIVE ${enriched} vận đơn mở qua partner.viettelpost.vn/v2.` : " (chưa có token VTP để enrich thêm vận đơn mở)."),
        actor,
      })
    );
  };

  const runZaloMessenger = async () => {
    const pool = getCrmPool();
    // Link msg_contacts with phone & users with zalo_user_id into customer_contact_identities
    const [mRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, psid, name, phone FROM msg_contacts WHERE phone IS NOT NULL AND phone != ''`
    );
    let linked = 0;
    for (const m of mRows) {
      const phone = normalizeVietnamPhone(m.phone);
      if (!phone) continue;
      const c = await upsertCrmCustomer({ phone, name: m.name || phone });
      await upsertContactIdentity(c.id, "PHONE", phone, "Messenger").catch(() => {});
      if (m.psid) await upsertContactIdentity(c.id, "MESSENGER_PSID", String(m.psid), m.name || "Facebook Page").catch(() => {});
      linked++;
    }
    const [zUsers] = await pool.query<RowDataPacket[]>(
      `SELECT id, name, zalo_user_id FROM users WHERE zalo_user_id IS NOT NULL AND zalo_user_id != ''`
    );
    for (const z of zUsers) {
      await upsertContactIdentity(String(z.id), "ZALO_UID", String(z.zalo_user_id), z.name || "Zalo OA").catch(() => {});
      linked++;
    }
    results.push(
      await recordSyncLog({
        channel: "ZALO_MESSENGER",
        mode: "DB_MERGE",
        status: "SUCCESS",
        fetched_count: mRows.length + zUsers.length,
        upserted_customers: linked,
        upserted_orders: 0,
        detail: `Đã hợp nhất ${mRows.length} liên hệ Messenger có SĐT & ${zUsers.length} Zalo UID vào customer_contact_identities.`,
        actor,
      })
    );
  };

  const runBatchImport = async (channelCode: "SHOPEE" | "TIKTOK" | "ZALO") => {
    const rows = input.importRows || [];
    if (rows.length === 0) {
      results.push(
        await recordSyncLog({
          channel: channelCode,
          mode: "IMPORT_BATCH",
          status: "NEEDS_CONFIG",
          fetched_count: 0,
          upserted_customers: 0,
          upserted_orders: 0,
          detail: `Chưa có API OAuth ${channelCode} hoặc dữ liệu CSV/JSON gửi lên. Hãy dán danh sách khách/đơn ${channelCode} để nhập trực tiếp vào MySQL customer_crm.`,
          actor,
        })
      );
      return;
    }

    const pool = getCrmPool();
    let upCust = 0;
    let upOrd = 0;
    const idType = channelCode === "SHOPEE" ? "SHOPEE_UID" : channelCode === "TIKTOK" ? "TIKTOK_UID" : "ZALO_UID";

    for (const r of rows) {
      const phone = normalizeVietnamPhone(r.phone);
      const name = String(r.name || phone || r.channel_uid || `Khách ${channelCode}`).trim();
      const c = await upsertCrmCustomer({
        phone,
        name,
        email: r.email || null,
        address: r.address || null,
        province: r.province || null,
        zaloUserId: channelCode === "ZALO" && r.channel_uid ? r.channel_uid : null,
      });
      upCust++;
      if (phone) await upsertContactIdentity(c.id, "PHONE", phone, channelCode).catch(() => {});
      if (r.channel_uid) await upsertContactIdentity(c.id, idType, r.channel_uid, name).catch(() => {});

      if (r.order_code || Number(r.total_amount || 0) > 0) {
        const orderCode = (r.order_code || `${channelCode}-${Date.now().toString(36)}-${upOrd}`).trim();
        const amt = Number(r.total_amount || 0);
        const [ex] = await pool.query<RowDataPacket[]>(`SELECT id FROM orders WHERE order_code = ? LIMIT 1`, [orderCode]);
        if (!ex[0]) {
          await pool.query(
            `INSERT INTO orders (id, user_id, order_code, source, shipping_name, shipping_phone, shipping_street, shipping_province, subtotal, discount_amount, shipping_fee, shipping_discount, total_amount, status, payment_status, note, createdAt, updatedAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, 'COMPLETED', 'PAID', ?, NOW(), NOW())`,
            [
              crypto.randomUUID(),
              c.id,
              orderCode,
              channelCode,
              name,
              phone || null,
              r.address || null,
              r.province || null,
              amt,
              amt,
              r.product_name || null,
            ]
          );
          if (amt > 0) {
            await pool.query(`UPDATE users SET totalSpent = totalSpent + ?, updatedAt = NOW() WHERE id = ?`, [amt, c.id]);
          }
          upOrd++;
        }
      }
    }

    results.push(
      await recordSyncLog({
        channel: channelCode,
        mode: "IMPORT_BATCH",
        status: "SUCCESS",
        fetched_count: rows.length,
        upserted_customers: upCust,
        upserted_orders: upOrd,
        detail: `Đã đồng bộ/nhập ${upCust} khách hàng & ${upOrd} đơn ${channelCode} vào MySQL customer_crm.`,
        actor,
      })
    );
  };

  if (input.channel === "pancake") await runPancake();
  else if (input.channel === "viettel_post") await runViettelPost();
  else if (input.channel === "zalo_messenger") await runZaloMessenger();
  else if (input.channel === "shopee") await runBatchImport("SHOPEE");
  else if (input.channel === "tiktok") await runBatchImport("TIKTOK");
  else if (input.channel === "zalo") await runBatchImport("ZALO");
  else if (input.channel === "all") {
    await runPancake();
    await runViettelPost();
    await runZaloMessenger();
  }

  return { ok: true, results };
}

/**
 * Exports filtered customers as UTF-8 BOM CSV for Excel.
 */
export async function exportCustomersCsv(params: {
  view?: CustomerHubView;
  search?: string;
  channel?: string;
  rank?: string;
  province?: string;
}): Promise<string> {
  const data = await getCustomerHubData({
    view: params.view === "viettel_post" || params.view === "zalo_messenger" ? "overview" : params.view || "overview",
    search: params.search,
    channel: params.channel,
    rank: params.rank,
    province: params.province,
    page: 1,
    pageSize: 2000,
  });

  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const headers = [
    "Họ tên",
    "Số điện thoại",
    "Email",
    "Hạng thành viên",
    "Số đơn",
    "Doanh thu đơn (VND)",
    "Tổng chi tiêu tích lũy (VND)",
    "Kênh mua",
    "Tỉnh/Thành phố",
    "Địa chỉ",
    "Số đơn VTP hoàn/hủy",
    "Đơn gần nhất",
  ];
  const lines = [headers.map(esc).join(",")];
  for (const c of data.customers || []) {
    lines.push(
      [
        c.name,
        c.phone,
        c.email,
        c.rank,
        c.order_count,
        c.orders_revenue,
        c.total_spent,
        c.channels.join(" | "),
        c.province,
        c.address,
        c.vtp_cancel_count,
        c.last_order_at ? c.last_order_at.slice(0, 19).replace("T", " ") : "",
      ]
        .map(esc)
        .join(",")
    );
  }
  return "\uFEFF" + lines.join("\r\n");
}
