import { NextResponse } from "next/server";
import {
  controlNextAiDaemon,
  getSystemSettings,
  probeHostAndProviders,
  saveSystemSettings,
} from "@/lib/system-settings-service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const refresh = url.searchParams.get("refresh") === "1";
    const settings = getSystemSettings();
    const host = await probeHostAndProviders(refresh);
    return NextResponse.json({ ok: true, settings, host });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const action = String(body.action || "SAVE_SETTINGS").toUpperCase();

    if (action === "START_DAEMON") {
      const result = await controlNextAiDaemon("START");
      const host = await probeHostAndProviders(false);
      return NextResponse.json({ ok: result.ok, message: result.message, settings: getSystemSettings(), host });
    }

    if (action === "STOP_DAEMON") {
      const result = await controlNextAiDaemon("STOP");
      const host = await probeHostAndProviders(false);
      return NextResponse.json({ ok: result.ok, message: result.message, settings: getSystemSettings(), host });
    }

    if (action === "RESTART_DAEMON") {
      const result = await controlNextAiDaemon("RESTART");
      const host = await probeHostAndProviders(false);
      return NextResponse.json({ ok: result.ok, message: result.message, settings: getSystemSettings(), host });
    }

    if (action === "HIBERNATE_SESSIONS") {
      const result = await controlNextAiDaemon("HIBERNATE_SESSIONS", String(body.session_key || ""));
      const host = await probeHostAndProviders(false);
      return NextResponse.json({ ok: result.ok, message: result.message, settings: getSystemSettings(), host });
    }

    if (action === "RESET_SESSIONS") {
      const result = await controlNextAiDaemon("RESET_SESSIONS", String(body.session_key || ""));
      const host = await probeHostAndProviders(false);
      return NextResponse.json({ ok: result.ok, message: result.message, settings: getSystemSettings(), host });
    }

    if (action === "CHECK_DAEMON" || action === "PROBE" || action === "REFRESH_CLI_MODELS") {
      const host = await probeHostAndProviders(true);
      return NextResponse.json({
        ok: true,
        message: `Đã quét trực tiếp từ CLI dưới máy: ${host.live_cli_providers_count} hãng LIVE · ${host.total_discovered_models} model sẵn sàng.`,
        settings: getSystemSettings(),
        host,
      });
    }

    if (action === "TOGGLE_PROVIDER") {
      const providerId = String(body.provider_id || "").trim();
      const enabled = Boolean(body.enabled);
      if (!providerId) {
        return NextResponse.json({ ok: false, error: "Thiếu provider_id." }, { status: 400 });
      }
      const current = getSystemSettings();
      const updated = saveSystemSettings({
        enabled_providers: {
          ...current.enabled_providers,
          [providerId]: enabled,
        },
      });
      const host = await probeHostAndProviders(false);
      return NextResponse.json({
        ok: true,
        message: `Đã ${enabled ? "bật" : "tắt"} nhà cung cấp ${providerId}.`,
        settings: updated,
        host,
      });
    }

    // Default: SAVE_SETTINGS
    const patch = body.settings && typeof body.settings === "object" ? body.settings : body;
    const validEfforts = ["low", "medium", "high", "xhigh", "max", "ultra"];
    const updated = saveSystemSettings({
      language: patch.language === "en" ? "en" : patch.language === "vi" ? "vi" : undefined,
      theme_density: patch.theme_density === "comfortable" ? "comfortable" : patch.theme_density === "compact" ? "compact" : undefined,
      chat_font_scale: patch.chat_font_scale === "large" ? "large" : patch.chat_font_scale === "normal" ? "normal" : undefined,
      send_shortcut: patch.send_shortcut === "Ctrl+Enter" ? "Ctrl+Enter" : patch.send_shortcut === "Enter" ? "Enter" : undefined,
      default_send_mode: patch.default_send_mode === "queue" ? "queue" : patch.default_send_mode === "steer" ? "steer" : undefined,
      execution_engine_mode:
        patch.execution_engine_mode === "NEXTAI_DAEMON" ||
        patch.execution_engine_mode === "DIRECT_CLI_API" ||
        patch.execution_engine_mode === "AUTO"
          ? patch.execution_engine_mode
          : undefined,
      default_provider: typeof patch.default_provider === "string" ? patch.default_provider : undefined,
      default_model: typeof patch.default_model === "string" ? patch.default_model : undefined,
      default_effort: validEfforts.includes(String(patch.default_effort)) ? patch.default_effort : undefined,
      default_permission:
        patch.default_permission === "full-access" ||
        patch.default_permission === "standard" ||
        patch.default_permission === "read-only"
          ? patch.default_permission
          : undefined,
      auto_open_reports_new_tab:
        typeof patch.auto_open_reports_new_tab === "boolean" ? patch.auto_open_reports_new_tab : undefined,
      hide_internal_logs_in_reports:
        typeof patch.hide_internal_logs_in_reports === "boolean" ? patch.hide_internal_logs_in_reports : undefined,
      enabled_providers: patch.enabled_providers && typeof patch.enabled_providers === "object" ? patch.enabled_providers : undefined,
    });
    const host = await probeHostAndProviders(false);
    return NextResponse.json({
      ok: true,
      message: "Đã lưu cấu hình hệ thống.",
      settings: updated,
      host,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
