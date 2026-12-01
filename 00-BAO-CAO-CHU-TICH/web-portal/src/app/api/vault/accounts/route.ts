import { NextResponse } from "next/server";
import { checkChairmanPin } from "@/lib/corp-service";
import {
  clearBrowserAccountSession,
  deleteBrowserVaultAccount,
  importBrowserCookiesToVault,
  launchLocalLoginBrowserForAccount,
  listBrowserVaultAccounts,
  saveBrowserVaultAccount,
} from "@/lib/browser-auth-vault";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ ok: true, ...listBrowserVaultAccounts() });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    const action = String(body.action || "SAVE_ACCOUNT").toUpperCase();

    if (action === "SAVE_ACCOUNT") {
      const account = saveBrowserVaultAccount(body.account || body);
      return NextResponse.json({ ok: true, account });
    }

    if (action === "IMPORT_COOKIES") {
      const accountId = String(body.account_id || body.id || "").trim();
      const rawCookies = String(body.cookies_raw || body.cookies || "");
      const res = importBrowserCookiesToVault(accountId, rawCookies);
      return NextResponse.json({ ok: true, ...res });
    }

    if (action === "OPEN_LOGIN_BROWSER") {
      const accountId = String(body.account_id || body.id || "").trim();
      const res = launchLocalLoginBrowserForAccount(accountId);
      return NextResponse.json({ ...res });
    }

    if (action === "CLEAR_SESSION") {
      const accountId = String(body.account_id || body.id || "").trim();
      const account = clearBrowserAccountSession(accountId);
      return NextResponse.json({ ok: true, account });
    }

    if (action === "DELETE_ACCOUNT") {
      const accountId = String(body.account_id || body.id || "").trim();
      const res = deleteBrowserVaultAccount(accountId);
      return NextResponse.json({ ok: true, ...res });
    }

    return NextResponse.json({ ok: false, error: `Action không hợp lệ: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}

export async function DELETE(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const url = new URL(req.url);
    const id = (url.searchParams.get("id") || "").trim();
    if (!id) return NextResponse.json({ ok: false, error: "Thiếu mã tài khoản cần xóa." }, { status: 400 });
    return NextResponse.json({ ok: true, ...deleteBrowserVaultAccount(id) });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
