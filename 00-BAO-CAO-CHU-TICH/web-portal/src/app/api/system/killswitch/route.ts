import { NextResponse } from "next/server";
import { checkChairmanPin, getRuntimeMode, getSystemControlState, setEmergencyStop } from "@/lib/corp-service";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    ok: true,
    runtime_mode: getRuntimeMode(),
    control: getSystemControlState(),
  });
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    const control = setEmergencyStop(Boolean(body.emergency_stop), String(body.reason || ""), "Chủ tịch Tony Phạm");
    return NextResponse.json({ ok: true, control });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
