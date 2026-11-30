const state = {
  overview: null,
  selectedDeptId: null,
  selectedDeptDetail: null,
  handoffs: null,
  knowledge: null,
};

function esc(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function showToast(msg, isError = false) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.style.borderColor = isError ? "#ef4444" : "#38bdf8";
  el.classList.remove("hidden");
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add("hidden"), 4200);
}

async function apiGet(url) {
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function apiPost(url, payload) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload || {}),
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function statusPillClass(st) {
  const s = String(st || "").toUpperCase();
  if (["ACTIVE", "HEALTHY", "ONLINE", "ON_TRACK", "CLEAN", "PASS", "READY", "APPROVED", "LIVE_DAEMON", "LIVE", "ACCEPTED", "DELIVERED_TO_MKT"].includes(s)) return "pill-ok";
  if (["CRITICAL", "CRITICAL_ALERT", "OFF_TRACK", "FAIL", "REJECTED", "MISSING_OR_OFFLINE"].includes(s)) return "pill-err";
  if (["PAUSED", "AT_RISK", "PENDING", "WATCH_STANDBY", "ATTENTION_REQUIRED", "STANDBY_WAIT_WIFI_PAIR", "CLI_INSTALLED_DAEMON_STOPPED", "OPEN"].includes(s)) return "pill-warn";
  return "pill-info";
}

function switchTab(tabName) {
  document.querySelectorAll(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabName));
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${tabName}`));
  const titles = {
    executive: "Báo Cáo Điều Hành Riêng Của Chủ Tịch",
    departments: "Sơ Đồ Tập Đoàn — Theo Dõi Phòng Ban & Từng AI Agent",
    intervene: "Trung Tâm Can Thiệp Tức Thời Đa Kênh (Web / ao / paseo / CLI)",
    handoffs: "Liên Thông Liên Phòng Ban (Không Dẫm Chân Nhau)",
    knowledge: "Hệ Thống Thông Tin Chung & Chưng Cất Lỗi / Quy Trình",
    blueprint: "Nhà Máy Nhân Bản Công Ty Mẫu 1 Người",
  };
  document.getElementById("pageTitle").textContent = titles[tabName] || "NextAI Group";
  if (tabName === "handoffs") loadHandoffs();
  if (tabName === "knowledge") loadKnowledge();
}

async function loadOverview() {
  const data = await apiGet("/api/overview");
  state.overview = data;
  const rep = data.executive_report;
  const k = rep.executive_kpis;

  document.getElementById("brandName").textContent = rep.company_name || "NextAI";
  document.getElementById("chairmanName").textContent = rep.chairman?.name || "Tony Phạm";
  document.getElementById("topbarMeta").textContent =
    `${rep.legal_display_name} · Cập nhật: ${rep.generated_at} · ${k.total_orchestrators} Orchestrators · ${k.active_ai_agents}/${k.total_ai_agents} AI Agents (${k.agent_limit})`;

  renderExecKpis(k);
  renderEscalations(rep.escalations || []);
  renderAudit(rep.independent_audit || {});
  renderGroupKpis(rep.group_kpis || []);
  renderToolsHealth(rep.system_tool_health || [], rep.dispatch_adapters || {});
  renderRecentInterventions(rep.recent_interventions || []);
  renderQuickDeptList(rep.department_reports_summary || []);
  renderOrgTree(rep.department_reports_summary || []);
  populateDepartmentSelectors(rep.department_reports_summary || [], data.industry_presets || {});

  if (!state.selectedDeptId && rep.department_reports_summary?.length) {
    const defaultDept = rep.department_reports_summary.find((d) => d.department_id === "orch-marketing") || rep.department_reports_summary[0];
    await selectDepartment(defaultDept.department_id);
  } else if (state.selectedDeptId) {
    await selectDepartment(state.selectedDeptId);
  }
}

function renderExecKpis(k) {
  const cards = [
    { label: "Orchestrator Phòng/Khối", value: `${k.active_orchestrators}/${k.total_orchestrators}`, sub: `${k.paused_orchestrators} đang tạm dừng` },
    { label: "Tổng AI Agents", value: `${k.active_ai_agents}/${k.total_ai_agents}`, sub: `Chính sách: ${k.agent_limit}` },
    { label: "KPI Tập Đoàn TB", value: `${k.group_kpi_avg_pct}%`, sub: "Phân bổ đồng bộ xuống phòng" },
    { label: "Escalation Chờ Duyệt", value: k.pending_escalations, sub: "Cần Chủ tịch bấm quyết" },
    { label: "Ban Giám Sát Độc Lập", value: k.audit_verdict, sub: `${k.audit_findings_count} điểm lưu ý` },
    { label: "Tri Thức Chưng Cất", value: `${k.distilled_errors_count} / ${k.proven_playbooks_count}`, sub: "Lỗi tránh lặp / Quy trình mẫu" },
  ];
  document.getElementById("execKpiCards").innerHTML = cards
    .map((c) => `<div class="kpi-card"><div class="kpi-label">${esc(c.label)}</div><div class="kpi-value">${esc(c.value)}</div><div class="kpi-sub">${esc(c.sub)}</div></div>`)
    .join("");
}

function renderEscalations(list) {
  const pending = list.filter((e) => e.status === "PENDING").length;
  const badge = document.getElementById("pendingEscBadge");
  badge.textContent = `${pending} chờ duyệt`;
  badge.className = `pill ${pending > 0 ? "pill-warn" : "pill-ok"}`;

  if (!list.length) {
    document.getElementById("escalationsContainer").innerHTML = `<p class="muted">Không có Escalation nào.</p>`;
    return;
  }
  document.getElementById("escalationsContainer").innerHTML = list
    .map((e) => `
      <div class="item-box">
        <div class="item-box-head">
          <div><code>${esc(e.escalation_id)}</code> <b>${esc(e.title || e.from_agent)}</b></div>
          <span class="pill ${statusPillClass(e.status)}">${esc(e.status)}</span>
        </div>
        <div class="muted" style="margin-bottom:6px;">Từ: ${esc(e.from_agent)} (${esc(e.from_department)})</div>
        <div style="margin-bottom:8px;">${esc(e.question)}</div>
        ${e.chairman_decision_note ? `<div class="muted">📝 Ghi chú Chủ tịch: ${esc(e.chairman_decision_note)}</div>` : ""}
        <div class="btn-row" style="margin-top:8px;">
          <button class="btn btn-success btn-sm" onclick="handleEscalation('${esc(e.escalation_id)}','APPROVED')">✓ Phê duyệt (APPROVE)</button>
          <button class="btn btn-danger btn-sm" onclick="handleEscalation('${esc(e.escalation_id)}','REJECTED')">✕ Từ chối (REJECT)</button>
          <button class="btn btn-secondary btn-sm" onclick="jumpToIntervene('${esc(e.from_department)}')">⚡ Can thiệp phòng này</button>
        </div>
      </div>
    `)
    .join("");
}

window.handleEscalation = async function (escId, decision) {
  const note = prompt(`Nhập ghi chú của Chủ tịch cho quyết định ${decision} (${escId}) (có thể để trống):`, "");
  if (note === null) return;
  try {
    await apiPost("/api/escalations/resolve", { escalation_id: escId, decision, note });
    showToast(`Đã ghi nhận quyết định ${decision} cho ${escId}.`);
    await loadOverview();
  } catch (err) {
    showToast(err.message, true);
  }
};

function renderAudit(audit) {
  const badge = document.getElementById("auditVerdictBadge");
  badge.textContent = audit.overall_verdict || "UNKNOWN";
  badge.className = `pill ${statusPillClass(audit.overall_verdict)}`;

  const checksHtml = (audit.checks_passed || [])
    .map((c) => `<div style="margin-bottom:4px; color:#86efac; font-size:0.84rem;">✓ ${esc(c)}</div>`)
    .join("");

  const findingsHtml = (audit.findings || []).length
    ? (audit.findings || [])
        .map((f) => `
          <div class="item-box">
            <div class="item-box-head">
              <b>${esc(f.title)}</b>
              <span class="pill ${statusPillClass(f.severity)}">${esc(f.severity)}</span>
            </div>
            <div class="muted">${esc((f.details || []).join(" · "))}</div>
            <div style="margin-top:4px; color:#fde047; font-size:0.82rem;">👉 ${esc(f.recommended_action)}</div>
          </div>
        `)
        .join("")
    : `<div class="item-box"><span class="pill pill-ok">SẠCH 100%</span> Không có cảnh báo nghiêm trọng.</div>`;

  document.getElementById("auditContainer").innerHTML = `<div style="margin-bottom:10px;">${checksHtml}</div>${findingsHtml}`;
}

function renderGroupKpis(kpis) {
  document.getElementById("groupKpisContainer").innerHTML = kpis
    .map((k) => {
      const pct = Math.min(100, Math.round(((Number(k.current) || 0) / (Number(k.target) || 1)) * 100));
      return `
        <div class="item-box">
          <div class="item-box-head">
            <div><code>${esc(k.id)}</code> <b>${esc(k.name)}</b> <span class="muted">(${esc(k.owner_department)})</span></div>
            <div><b>${esc(k.current)}/${esc(k.target)} ${esc(k.unit)}</b> <span class="pill ${statusPillClass(k.status)}">${esc(k.status)}</span></div>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
        </div>
      `;
    })
    .join("");
}

function renderToolsHealth(tools, adapters) {
  const adapterHtml = Object.entries(adapters)
    .map(([key, a]) => `<div class="item-box" style="margin-bottom:6px;"><div class="item-box-head"><b>${esc(a.label || key)}</b><span class="pill ${statusPillClass(a.status)}">${esc(a.status)}</span></div></div>`)
    .join("");
  document.getElementById("adapterCardsBox").innerHTML = adapterHtml;

  const rows = tools
    .map((t) => `<tr><td><b>${esc(t.tool)}</b></td><td><span class="pill ${statusPillClass(t.status)}">${esc(t.status)}</span></td><td>${esc(t.detail)}</td></tr>`)
    .join("");
  document.getElementById("toolsHealthContainer").innerHTML = `<table><thead><tr><th>Công cụ</th><th>Trạng thái</th><th>Chi tiết đo thực tế</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderRecentInterventions(items) {
  if (!items.length) {
    document.getElementById("recentInterventionsContainer").innerHTML = `<p class="muted">Chưa có lệnh can thiệp nào được gửi. Chủ tịch có thể thao tác trực tiếp tại tab Phòng Ban hoặc Can Thiệp Đa Kênh.</p>`;
    return;
  }
  document.getElementById("recentInterventionsContainer").innerHTML = items
    .map((i) => `
      <div class="item-box">
        <div class="item-box-head">
          <div><code>${esc(i.intervention_id)}</code> <b>${esc(i.action)}</b> → ${esc(i.department_name || i.department_id)}</div>
          <span class="pill pill-info">${esc(i.adapter)}</span>
        </div>
        <div>${esc(i.message)}</div>
        <div class="muted" style="margin-top:4px;">${esc(i.timestamp)} · Mục tiêu: ${esc(i.agent_id)} · ${esc(i.dispatch_result?.dispatch_status || "")}</div>
      </div>
    `)
    .join("");
}

function renderQuickDeptList(depts) {
  document.getElementById("quickDeptList").innerHTML = depts
    .map((d) => `
      <button class="quick-dept-item" onclick="openDeptTab('${esc(d.department_id)}')">
        <span>${d.parent_id === "orch-ceo" ? "↳ " : ""}${esc(d.department_name)}</span>
        <span class="quick-dept-count">${d.agents_summary.active}/${d.agents_summary.total}</span>
      </button>
    `)
    .join("");
}

window.openDeptTab = async function (deptId) {
  switchTab("departments");
  await selectDepartment(deptId);
};

function renderOrgTree(depts) {
  document.getElementById("orgTreeContainer").innerHTML = depts
    .map((d) => {
      const isChild = d.parent_id === "orch-ceo";
      const selected = d.department_id === state.selectedDeptId ? "selected" : "";
      return `
        <div class="tree-node ${isChild ? "child" : ""} ${selected}" onclick="selectDepartment('${esc(d.department_id)}')">
          <div class="item-box-head" style="margin-bottom:4px;">
            <b>${esc(d.department_name)}</b>
            <span class="pill ${statusPillClass(d.status === "PAUSED" ? "PAUSED" : d.health)}">${esc(d.status === "PAUSED" ? "PAUSED" : d.health)}</span>
          </div>
          <div class="muted">
            <code>${esc(d.department_id)}</code> · 🤖 ${d.agents_summary.active}/${d.agents_summary.total} Agents · 📊 KPI ${d.kpi_summary.avg_progress_pct}%
          </div>
        </div>
      `;
    })
    .join("");
}

window.selectDepartment = async function (deptId) {
  state.selectedDeptId = deptId;
  if (state.overview) renderOrgTree(state.overview.executive_report.department_reports_summary || []);
  const res = await apiGet(`/api/department/${encodeURIComponent(deptId)}`);
  state.selectedDeptDetail = res.department;
  renderDepartmentDetail(res.department);
};

function renderDepartmentDetail(d) {
  const m = d.manifest || {};
  const rep = d.report || {};
  const agents = m.agents || [];
  const isPaused = m.status === "PAUSED";

  const kpiRows = (d.kpi?.kpis || [])
    .map((k) => {
      const pct = Math.min(100, Math.round(((Number(k.current) || 0) / (Number(k.target) || 1)) * 100));
      return `
        <div class="item-box">
          <div class="item-box-head">
            <div><code>${esc(k.id)}</code> <b>${esc(k.name)}</b></div>
            <div><b>${esc(k.current)}/${esc(k.target)} ${esc(k.unit)}</b> <span class="pill ${statusPillClass(k.status)}">${esc(k.status)}</span></div>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
        </div>
      `;
    })
    .join("");

  const resRows = (d.resources?.allocated_resources || [])
    .map((r) => `<li><b>${esc(r.name)}</b> <span class="pill pill-info">${esc(r.type)}</span> — <span class="muted">${esc(r.notes || r.note || "")}</span></li>`)
    .join("") || `<li class="muted">Chưa có tài nguyên riêng.</li>`;

  const toolRows = (d.tools?.tools || [])
    .map((t) => `<li><b>${esc(t.name)}</b> <code>${esc(t.path)}</code></li>`)
    .join("") || `<li class="muted">Dùng bộ công cụ chung Tập đoàn.</li>`;

  const delRows = (d.deliverables?.deliverables || [])
    .map((x) => `<li><b>${esc(x.name)}</b> <span class="pill ${statusPillClass(x.status)}">${esc(x.status)}</span> · <code>${esc(x.path)}</code></li>`)
    .join("") || `<li class="muted">Chưa có sản phẩm bàn giao.</li>`;

  const dirRows = (d.directives?.directives || []).slice(0, 5)
    .map((x) => `<div class="item-box"><div><code>${esc(x.directive_id)}</code> <b>[${esc(x.action)}]</b> (${esc(x.adapter)}) — ${esc(x.message)}</div><div class="muted">${esc(x.issued_at)} · ${esc(x.status)}</div></div>`)
    .join("") || `<p class="muted">Chưa có chỉ thị can thiệp nào.</p>`;

  const agentRows = agents
    .map((a) => `
      <tr class="agent-row" data-search="${esc((a.id + " " + a.name + " " + a.role + " " + a.team + " " + a.task).toLowerCase())}">
        <td><code>${esc(a.id)}</code></td>
        <td><b>${esc(a.name)}</b><div class="muted">${esc(a.role)}</div></td>
        <td>${esc(a.team || "")}</td>
        <td><code>${esc(a.model_tier || "")}</code></td>
        <td><span class="pill ${statusPillClass(a.status || "ACTIVE")}">${esc(a.status || "ACTIVE")}</span></td>
        <td>${esc(a.task || "")}</td>
        <td>
          <div class="btn-row">
            <button class="btn btn-secondary btn-sm" onclick="toggleAgent('${esc(m.id)}','${esc(a.id)}')">${a.status === "PAUSED" ? "▶ Bật" : "⏸ Dừng"}</button>
            <button class="btn btn-primary btn-sm" onclick="jumpToIntervene('${esc(m.id)}','${esc(a.id)}')">⚡ Lệnh</button>
          </div>
        </td>
      </tr>
    `)
    .join("");

  document.getElementById("deptDetailContainer").innerHTML = `
    <div class="card card-accent-blue">
      <div class="card-head">
        <div>
          <h2>${esc(m.name || d.registry.name)} <code>${esc(m.id)}</code></h2>
          <div class="muted">${esc(m.orchestrator?.name || "")} · Báo cáo lên: <b>${esc(m.reports_to)}</b> · Chính sách Agent: <b>KHÔNG GIỚI HẠN (${agents.length} hiện tại)</b></div>
        </div>
        <span class="pill ${statusPillClass(m.status)}">${esc(m.status)}</span>
      </div>
      <p>${esc(m.mission || "")}</p>
      <div class="btn-row" style="margin-top:10px;">
        <button class="btn btn-primary btn-sm" onclick="jumpToIntervene('${esc(m.id)}')">⚡ Gửi Chỉ Thị / Can Thiệp Ngay</button>
        <button class="btn btn-secondary btn-sm" onclick="quickActionDept('${esc(m.id)}','RUN_DO_SMART_THINGS','Chủ tịch kích hoạt chạy chu trình phòng ban ngay')">▶ Chạy Chu Trình Phòng</button>
        <button class="btn ${isPaused ? "btn-success" : "btn-danger"} btn-sm" onclick="quickActionDept('${esc(m.id)}','${isPaused ? "RESUME" : "PAUSE"}','Chủ tịch ${isPaused ? "mở hoạt động lại" : "tạm dừng khẩn cấp"} phòng ban')">${isPaused ? "▶ Mở Lại Phòng" : "⏸ Tạm Dừng Khẩn Cấp"}</button>
        <button class="btn btn-secondary btn-sm" onclick="quickActionDept('${esc(m.id)}','AUDIT_NOW','Chủ tịch yêu cầu Ban Giám sát kiểm toán đột xuất phòng này')">🛡️ Kiểm Toán Đột Xuất</button>
        <button class="btn btn-success btn-sm" onclick="openAddAgentModal('${esc(m.id)}')">➕ Thêm AI Agent (Không Giới Hạn)</button>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>🤖 Danh Sách Toàn Bộ AI Agents Trong Phòng (${agents.length} Agents)</h2>
        <input id="agentSearchInput" placeholder="Tìm theo tên, vai trò, nhóm..." oninput="filterAgentRows(this.value)" style="min-width:240px;" />
      </div>
      <div style="overflow-x:auto;">
        <table>
          <thead><tr><th>ID</th><th>Tên &amp; Vai trò</th><th>Nhóm</th><th>Model</th><th>Trạng thái</th><th>Nhiệm vụ</th><th>Thao tác Chủ tịch</th></tr></thead>
          <tbody>${agentRows}</tbody>
        </table>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <h2>📊 KPI Phòng Ban (TB ${rep.kpi_summary?.avg_progress_pct ?? 0}%)</h2>
        ${kpiRows}
      </div>
      <div class="card">
        <h2>📜 Chỉ Thị Chủ Tịch Gửi Tới Phòng</h2>
        ${dirRows}
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <h2>📦 Tài Nguyên Được Tập Đoàn Phân Phát</h2>
        <ul>${resRows}</ul>
        <h2 style="margin-top:14px;">🛠️ Công Cụ &amp; Skills Của Phòng</h2>
        <ul>${toolRows}</ul>
      </div>
      <div class="card">
        <h2>✅ Sản Phẩm Hoàn Thiện (`SAN-PHAM/`)</h2>
        <ul>${delRows}</ul>
        <h2 style="margin-top:14px;">🚧 Ranh Giới Sở Hữu (Chống Dẫm Chân)</h2>
        <div class="muted"><b>Sở hữu (owns):</b> ${esc((m.owns || []).join(", "))}</div>
        <div class="muted" style="margin-top:6px;"><b>Cấm vượt quyền:</b> ${esc((m.forbidden || []).join(" "))}</div>
      </div>
    </div>
  `;
}

window.filterAgentRows = function (q) {
  const term = (q || "").trim().toLowerCase();
  document.querySelectorAll(".agent-row").forEach((tr) => {
    tr.style.display = !term || tr.dataset.search.includes(term) ? "" : "none";
  });
};

window.toggleAgent = async function (deptId, agentId) {
  try {
    const res = await apiPost("/api/agents/toggle", { department_id: deptId, agent_id: agentId });
    showToast(`Agent ${res.agent.name} đã chuyển sang ${res.agent.status}.`);
    await loadOverview();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.quickActionDept = async function (deptId, action, message) {
  try {
    const res = await apiPost("/api/intervene", { department_id: deptId, action, message, adapter: "local" });
    showToast(`Đã thực thi [${action}] cho ${deptId} (${res.dispatch.dispatch_status}).`);
    await loadOverview();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.openAddAgentModal = function (deptId) {
  document.getElementById("agDeptId").value = deptId;
  document.getElementById("addAgentModal").classList.remove("hidden");
};

window.jumpToIntervene = async function (deptId, agentId = "") {
  switchTab("intervene");
  const sel = document.getElementById("ivDeptSelect");
  sel.value = deptId;
  await refreshInterveneAgentSelect(deptId, agentId);
};

async function refreshInterveneAgentSelect(deptId, preselectAgentId = "") {
  const agSel = document.getElementById("ivAgentSelect");
  agSel.innerHTML = `<option value="">— Toàn bộ Phòng ban / Orchestrator —</option>`;
  if (!deptId) return;
  try {
    const res = await apiGet(`/api/department/${encodeURIComponent(deptId)}`);
    const agents = res.department?.manifest?.agents || [];
    agents.forEach((a) => {
      const opt = document.createElement("option");
      opt.value = a.id;
      opt.textContent = `${a.id} — ${a.name} (${a.status})`;
      if (a.id === preselectAgentId) opt.selected = true;
      agSel.appendChild(opt);
    });
  } catch {}
}

function populateDepartmentSelectors(depts, presets) {
  const opts = depts.map((d) => `<option value="${esc(d.department_id)}">${esc(d.department_name)} (${esc(d.department_id)})</option>`).join("");
  for (const id of ["ivDeptSelect", "errDept", "pbDept"]) {
    const el = document.getElementById(id);
    if (!el) continue;
    const prev = el.value;
    el.innerHTML = opts;
    if (prev) el.value = prev;
  }
  const bpSel = document.getElementById("bpPreset");
  if (bpSel && !bpSel.options.length) {
    bpSel.innerHTML = Object.entries(presets)
      .map(([k, v]) => `<option value="${esc(k)}">${esc(v.label)}</option>`)
      .join("");
  }
}

async function loadHandoffs() {
  const data = await apiGet("/api/handoffs");
  state.handoffs = data;
  document.getElementById("contractsPrinciple").textContent = data.contracts_meta?.principle || "";
  const rows = (data.contracts_meta?.contracts || [])
    .map((c) => `
      <tr>
        <td><code>${esc(c.contract_id)}</code></td>
        <td><b>${esc(c.from_department)}</b></td>
        <td><b>${esc(c.to_department)}</b></td>
        <td><span class="pill pill-info">${esc(c.artifact_type)}</span></td>
        <td>${esc(c.description)}</td>
        <td style="color:#fde68a;">${esc(c.no_overlap_rule)}</td>
      </tr>
    `)
    .join("");
  document.getElementById("contractsTableContainer").innerHTML = `<table><thead><tr><th>Mã</th><th>Phòng Giao</th><th>Phòng Nhận</th><th>Loại Đầu Ra</th><th>Nội dung Liên kết</th><th>Quy tắc Không Dẫm Chân</th></tr></thead><tbody>${rows}</tbody></table>`;

  const hCards = (data.handoffs || [])
    .map((h) => `
      <div class="item-box">
        <div class="item-box-head">
          <div><code>${esc(h.handoff_id)}</code> <b>${esc(h.title)}</b></div>
          <span class="pill ${statusPillClass(h.status)}">${esc(h.status)}</span>
        </div>
        <div class="muted">${esc(h.from_department)} ➔ ${esc(h.to_department)} · Hợp đồng: <code>${esc(h.contract_id)}</code> · File: <code>${esc(h.deliverable_path)}</code></div>
      </div>
    `)
    .join("") || `<p class="muted">Chưa có phiếu bàn giao nào.</p>`;
  document.getElementById("handoffsListContainer").innerHTML = hCards;
}

async function loadKnowledge() {
  const data = await apiGet("/api/knowledge");
  state.knowledge = data;
  document.getElementById("visionContent").textContent = data.vision_markdown || "";

  const errHtml = (data.errors_registry?.errors || [])
    .map((e) => `
      <div class="item-box">
        <div class="item-box-head">
          <div><code>${esc(e.id)}</code> <b>${esc(e.title)}</b></div>
          <span class="pill ${statusPillClass(e.severity)}">${esc(e.severity)}</span>
        </div>
        <div class="muted">Phòng: ${esc(e.department)}</div>
        <div style="margin-top:4px;"><b>Triệu chứng:</b> ${esc(e.symptom)}</div>
        <div style="margin-top:4px; color:#86efac;"><b>Guardrail (Kế thừa công ty mới):</b> ${esc(e.guardrail)}</div>
      </div>
    `)
    .join("");
  document.getElementById("errorsListContainer").innerHTML = errHtml;

  const pbHtml = (data.playbooks_registry?.playbooks || [])
    .map((p) => `
      <div class="item-box">
        <div class="item-box-head">
          <div><code>${esc(p.id)}</code> <b>${esc(p.name)}</b></div>
          <span class="pill pill-ok">${esc(p.category)}</span>
        </div>
        <div class="muted">Sở hữu: ${esc(p.owner_department)}</div>
        <div style="margin-top:4px;">${esc(p.summary)}</div>
        <div style="margin-top:4px; color:#38bdf8;"><b>Hiệu quả:</b> ${esc(p.expected_impact)}</div>
      </div>
    `)
    .join("");
  document.getElementById("playbooksListContainer").innerHTML = pbHtml;
}

function wireEvents() {
  document.querySelectorAll(".nav-btn").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
  document.querySelectorAll(".subtab-btn").forEach((b) =>
    b.addEventListener("click", () => {
      document.querySelectorAll(".subtab-btn").forEach((x) => x.classList.toggle("active", x === b));
      document.querySelectorAll(".subtab-panel").forEach((p) => p.classList.toggle("active", p.id === `subtab-${b.dataset.subtab}`));
    })
  );

  document.getElementById("btnSyncAll").addEventListener("click", async () => {
    try {
      await apiPost("/api/sync", { run_marketing_runner: false });
      await loadOverview();
      showToast("Đã đồng bộ toàn bộ 9 Orchestrator & Kiểm toán độc lập.");
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById("btnSyncWithMkt").addEventListener("click", async () => {
    try {
      await apiPost("/api/sync", { run_marketing_runner: true });
      await loadOverview();
      showToast("Đã chạy chu trình Phòng Marketing 34+ Agents & đồng bộ toàn Tập đoàn.");
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById("ivDeptSelect").addEventListener("change", (e) => refreshInterveneAgentSelect(e.target.value));
  document.getElementById("ivActionSelect").addEventListener("change", (e) => {
    document.getElementById("ivExtraKpiBox").classList.toggle("hidden", e.target.value !== "ADJUST_KPI");
  });

  document.getElementById("interveneForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      department_id: document.getElementById("ivDeptSelect").value,
      agent_id: document.getElementById("ivAgentSelect").value || null,
      action: document.getElementById("ivActionSelect").value,
      adapter: document.getElementById("ivAdapterSelect").value,
      message: document.getElementById("ivMessage").value,
      extra: {
        kpi_name: document.getElementById("ivKpiName").value,
        target: document.getElementById("ivKpiTarget").value,
        unit: document.getElementById("ivKpiUnit").value,
      },
    };
    try {
      const res = await apiPost("/api/intervene", payload);
      document.getElementById("dispatchOutputBox").textContent = JSON.stringify(res, null, 2);
      showToast(`Đã gửi lệnh [${payload.action}] qua kênh ${payload.adapter} (${res.dispatch.dispatch_status}).`);
      await loadOverview();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  const closeModal = () => document.getElementById("addAgentModal").classList.add("hidden");
  document.getElementById("closeAgentModal").addEventListener("click", closeModal);
  document.getElementById("cancelAgentModal").addEventListener("click", closeModal);

  document.getElementById("addAgentForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await apiPost("/api/agents/add", {
        department_id: document.getElementById("agDeptId").value,
        name: document.getElementById("agName").value,
        role: document.getElementById("agRole").value,
        team: document.getElementById("agTeam").value,
        model_tier: document.getElementById("agModelTier").value,
        task: document.getElementById("agTask").value,
      });
      closeModal();
      e.target.reset();
      showToast(`Đã thêm AI Agent ${res.agent.id} (${res.agent.name}) thành công.`);
      await loadOverview();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById("addErrorForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await apiPost("/api/knowledge/add-error", {
        title: document.getElementById("errTitle").value,
        department: document.getElementById("errDept").value,
        severity: document.getElementById("errSeverity").value,
        symptom: document.getElementById("errSymptom").value,
        root_cause: document.getElementById("errRootCause").value,
        guardrail: document.getElementById("errGuardrail").value,
      });
      e.target.reset();
      showToast(`Đã chưng cất lỗi ${res.error_item.id} vào Kho Tri Thức Tập Đoàn.`);
      await loadKnowledge();
      await loadOverview();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById("addPlaybookForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await apiPost("/api/knowledge/add-playbook", {
        name: document.getElementById("pbName").value,
        owner_department: document.getElementById("pbDept").value,
        category: document.getElementById("pbCategory").value,
        summary: document.getElementById("pbSummary").value,
        expected_impact: document.getElementById("pbImpact").value,
      });
      e.target.reset();
      showToast(`Đã lưu quy trình chuẩn ${res.playbook_item.id} vào Kho Mẫu Nhân Bản.`);
      await loadKnowledge();
      await loadOverview();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById("btnPreviewBlueprint").addEventListener("click", async () => {
    try {
      const res = await apiPost("/api/blueprint/preview", {
        company_name: document.getElementById("bpName").value,
        chairman_name: document.getElementById("bpChairman").value,
        preset_key: document.getElementById("bpPreset").value,
      });
      document.getElementById("blueprintResultBox").textContent = JSON.stringify(res.plan, null, 2);
      showToast("Đã dựng bản xem trước công ty mẫu mới.");
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById("blueprintForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const out = document.getElementById("bpOutputDir").value.trim();
    if (!out) {
      showToast("Hãy nhập đường dẫn thư mục đích (VD: F:\\COMPANIES\\CONG_TY_MOI) hoặc bấm Xem Trước.", true);
      return;
    }
    try {
      const res = await apiPost("/api/blueprint/generate", {
        company_name: document.getElementById("bpName").value,
        chairman_name: document.getElementById("bpChairman").value,
        preset_key: document.getElementById("bpPreset").value,
        output_dir: out,
      });
      document.getElementById("blueprintResultBox").textContent = JSON.stringify(res.generated, null, 2);
      showToast(`Đã khởi tạo công ty mới tại ${res.generated.output_dir}`);
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

(async function boot() {
  wireEvents();
  try {
    await loadOverview();
    await refreshInterveneAgentSelect(document.getElementById("ivDeptSelect").value);
  } catch (err) {
    showToast(`Lỗi tải dữ liệu Web Portal: ${err.message}`, true);
  }
})();
