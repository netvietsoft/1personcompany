import { NextResponse } from "next/server";
import { checkChairmanPin, getAiProvidersRegistry } from "@/lib/corp-service";
import {
  connectProviderOAuthUrl,
  failoverProviderAgents,
  inspectAllProvidersHealth,
  reportProviderIncident,
  saveEnvKeySecurely,
  selectActiveLiveProvider,
  type ProviderHealthState,
} from "@/lib/provider-health";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const report = await inspectAllProvidersHealth();
    return NextResponse.json({ ok: true, ...report });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    const action = String(body.action || "").toUpperCase();

    if (action === "CONNECT_OAUTH_URL") {
      const providerId = String(body.provider_id || "");
      const authUrl = String(body.auth_url || "").trim();
      const note = String(body.note || "").trim();
      await connectProviderOAuthUrl(providerId, authUrl, note);
      const health = await inspectAllProvidersHealth();
      return NextResponse.json({
        ok: true,
        message: `Đã bật LIVE qua Link Authentication URL cho ${providerId} (không cần API Key).`,
        health,
      });
    }

    if (action === "SELECT_ACTIVE_PROVIDER") {
      const providerId = String(body.provider_id || "");
      const modelId = String(body.model_id || "").trim();
      const selected = await selectActiveLiveProvider(providerId, modelId);
      const health = await inspectAllProvidersHealth();
      return NextResponse.json({
        ok: true,
        selected,
        message: `Đã chọn ${selected.provider_name} (${selected.model_id}) làm AI điều hành chính đang LIVE.`,
        health,
      });
    }

    if (action === "UPDATE_KEY") {
      const providerId = String(body.provider_id || "");
      const apiKey = String(body.api_key || "").trim();
      const baseUrl = String(body.base_url || "").trim();
      const reg = getAiProvidersRegistry();
      const prov = (reg.providers || []).find((p) => p.id === providerId);
      if (!prov || !prov.env_key) {
        return NextResponse.json({ ok: false, error: "Nhà cung cấp không hợp lệ hoặc không dùng API key." }, { status: 400 });
      }
      if (!apiKey) {
        return NextResponse.json({ ok: false, error: "Vui lòng nhập API Key mới." }, { status: 400 });
      }
      saveEnvKeySecurely(prov.env_key, apiKey);
      if (providerId === "muse" && baseUrl) {
        saveEnvKeySecurely("MUSE_API_BASE_URL", baseUrl);
      }
      await reportProviderIncident(providerId, "HEALTHY", `Chủ tịch đã cập nhật mới ${prov.env_key} và khôi phục hoạt động.`);
      const health = await inspectAllProvidersHealth();
      return NextResponse.json({ ok: true, message: `Đã lưu an toàn ${prov.env_key} vào .env.local và bật LIVE cho ${prov.name}.`, health });
    }

    if (action === "FAILOVER") {
      const fromProvider = String(body.from_provider || "");
      const toProvider = String(body.to_provider || "google");
      const toModel = String(body.to_model || "gemini-2.5-flash");
      if (!fromProvider || !toProvider || fromProvider === toProvider) {
        return NextResponse.json({ ok: false, error: "Vui lòng chọn nhà cung cấp nguồn và dự phòng khác nhau." }, { status: 400 });
      }
      const res = await failoverProviderAgents(fromProvider, toProvider, toModel);
      const health = await inspectAllProvidersHealth();
      return NextResponse.json({
        ok: true,
        message: `Đã chuyển nóng ${res.moved_count} nhân sự AI từ ${fromProvider} sang ${toProvider}/${toModel}.`,
        failover: res,
        health,
      });
    }

    if (action === "REPORT_INCIDENT") {
      const providerId = String(body.provider_id || "");
      const status = String(body.status || "TOKEN_EXHAUSTED") as ProviderHealthState;
      const message =
        String(body.message || "").trim() ||
        (status === "AUTH_LOGGED_OUT"
          ? "Phiên đăng nhập (OAuth / Auth URL) đã bị đăng xuất — cần Chủ tịch đăng nhập lại ngay."
          : "API Key đã hết token / vượt hạn mức quota — nhân sự AI đang tạm ngưng.");
      const inc = await reportProviderIncident(providerId, status, message);
      const health = await inspectAllProvidersHealth();
      return NextResponse.json({ ok: true, incident: inc, health });
    }

    if (action === "MARK_HEALTHY") {
      const providerId = String(body.provider_id || "");
      const note = String(body.note || "Đã đăng nhập lại / khôi phục token thành công.");
      await reportProviderIncident(providerId, "HEALTHY", note);
      const health = await inspectAllProvidersHealth();
      return NextResponse.json({ ok: true, message: "Đã xác nhận khôi phục trạng thái ổn định.", health });
    }

    return NextResponse.json({ ok: false, error: `Hành động '${action}' không được hỗ trợ.` }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
