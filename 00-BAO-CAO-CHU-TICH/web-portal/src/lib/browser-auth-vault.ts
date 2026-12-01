import crypto from "crypto";
import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import { getGroupRoot, readJsonSafe, writeJsonSafe } from "./corp-service";
import { slugifyVietnamese } from "./seo-routes";

export interface BrowserVaultAccountStored {
  id: string;
  platform: string;
  label: string;
  login_url: string;
  username: string;
  password_enc?: string;
  totp_secret_enc?: string;
  notes?: string;
  preferred_auth_mode: "COOKIE_SESSION" | "CREDENTIALS_AUTO" | "HYBRID";
  username_selector?: string;
  password_selector?: string;
  submit_selector?: string;
  updated_at: string;
  last_login_verified_at?: string;
}

export interface BrowserVaultAccountView {
  id: string;
  platform: string;
  label: string;
  login_url: string;
  username: string;
  has_password: boolean;
  has_totp: boolean;
  notes: string;
  preferred_auth_mode: "COOKIE_SESSION" | "CREDENTIALS_AUTO" | "HYBRID";
  has_cookie_session: boolean;
  cookie_count: number;
  cookie_updated_at: string | null;
  has_chrome_profile: boolean;
  session_status: "COOKIE_LIVE" | "CREDENTIALS_READY" | "PROFILE_SAVED" | "NOT_CONFIGURED";
  storage_state_rel: string;
  chrome_profile_rel: string;
  updated_at: string;
  last_login_verified_at: string | null;
}

const DEFAULT_PLATFORM_TEMPLATES: Array<Omit<BrowserVaultAccountStored, "updated_at">> = [
  {
    id: "facebook",
    platform: "facebook",
    label: "Facebook / Meta Business",
    login_url: "https://www.facebook.com/login",
    username: "",
    notes: "Dùng cho AI Agent soi đối thủ (Fanpage/Photos), kiểm tra bài đăng, tương tác Fanpage & Meta Ads.",
    preferred_auth_mode: "HYBRID",
    username_selector: 'input[name="email"]',
    password_selector: 'input[name="pass"]',
    submit_selector: 'button[name="login"]',
  },
  {
    id: "pancake",
    platform: "pancake",
    label: "Pancake CRM / POS",
    login_url: "https://pages.fm/",
    username: "",
    notes: "Quản lý hội thoại khách hàng, đơn chốt Page, gắn thẻ & đồng bộ tồn kho.",
    preferred_auth_mode: "HYBRID",
  },
  {
    id: "shopee",
    platform: "shopee",
    label: "Shopee Kênh Người Bán",
    login_url: "https://banhang.shopee.vn/",
    username: "",
    notes: "Đọc đơn hàng, tồn kho sàn, đánh giá sản phẩm và đối soát doanh thu Shopee.",
    preferred_auth_mode: "HYBRID",
  },
  {
    id: "tiktok",
    platform: "tiktok",
    label: "TikTok Shop Seller Center",
    login_url: "https://seller-vn.tiktok.com/",
    username: "",
    notes: "Theo dõi đơn TikTok Shop, affiliate, livestream & hiệu suất video.",
    preferred_auth_mode: "HYBRID",
  },
  {
    id: "viettel-post",
    platform: "viettel-post",
    label: "Viettel Post",
    login_url: "https://viettelpost.vn/",
    username: "",
    notes: "Tra cứu hành trình vận đơn, phát hiện đơn giao thất bại/hoàn sớm & đối soát COD.",
    preferred_auth_mode: "HYBRID",
  },
];

function nowStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function getSessionsRoot(): string {
  const dir = path.join(getGroupRoot(), "00-TAI-NGUYEN-TAP-DOAN", "TOOLS", "BROWSER_SESSIONS");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getVaultFilePath(): string {
  return path.join(getSessionsRoot(), "auth_vault.enc.json");
}

function getVaultKey(): Buffer {
  const envSecret = (process.env.NEXTAI_VAULT_SECRET || "").trim();
  if (envSecret) {
    return crypto.createHash("sha256").update(envSecret).digest();
  }
  const keyFile = path.join(getSessionsRoot(), ".vault.key");
  if (fs.existsSync(keyFile)) {
    const raw = fs.readFileSync(keyFile, "utf-8").trim();
    if (raw.length >= 32) {
      return crypto.createHash("sha256").update(raw).digest();
    }
  }
  const generated = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(keyFile, generated, { encoding: "utf-8", mode: 0o600 });
  return crypto.createHash("sha256").update(generated).digest();
}

function encryptSecret(plain: string): string {
  const clean = (plain || "").trim();
  if (!clean) return "";
  const key = getVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${enc.toString("base64")}`;
}

export function decryptSecret(encStr: string | undefined): string {
  if (!encStr || !encStr.startsWith("v1:")) return "";
  try {
    const [, ivB64, tagB64, dataB64] = encStr.split(":");
    const key = getVaultKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    const dec = Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]);
    return dec.toString("utf8");
  } catch {
    return "";
  }
}

function ensurePlaywrightAuthRunnerScript(): string {
  const runnerPath = path.join(getGroupRoot(), "00-TAI-NGUYEN-TAP-DOAN", "TOOLS", "playwright_auth_runner.mjs");
  if (fs.existsSync(runnerPath)) return runnerPath;
  const script = `#!/usr/bin/env node
/**
 * NextAI Authenticated Playwright Runner (Server + Local PC)
 * Automatically loads saved storage_state.json (cookies) or persistent chrome_profile,
 * optionally signs in with AES-256-GCM encrypted vault credentials if session expired,
 * and stops safely if CAPTCHA / 2FA checkpoint is detected (never bypasses anti-bot gates).
 *
 * Usage:
 *   node playwright_auth_runner.mjs --platform facebook --url "https://www.facebook.com/Camelliavnn/photos" --out-screenshot "out.png"
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sessionsRoot = path.join(__dirname, "BROWSER_SESSIONS");

function parseArgs(argv) {
  const out = { platform: "facebook", url: "", outScreenshot: "", headless: true };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--platform" && argv[i + 1]) out.platform = argv[++i];
    else if (k === "--url" && argv[i + 1]) out.url = argv[++i];
    else if (k === "--out-screenshot" && argv[i + 1]) out.outScreenshot = argv[++i];
    else if (k === "--headed") out.headless = false;
  }
  return out;
}

function loadVaultKey() {
  const envSecret = (process.env.NEXTAI_VAULT_SECRET || "").trim();
  if (envSecret) return crypto.createHash("sha256").update(envSecret).digest();
  const keyFile = path.join(sessionsRoot, ".vault.key");
  if (!fs.existsSync(keyFile)) return null;
  const raw = fs.readFileSync(keyFile, "utf-8").trim();
  return crypto.createHash("sha256").update(raw).digest();
}

function decryptVal(encStr, key) {
  if (!encStr || !key || !encStr.startsWith("v1:")) return "";
  try {
    const [, ivB64, tagB64, dataB64] = encStr.split(":");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.url) {
    console.error(JSON.stringify({ ok: false, error: "Missing --url" }));
    process.exit(1);
  }
  let playwright;
  try {
    playwright = await import("playwright");
  } catch {
    console.error(JSON.stringify({ ok: false, error: "Chưa cài gói npm 'playwright'. Chạy: npm i -g playwright" }));
    process.exit(2);
  }

  const platDir = path.join(sessionsRoot, args.platform);
  const statePath = path.join(platDir, "storage_state.json");
  const vaultPath = path.join(sessionsRoot, "auth_vault.enc.json");
  fs.mkdirSync(platDir, { recursive: true });

  let account = null;
  if (fs.existsSync(vaultPath)) {
    const vault = JSON.parse(fs.readFileSync(vaultPath, "utf-8"));
    account = (vault.accounts || []).find((a) => a.id === args.platform || a.platform === args.platform) || null;
  }

  const browser = await playwright.chromium.launch({ headless: args.headless });
  const contextOptions = {
    viewport: { width: 1440, height: 960 },
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  };
  if (fs.existsSync(statePath)) {
    contextOptions.storageState = statePath;
  }

  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();

  try {
    await page.goto(args.url, { waitUntil: "domcontentloaded", timeout: 35000 });
    await page.waitForTimeout(2200);

    const curUrl = page.url();
    const needsLogin = /login|signin|checkpoint|auth/i.test(curUrl);
    if (needsLogin && account && account.username && account.password_enc) {
      const key = loadVaultKey();
      const pass = decryptVal(account.password_enc, key);
      if (pass && account.username_selector && account.password_selector) {
        const uEl = await page.$(account.username_selector);
        const pEl = await page.$(account.password_selector);
        if (uEl && pEl) {
          await uEl.fill(account.username);
          await pEl.fill(pass);
          if (account.submit_selector) {
            await page.click(account.submit_selector);
          } else {
            await pEl.press("Enter");
          }
          await page.waitForTimeout(4500);
          const afterUrl = page.url();
          if (/checkpoint|captcha|two_step|verify/i.test(afterUrl)) {
            if (args.outScreenshot) {
              fs.mkdirSync(path.dirname(args.outScreenshot), { recursive: true });
              await page.screenshot({ path: args.outScreenshot, fullPage: false });
            }
            console.log(JSON.stringify({
              ok: false,
              needs_human_verification: true,
              url: afterUrl,
              message: "Trang web yêu cầu xác minh 2FA/Checkpoint/CAPTCHA. Chủ tịch vui lòng nạp Cookie JSON mới hoặc đăng nhập 1 lần tại Kho Tài Khoản AI."
            }));
            await browser.close();
            return;
          }
          await context.storageState({ path: statePath });
          await page.goto(args.url, { waitUntil: "domcontentloaded", timeout: 35000 });
          await page.waitForTimeout(2000);
        }
      }
    }

    if (args.outScreenshot) {
      fs.mkdirSync(path.dirname(args.outScreenshot), { recursive: true });
      await page.screenshot({ path: args.outScreenshot, fullPage: false });
    }
    const title = await page.title();
    const finalUrl = page.url();
    const imgSrcs = await page.$$eval("img", (imgs) =>
      imgs
        .map((im) => ({ src: im.src, w: im.naturalWidth, h: im.naturalHeight, alt: im.alt || "" }))
        .filter((x) => x.src && x.src.startsWith("http") && x.w >= 200)
        .slice(0, 20)
    );
    await context.storageState({ path: statePath });
    console.log(JSON.stringify({ ok: true, platform: args.platform, title, url: finalUrl, images_found: imgSrcs.length, images: imgSrcs, screenshot: args.outScreenshot || null }));
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
  process.exit(1);
});
`;
  fs.mkdirSync(path.dirname(runnerPath), { recursive: true });
  fs.writeFileSync(runnerPath, script, "utf-8");
  return runnerPath;
}

function loadVaultStore(): { updated_at: string; accounts: BrowserVaultAccountStored[] } {
  const p = getVaultFilePath();
  const data = readJsonSafe<{ updated_at: string; accounts: BrowserVaultAccountStored[] }>(p, {
    updated_at: nowStr(),
    accounts: [],
  });
  if (!Array.isArray(data.accounts) || data.accounts.length === 0) {
    const seeded = {
      updated_at: nowStr(),
      accounts: DEFAULT_PLATFORM_TEMPLATES.map((t) => ({ ...t, updated_at: nowStr() })),
    };
    writeJsonSafe(p, seeded);
    return seeded;
  }
  return data;
}

function getPlatformStoragePaths(id: string) {
  const root = getGroupRoot();
  const slug = slugifyVietnamese(id) || "custom";
  const platDir = path.join(getSessionsRoot(), slug);
  const stateAbs = path.join(platDir, "storage_state.json");
  const profileAbs = path.join(platDir, "chrome_profile");
  return {
    slug,
    platDir,
    stateAbs,
    profileAbs,
    stateRel: path.relative(root, stateAbs).replace(/\\/g, "/"),
    profileRel: path.relative(root, profileAbs).replace(/\\/g, "/"),
  };
}

function toView(a: BrowserVaultAccountStored): BrowserVaultAccountView {
  const paths = getPlatformStoragePaths(a.id);
  let hasCookie = false;
  let cookieCount = 0;
  let cookieUpdatedAt: string | null = null;
  if (fs.existsSync(paths.stateAbs)) {
    try {
      const st = fs.statSync(paths.stateAbs);
      const parsed = JSON.parse(fs.readFileSync(paths.stateAbs, "utf-8"));
      const list = Array.isArray(parsed.cookies) ? parsed.cookies : [];
      cookieCount = list.length;
      hasCookie = cookieCount > 0;
      const d = st.mtime;
      const p = (n: number) => String(n).padStart(2, "0");
      cookieUpdatedAt = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    } catch {}
  }

  const hasProfile = fs.existsSync(paths.profileAbs) && fs.readdirSync(paths.profileAbs).length > 0;
  const hasPassword = Boolean(a.password_enc);
  const hasTotp = Boolean(a.totp_secret_enc);

  let sessionStatus: BrowserVaultAccountView["session_status"] = "NOT_CONFIGURED";
  if (hasCookie) sessionStatus = "COOKIE_LIVE";
  else if (hasProfile) sessionStatus = "PROFILE_SAVED";
  else if (a.username && hasPassword) sessionStatus = "CREDENTIALS_READY";

  return {
    id: a.id,
    platform: a.platform,
    label: a.label,
    login_url: a.login_url,
    username: a.username || "",
    has_password: hasPassword,
    has_totp: hasTotp,
    notes: a.notes || "",
    preferred_auth_mode: a.preferred_auth_mode || "HYBRID",
    has_cookie_session: hasCookie,
    cookie_count: cookieCount,
    cookie_updated_at: cookieUpdatedAt,
    has_chrome_profile: hasProfile,
    session_status: sessionStatus,
    storage_state_rel: paths.stateRel,
    chrome_profile_rel: paths.profileRel,
    updated_at: a.updated_at || "",
    last_login_verified_at: a.last_login_verified_at || null,
  };
}

export function listBrowserVaultAccounts(): {
  runner_script_rel: string;
  accounts: BrowserVaultAccountView[];
  summary: {
    total: number;
    cookie_live: number;
    credentials_ready: number;
    profile_saved: number;
  };
} {
  const runnerAbs = ensurePlaywrightAuthRunnerScript();
  const store = loadVaultStore();
  const views = store.accounts.map(toView);
  return {
    runner_script_rel: path.relative(getGroupRoot(), runnerAbs).replace(/\\/g, "/"),
    accounts: views,
    summary: {
      total: views.length,
      cookie_live: views.filter((v) => v.session_status === "COOKIE_LIVE").length,
      credentials_ready: views.filter((v) => v.has_password && v.username).length,
      profile_saved: views.filter((v) => v.has_chrome_profile).length,
    },
  };
}

export function saveBrowserVaultAccount(input: {
  id?: string;
  platform?: string;
  label: string;
  login_url: string;
  username?: string;
  password?: string;
  totp_secret?: string;
  notes?: string;
  preferred_auth_mode?: "COOKIE_SESSION" | "CREDENTIALS_AUTO" | "HYBRID";
  username_selector?: string;
  password_selector?: string;
  submit_selector?: string;
}): BrowserVaultAccountView {
  const label = (input.label || "").trim();
  const loginUrl = (input.login_url || "").trim();
  if (!label) throw new Error("Vui lòng nhập Tên nền tảng / Website.");
  if (!loginUrl || !/^https?:\/\//i.test(loginUrl)) {
    throw new Error("URL đăng nhập phải bắt đầu bằng http:// hoặc https://");
  }

  const store = loadVaultStore();
  const id = (input.id || "").trim() || slugifyVietnamese(input.platform || label) || `site-${Date.now().toString(36)}`;
  const idx = store.accounts.findIndex((a) => a.id === id);
  const existing = idx >= 0 ? store.accounts[idx] : null;

  const updated: BrowserVaultAccountStored = {
    id,
    platform: (input.platform || existing?.platform || id).trim(),
    label,
    login_url: loginUrl,
    username: (input.username ?? existing?.username ?? "").trim(),
    password_enc: input.password && input.password.trim()
      ? encryptSecret(input.password)
      : existing?.password_enc,
    totp_secret_enc: input.totp_secret && input.totp_secret.trim()
      ? encryptSecret(input.totp_secret)
      : existing?.totp_secret_enc,
    notes: (input.notes ?? existing?.notes ?? "").trim(),
    preferred_auth_mode: input.preferred_auth_mode || existing?.preferred_auth_mode || "HYBRID",
    username_selector: input.username_selector ?? existing?.username_selector,
    password_selector: input.password_selector ?? existing?.password_selector,
    submit_selector: input.submit_selector ?? existing?.submit_selector,
    updated_at: nowStr(),
    last_login_verified_at: existing?.last_login_verified_at,
  };

  if (idx >= 0) store.accounts[idx] = updated;
  else store.accounts.push(updated);
  store.updated_at = nowStr();
  writeJsonSafe(getVaultFilePath(), store);
  ensurePlaywrightAuthRunnerScript();
  return toView(updated);
}

function normalizeSameSite(val: unknown): "Strict" | "Lax" | "None" {
  const low = String(val || "").toLowerCase();
  if (low === "strict") return "Strict";
  if (low === "none" || low === "no_restriction") return "None";
  return "Lax";
}

export function importBrowserCookiesToVault(accountId: string, rawInput: string): {
  account: BrowserVaultAccountView;
  imported_count: number;
} {
  const store = loadVaultStore();
  const idx = store.accounts.findIndex((a) => a.id === accountId);
  if (idx < 0) throw new Error(`Không tìm thấy nền tảng '${accountId}' trong Kho Tài Khoản.`);
  const acc = store.accounts[idx];
  const raw = (rawInput || "").trim();
  if (!raw) throw new Error("Vui lòng dán nội dung Cookie JSON (từ Cookie-Editor / EditThisCookie / Playwright) hoặc chuỗi Cookie header.");

  let defaultDomain = ".facebook.com";
  try {
    const u = new URL(acc.login_url);
    defaultDomain = u.hostname.startsWith("www.") ? u.hostname.slice(3) : `.${u.hostname}`;
  } catch {}

  let cookies: any[] = [];
  let origins: any[] = [];

  if (raw.startsWith("{") || raw.startsWith("[")) {
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("Chuỗi JSON không hợp lệ. Vui lòng xuất nguyên vẹn JSON từ tiện ích Cookie-Editor / EditThisCookie.");
    }
    const rawArr = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.cookies)
        ? parsed.cookies
        : [];
    if (Array.isArray(parsed.origins)) origins = parsed.origins;

    cookies = rawArr
      .filter((c: any) => c && c.name && c.value !== undefined)
      .map((c: any) => ({
        name: String(c.name),
        value: String(c.value),
        domain: String(c.domain || defaultDomain),
        path: String(c.path || "/"),
        expires: Number.isFinite(Number(c.expires ?? c.expirationDate)) ? Number(c.expires ?? c.expirationDate) : -1,
        httpOnly: Boolean(c.httpOnly),
        secure: c.secure !== false,
        sameSite: normalizeSameSite(c.sameSite),
      }));
  } else {
    // Support raw "c_user=123; xs=abc; ..." cookie header string!
    cookies = raw
      .split(";")
      .map((pair) => pair.trim())
      .filter(Boolean)
      .map((pair) => {
        const eq = pair.indexOf("=");
        if (eq <= 0) return null;
        return {
          name: pair.slice(0, eq).trim(),
          value: pair.slice(eq + 1).trim(),
          domain: defaultDomain,
          path: "/",
          expires: -1,
          httpOnly: false,
          secure: true,
          sameSite: "Lax" as const,
        };
      })
      .filter(Boolean);
  }

  if (cookies.length === 0) {
    throw new Error("Không trích xuất được cookie hợp lệ nào từ dữ liệu bạn vừa dán.");
  }

  const paths = getPlatformStoragePaths(acc.id);
  fs.mkdirSync(paths.platDir, { recursive: true });
  writeJsonSafe(paths.stateAbs, { cookies, origins });

  acc.last_login_verified_at = nowStr();
  acc.updated_at = nowStr();
  store.accounts[idx] = acc;
  store.updated_at = nowStr();
  writeJsonSafe(getVaultFilePath(), store);

  return { account: toView(acc), imported_count: cookies.length };
}

export function launchLocalLoginBrowserForAccount(accountId: string): {
  ok: boolean;
  launched: boolean;
  detail: string;
  chrome_profile_rel: string;
} {
  const store = loadVaultStore();
  const acc = store.accounts.find((a) => a.id === accountId);
  if (!acc) throw new Error(`Không tìm thấy nền tảng '${accountId}'.`);

  const paths = getPlatformStoragePaths(acc.id);
  fs.mkdirSync(paths.profileAbs, { recursive: true });

  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          path.join(process.env.LOCALAPPDATA || "", "Google\\Chrome\\Application\\chrome.exe"),
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        ]
      : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];

  const exe = candidates.find((p) => p && fs.existsSync(p));
  if (!exe) {
    return {
      ok: false,
      launched: false,
      detail:
        "Máy chủ hiện không có Chrome giao diện (Headless Server). Vui lòng dùng nút 'Nạp Cookie JSON' ngay trên Web/Mobile để lưu phiên đăng nhập cho AI Agent.",
      chrome_profile_rel: paths.profileRel,
    };
  }

  try {
    const child = spawn(
      exe,
      [
        `--user-data-dir=${paths.profileAbs}`,
        "--no-first-run",
        "--no-default-browser-check",
        acc.login_url,
      ],
      { detached: true, stdio: "ignore", windowsHide: false }
    );
    child.unref();
    return {
      ok: true,
      launched: true,
      detail: `Đã mở trình duyệt đăng nhập riêng cho ${acc.label}. Chủ tịch chỉ cần đăng nhập 1 lần (kể cả 2FA/Checkpoint) — phiên sẽ được lưu vĩnh viễn vào hồ sơ AI để Playwright/Agents dùng tự động về sau.`,
      chrome_profile_rel: paths.profileRel,
    };
  } catch (err: any) {
    return {
      ok: false,
      launched: false,
      detail: `Không mở được trình duyệt cục bộ: ${err?.message || err}`,
      chrome_profile_rel: paths.profileRel,
    };
  }
}

export function clearBrowserAccountSession(accountId: string): BrowserVaultAccountView {
  const store = loadVaultStore();
  const idx = store.accounts.findIndex((a) => a.id === accountId);
  if (idx < 0) throw new Error(`Không tìm thấy nền tảng '${accountId}'.`);
  const paths = getPlatformStoragePaths(accountId);
  if (fs.existsSync(paths.stateAbs)) {
    try {
      fs.unlinkSync(paths.stateAbs);
    } catch {}
  }
  store.accounts[idx].last_login_verified_at = undefined;
  store.accounts[idx].updated_at = nowStr();
  writeJsonSafe(getVaultFilePath(), store);
  return toView(store.accounts[idx]);
}

export function deleteBrowserVaultAccount(accountId: string): { deleted_id: string } {
  const store = loadVaultStore();
  const before = store.accounts.length;
  store.accounts = store.accounts.filter((a) => a.id !== accountId);
  if (store.accounts.length === before) throw new Error(`Không tìm thấy tài khoản '${accountId}'.`);
  store.updated_at = nowStr();
  writeJsonSafe(getVaultFilePath(), store);
  const paths = getPlatformStoragePaths(accountId);
  if (fs.existsSync(paths.stateAbs)) {
    try {
      fs.unlinkSync(paths.stateAbs);
    } catch {}
  }
  return { deleted_id: accountId };
}
