"use client";

import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import type { AgentRecord, WorkStatus } from "@/lib/types";

interface Props {
  agents: AgentRecord[];
  onChangeWorkStatus: (agentId: string, status: WorkStatus) => Promise<void>;
  onOpenHrEdit: (agent: AgentRecord) => void;
  onJumpIntervene: (deptId: string, agentId: string) => void;
}

const STATUS_HEX: Record<WorkStatus, number> = {
  WORKING: 0x10b981,
  IDLE: 0xf59e0b,
  ON_BREAK: 0xa855f7,
  OFFLINE: 0x64748b,
  PAUSED: 0xef4444,
};

const STATUS_LABEL: Record<WorkStatus, string> = {
  WORKING: "Đang làm việc",
  IDLE: "Chờ việc",
  ON_BREAK: "Đang nghỉ",
  OFFLINE: "Ngoại tuyến",
  PAUSED: "Tạm dừng",
};

function makeLabelSprite(text: string, bgColor: string): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 96;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "rgba(7, 11, 20, 0.86)";
  ctx.strokeStyle = bgColor;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(8, 8, 496, 80, 18);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = "#f8fafc";
  ctx.font = "bold 32px Segoe UI, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 256, 48);

  const tex = new THREE.CanvasTexture(canvas);
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(8.5, 1.6, 1);
  return sprite;
}

export default function VirtualOffice3D({
  agents,
  onChangeWorkStatus,
  onOpenHrEdit,
  onJumpIntervene,
}: Props) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [selectedAgent, setSelectedAgent] = useState<AgentRecord | null>(null);
  const [camPreset, setCamPreset] = useState<"HQ" | "EXEC" | "MKT" | "TECH">("HQ");
  const cameraGoalRef = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 }>({
    pos: new THREE.Vector3(0, 34, 46),
    target: new THREE.Vector3(0, 0, 4),
  });

  useEffect(() => {
    const presets: Record<typeof camPreset, { pos: [number, number, number]; target: [number, number, number] }> = {
      HQ: { pos: [0, 34, 46], target: [0, 0, 4] },
      EXEC: { pos: [0, 18, 2], target: [0, 0, -14] },
      MKT: { pos: [20, 18, 26], target: [10, 0, 13] },
      TECH: { pos: [-22, 18, 24], target: [-14, 0, 11] },
    };
    const p = presets[camPreset];
    cameraGoalRef.current = {
      pos: new THREE.Vector3(...p.pos),
      target: new THREE.Vector3(...p.target),
    };
  }, [camPreset]);

  useEffect(() => {
    if (selectedAgent) {
      const fresh = agents.find((a) => a.id === selectedAgent.id);
      if (fresh) setSelectedAgent(fresh);
    }
  }, [agents, selectedAgent]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 960;
    const height = container.clientHeight || 610;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x070c18);
    scene.fog = new THREE.FogExp2(0x070c18, 0.0085);

    const camera = new THREE.PerspectiveCamera(48, width / height, 0.5, 220);
    camera.position.copy(cameraGoalRef.current.pos);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    // Lighting
    scene.add(new THREE.AmbientLight(0xcbd5e1, 0.9));
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.15);
    dirLight.position.set(22, 42, 26);
    scene.add(dirLight);
    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.55);
    rimLight.position.set(-24, 20, -20);
    scene.add(rimLight);

    // Floor & Tech Grid
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(92, 82),
      new THREE.MeshStandardMaterial({ color: 0x0b1222, roughness: 0.85, metalness: 0.1 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, -0.05, 4);
    scene.add(floor);

    const grid = new THREE.GridHelper(90, 45, 0x1e3a5f, 0x132238);
    grid.position.set(0, 0, 4);
    scene.add(grid);

    // Group agents by department zone to draw department pads & labels
    const zoneMap = new Map<string, { agents: AgentRecord[]; color: string; label: string }>();
    for (const ag of agents) {
      const key = ag.department_id;
      if (!zoneMap.has(key)) {
        zoneMap.set(key, {
          agents: [],
          color: ag.avatar_color || "#38bdf8",
          label: ag.desk_position?.zone || ag.department_name || key,
        });
      }
      zoneMap.get(key)!.agents.push(ag);
    }

    const pickables: THREE.Object3D[] = [];
    const animatedOrbs: { mesh: THREE.Mesh; working: boolean; baseY: number; phase: number }[] = [];

    const deskGeo = new THREE.BoxGeometry(1.45, 0.12, 0.85);
    const monitorGeo = new THREE.BoxGeometry(0.68, 0.42, 0.06);
    const bodyGeo = new THREE.CylinderGeometry(0.28, 0.34, 0.95, 14);
    const headGeo = new THREE.SphereGeometry(0.27, 16, 16);
    const orbGeo = new THREE.SphereGeometry(0.14, 12, 12);

    zoneMap.forEach((zoneInfo) => {
      const xs = zoneInfo.agents.map((a) => a.desk_position.x);
      const zs = zoneInfo.agents.map((a) => a.desk_position.z);
      const minX = Math.min(...xs) - 1.8;
      const maxX = Math.max(...xs) + 1.8;
      const minZ = Math.min(...zs) - 1.7;
      const maxZ = Math.max(...zs) + 1.7;
      const cx = (minX + maxX) / 2;
      const cz = (minZ + maxZ) / 2;
      const zw = Math.max(5.5, maxX - minX);
      const zd = Math.max(4.5, maxZ - minZ);

      const pad = new THREE.Mesh(
        new THREE.BoxGeometry(zw, 0.08, zd),
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(zoneInfo.color),
          transparent: true,
          opacity: 0.16,
          roughness: 0.6,
        })
      );
      pad.position.set(cx, 0.02, cz);
      scene.add(pad);

      const borderEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(zw, 0.1, zd)),
        new THREE.LineBasicMaterial({ color: new THREE.Color(zoneInfo.color) })
      );
      borderEdges.position.set(cx, 0.05, cz);
      scene.add(borderEdges);

      const sprite = makeLabelSprite(`${zoneInfo.label} (${zoneInfo.agents.length})`, zoneInfo.color);
      sprite.position.set(cx, 3.0, minZ - 0.5);
      scene.add(sprite);

      zoneInfo.agents.forEach((ag, idx) => {
        const group = new THREE.Group();
        group.position.set(ag.desk_position.x, 0, ag.desk_position.z);
        const ws: WorkStatus = ag.work_status || "WORKING";
        const statusColor = STATUS_HEX[ws] ?? 0x38bdf8;
        const isWorking = ws === "WORKING";

        // Desk
        const desk = new THREE.Mesh(
          deskGeo,
          new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7 })
        );
        desk.position.set(0, 0.72, 0.35);
        group.add(desk);

        // Monitor (bright emissive when WORKING)
        const monitor = new THREE.Mesh(
          monitorGeo,
          new THREE.MeshStandardMaterial({
            color: isWorking ? 0x0ea5e9 : 0x0f172a,
            emissive: isWorking ? 0x0284c7 : 0x000000,
            emissiveIntensity: isWorking ? 0.9 : 0,
          })
        );
        monitor.position.set(0, 1.04, 0.56);
        group.add(monitor);

        // Avatar Body
        const avatarMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(ag.avatar_color || "#38bdf8"),
          roughness: 0.45,
          opacity: ws === "OFFLINE" ? 0.45 : 1,
          transparent: ws === "OFFLINE",
        });
        const body = new THREE.Mesh(bodyGeo, avatarMat);
        body.position.set(0, 0.62, -0.35);
        body.userData = { agent: ag };
        group.add(body);
        pickables.push(body);

        // Avatar Head
        const head = new THREE.Mesh(
          headGeo,
          new THREE.MeshStandardMaterial({ color: 0xfde68a, roughness: 0.5 })
        );
        head.position.set(0, 1.35, -0.35);
        head.userData = { agent: ag };
        group.add(head);
        pickables.push(head);

        // Status Orb floating above head
        const orb = new THREE.Mesh(
          orbGeo,
          new THREE.MeshStandardMaterial({
            color: statusColor,
            emissive: statusColor,
            emissiveIntensity: isWorking ? 1.2 : 0.45,
          })
        );
        orb.position.set(0, 1.92, -0.35);
        orb.userData = { agent: ag };
        group.add(orb);
        pickables.push(orb);
        animatedOrbs.push({ mesh: orb, working: isWorking, baseY: 1.92, phase: idx * 0.7 });

        scene.add(group);
      });
    });

    // Interactive orbit & click raycaster
    let isDragging = false;
    let moved = false;
    let prevX = 0;
    let prevY = 0;
    let yaw = 0;
    let pitch = 0.62;
    let radius = 54;
    const lookTarget = cameraGoalRef.current.target.clone();
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();

    const onPointerDown = (e: PointerEvent) => {
      isDragging = true;
      moved = false;
      prevX = e.clientX;
      prevY = e.clientY;
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!isDragging) return;
      const dx = e.clientX - prevX;
      const dy = e.clientY - prevY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
      prevX = e.clientX;
      prevY = e.clientY;
      yaw -= dx * 0.006;
      pitch = Math.max(0.22, Math.min(1.38, pitch + dy * 0.006));
      cameraGoalRef.current.pos.set(
        lookTarget.x + radius * Math.sin(yaw) * Math.cos(pitch),
        radius * Math.sin(pitch),
        lookTarget.z + radius * Math.cos(yaw) * Math.cos(pitch)
      );
    };
    const onPointerUp = (e: PointerEvent) => {
      const wasDrag = moved;
      isDragging = false;
      if (wasDrag) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(pickables, false);
      if (hits.length > 0 && hits[0].object.userData?.agent) {
        setSelectedAgent(hits[0].object.userData.agent as AgentRecord);
      }
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      radius = Math.max(16, Math.min(82, radius + e.deltaY * 0.04));
      cameraGoalRef.current.pos.set(
        lookTarget.x + radius * Math.sin(yaw) * Math.cos(pitch),
        radius * Math.sin(pitch),
        lookTarget.z + radius * Math.cos(yaw) * Math.cos(pitch)
      );
    };

    const dom = renderer.domElement;
    dom.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    dom.addEventListener("wheel", onWheel, { passive: false });

    const onResize = () => {
      if (!container) return;
      const w = container.clientWidth || 960;
      const h = container.clientHeight || 610;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener("resize", onResize);

    let rafId = 0;
    const clock = new THREE.Clock();
    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      lookTarget.lerp(cameraGoalRef.current.target, 0.08);
      camera.position.lerp(cameraGoalRef.current.pos, 0.08);
      camera.lookAt(lookTarget);

      for (const item of animatedOrbs) {
        if (item.working) {
          item.mesh.position.y = item.baseY + Math.sin(t * 3.2 + item.phase) * 0.1;
        }
      }
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(rafId);
      dom.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      dom.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", onResize);
      renderer.dispose();
    };
  }, [agents]);

  return (
    <div className="office-3d-wrap">
      <div className="office-3d-hud">
        <button className={`btn btn-sm ${camPreset === "HQ" ? "btn-primary" : "btn-secondary"}`} onClick={() => setCamPreset("HQ")}>
          🏛️ Toàn Cảnh Tập Đoàn
        </button>
        <button className={`btn btn-sm ${camPreset === "EXEC" ? "btn-primary" : "btn-secondary"}`} onClick={() => setCamPreset("EXEC")}>
          👑 Khu Điều Hành &amp; Nhân Sự
        </button>
        <button className={`btn btn-sm ${camPreset === "MKT" ? "btn-primary" : "btn-secondary"}`} onClick={() => setCamPreset("MKT")}>
          📣 Khu Marketing (34+)
        </button>
        <button className={`btn btn-sm ${camPreset === "TECH" ? "btn-primary" : "btn-secondary"}`} onClick={() => setCamPreset("TECH")}>
          💻 Khu SP &amp; Công Nghệ
        </button>
      </div>

      <div ref={mountRef} style={{ width: "100%", height: "100%" }} />

      <div className="office-3d-legend">
        <span><b style={{ color: "#10b981" }}>●</b> Đang làm việc</span>
        <span><b style={{ color: "#f59e0b" }}>●</b> Chờ việc</span>
        <span><b style={{ color: "#a855f7" }}>●</b> Đang nghỉ</span>
        <span><b style={{ color: "#64748b" }}>●</b> Ngoại tuyến</span>
        <span><b style={{ color: "#ef4444" }}>●</b> Tạm dừng</span>
        <span className="muted">| Kéo chuột để xoay · Cuộn để zoom · Click nhân sự để thao tác</span>
      </div>

      {selectedAgent && (
        <div className="office-3d-inspector">
          <div className="item-box-head">
            <div>
              <code>{selectedAgent.employee_code}</code> <b>{selectedAgent.display_name}</b>
            </div>
            <button className="btn btn-secondary btn-sm" onClick={() => setSelectedAgent(null)}>✕</button>
          </div>
          <div className="muted" style={{ marginBottom: 6 }}>
            {selectedAgent.job_title} · <b>{selectedAgent.department_name}</b>
          </div>
          <div style={{ marginBottom: 8, display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <span className={`pill pill-${selectedAgent.work_status === "WORKING" ? "working" : selectedAgent.work_status === "IDLE" ? "idle" : selectedAgent.work_status === "ON_BREAK" ? "break" : selectedAgent.work_status === "PAUSED" ? "err" : "offline"}`}>
              {STATUS_LABEL[selectedAgent.work_status]}
            </span>
            <span className="pill pill-info">{selectedAgent.ai_provider} / {selectedAgent.ai_model}</span>
          </div>
          <div className="item-box" style={{ fontSize: "0.8rem" }}>
            <b>Công việc hiện tại:</b> {selectedAgent.current_task || selectedAgent.task}
          </div>
          <div className="btn-row">
            <button className="btn btn-success btn-sm" onClick={() => onChangeWorkStatus(selectedAgent.id, "WORKING")}>▶ Làm việc</button>
            <button className="btn btn-warn btn-sm" onClick={() => onChangeWorkStatus(selectedAgent.id, "ON_BREAK")}>☕ Cho nghỉ</button>
            <button className="btn btn-danger btn-sm" onClick={() => onChangeWorkStatus(selectedAgent.id, "PAUSED")}>⏸ Dừng</button>
          </div>
          <div className="btn-row" style={{ marginTop: 7 }}>
            <button className="btn btn-secondary btn-sm" onClick={() => onOpenHrEdit(selectedAgent)}>✏️ Sửa Tên / Chức Vụ (HR)</button>
            <button className="btn btn-primary btn-sm" onClick={() => onJumpIntervene(selectedAgent.department_id, selectedAgent.id)}>⚡ Can Thiệp</button>
          </div>
        </div>
      )}
    </div>
  );
}
