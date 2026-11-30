import { NextResponse } from "next/server";
import { checkChairmanPin } from "@/lib/corp-service";
import {
  cloneGitHubRepoSafely,
  getAutonomyOverview,
  installSkillToWorkspace,
  searchGitHubReposLive,
  updateDepartmentAutonomyPermission,
} from "@/lib/autonomy-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ ok: true, ...getAutonomyOverview() });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });

  try {
    const body = await req.json();
    const action = body.action;

    if (action === "SEARCH_GITHUB") {
      const result = await searchGitHubReposLive(String(body.query || ""));
      return NextResponse.json(result);
    }

    if (action === "INSTALL_SKILL") {
      if (!body.slug && !body.name) {
        return NextResponse.json({ ok: false, error: "Vui lòng nhập tên hoặc slug của Skill." }, { status: 400 });
      }
      const skill = await installSkillToWorkspace({
        slug: String(body.slug || body.name),
        name: String(body.name || body.slug),
        description: String(body.description || ""),
        instructions_markdown: body.instructions_markdown,
        source_url: body.source_url,
        installed_by: body.installed_by,
        assigned_departments: body.assigned_departments,
      });
      return NextResponse.json({ ok: true, skill });
    }

    if (action === "CLONE_GITHUB_REPO") {
      if (!body.full_name) {
        return NextResponse.json({ ok: false, error: "Vui lòng nhập tên repo GitHub (VD: owner/repo)." }, { status: 400 });
      }
      const repo = cloneGitHubRepoSafely({
        full_name: String(body.full_name),
        html_url: body.html_url,
        license: body.license,
        stars: body.stars,
        purpose: body.purpose,
        assigned_departments: body.assigned_departments,
        installed_by: body.installed_by,
        skip_git_clone: Boolean(body.skip_git_clone),
      });
      return NextResponse.json({ ok: true, repo });
    }

    if (action === "UPDATE_PERMISSION") {
      if (!body.department_id) {
        return NextResponse.json({ ok: false, error: "Thiếu department_id." }, { status: 400 });
      }
      const permission = updateDepartmentAutonomyPermission({
        department_id: String(body.department_id),
        auto_mode: body.auto_mode,
        can_search_install_skills: body.can_search_install_skills,
        can_search_clone_github: body.can_search_clone_github,
        can_connect_external_mcp_api: body.can_connect_external_mcp_api,
        can_pull_external_data: body.can_pull_external_data,
      });
      return NextResponse.json({ ok: true, permission });
    }

    return NextResponse.json({ ok: false, error: `Hành động '${action}' không hợp lệ.` }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
