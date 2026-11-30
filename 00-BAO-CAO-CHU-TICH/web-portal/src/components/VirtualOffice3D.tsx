"use client";

import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { AlertTriangle, Coffee, Play, Pause, UserCog, Zap, Eye, ExternalLink } from "lucide-react";
import type { AgentRecord, WorkStatus } from "@/lib/types";

interface Props {
  agents: AgentRecord[];
  blockedProviders: Set<string>;
  onChangeWorkStatus: (agentId: string, status: WorkStatus) => Promise<void>;
  onOpenHrEdit: (agent: AgentRecord) => void;
  onJumpIntervene: (deptId: string, agentId: string) => void;
  onOpenProviderFix: (providerId: string) => void;
}

const STATUS_COLOR: Record<WorkStatus | "BLOCKED", number> = {
  WORKING: 0x1e8e3e,
  IDLE: 0xc57600,
  ON_BREAK: 0x6e6e73,
  OFFLINE: 0x9ca3af,
  PAUSED: 0xd93025,
  BLOCKED: 0xd93025,
};

const STATUS_LABEL: Record<WorkStatus, string> = {
  WORKING: "Đang làm việc",
  IDLE: "Chờ việc",
  ON_BREAK: "Đang nghỉ",
  OFFLINE: "Ngoại tuyến",
  PAUSED: "Tạm dừng",
};

function makeZoneSign(title: string, count: number): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 88;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
  ctx.strokeStyle = "rgba(0, 0, 0, 0.14)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(10, 10, 492, 68, 16);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = "#1d1d1f";
  ctx.font = "600 28px -apple-system, Segoe UI, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`${title} (${count})`, 256, 44);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
  sprite.scale.set(7.8, 1.35, 1);
  return sprite;
}

/**
 * Daylight Architectural 3D Virtual Office (Apple Studio Aesthetic, inspired by MIT khanh020905/my-office):
 * - Warm oak studio floor, crisp white 1.3m architectural cut-away walls & frosted glass executive rooms
 * - Central Coffee Pantry & Sofa Lounge: agents who are ON_BREAK, IDLE, or BLOCKED by token/auth outage
 *   automatically leave their desks and gather in the Lounge (just like my-office's quota-out mechanic!)
 * - Click any 3D agent for clean Apple Inspector popover with instant actions.
 */
export default function VirtualOffice3D({
  agents,
  blockedProviders,
  onChangeWorkStatus,
  onOpenHrEdit,
  onJumpIntervene,
  onOpenProviderFix,
}: Props) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [selectedAgent, setSelectedAgent] = useState<AgentRecord | null>(null);
  const [camPreset, setCamPreset] = useState<"HQ" | "LOUNGE" | "MKT" | "TECH">("HQ");
  const cameraGoalRef = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 }>({
    pos: new THREE.Vector3(0, 32, 46),
    target: new THREE.Vector3(0, 0, 4),
  });

  useEffect(() => {
    const presets: Record<typeof camPreset, { pos: [number, number, number]; target: [number, number, number] }> = {
      HQ: { pos: [0, 32, 46], target: [0, 0, 4] },
      LOUNGE: { pos: [0, 15, 14], target: [0, 0, 3] },
      MKT: { pos: [18, 17, 25], target: [10, 0, 12] },
      TECH: { pos: [-20, 17, 23], target: [-14, 0, 11] },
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
    const height = container.clientHeight || 600;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xedf2f7);

    const camera = new THREE.PerspectiveCamera(44, width / height, 0.5, 220);
    camera.position.copy(cameraGoalRef.current.pos);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    // Bright Apple Studio Daylight Lighting
    scene.add(new THREE.HemisphereLight(0xffffff, 0xd8d2c7, 1.05));
    const sun = new THREE.DirectionalLight(0xfffaf0, 1.0);
    sun.position.set(24, 44, 28);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = -46;
    sun.shadow.camera.right = 46;
    sun.shadow.camera.top = 46;
    sun.shadow.camera.bottom = -46;
    scene.add(sun);

    // Warm Light Oak Studio Floor (Architectural Diorama Base)
    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(74, 0.4, 62),
      new THREE.MeshStandardMaterial({ color: 0xe6dccf, roughness: 0.78 })
    );
    floor.position.set(0, -0.2, 4);
    floor.receiveShadow = true;
    scene.add(floor);

    // Subtle white perimeter architectural walls (1.3m cut-away style inspired by my-office)
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xf8f8fa, roughness: 0.65 });
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(74, 1.6, 0.35), wallMat);
    backWall.position.set(0, 0.8, -26.8);
    backWall.castShadow = true;
    scene.add(backWall);

    const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.35, 1.6, 62), wallMat);
    leftWall.position.set(-36.8, 0.8, 4);
    leftWall.castShadow = true;
    scene.add(leftWall);

    const rightWall = new THREE.Mesh(new THREE.BoxGeometry(0.35, 1.6, 62), wallMat);
    rightWall.position.set(36.8, 0.8, 4);
    rightWall.castShadow = true;
    scene.add(rightWall);

    // Central Coffee Lounge & Break Area (where ON_BREAK / IDLE / Token-Blocked staff walk & gather)
    const loungeCarpet = new THREE.Mesh(
      new THREE.BoxGeometry(11, 0.06, 6.2),
      new THREE.MeshStandardMaterial({ color: 0xdbe3ec, roughness: 0.9 })
    );
    loungeCarpet.position.set(0, 0.03, 3.2);
    loungeCarpet.receiveShadow = true;
    scene.add(loungeCarpet);

    const coffeeTable = new THREE.Mesh(
      new THREE.BoxGeometry(3.2, 0.48, 1.4),
      new THREE.MeshStandardMaterial({ color: 0xc7a783, roughness: 0.65 })
    );
    coffeeTable.position.set(0, 0.28, 3.2);
    coffeeTable.castShadow = true;
    scene.add(coffeeTable);

    const sofaMat = new THREE.MeshStandardMaterial({ color: 0x4b5563, roughness: 0.85 });
    const sofaBack = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.8, 0.7), sofaMat);
    sofaBack.position.set(0, 0.45, 1.1);
    sofaBack.castShadow = true;
    scene.add(sofaBack);

    const loungeSign = makeZoneSign("Pantry & Khu Nghỉ / Chờ Token", agents.filter((a) => a.work_status !== "WORKING" || blockedProviders.has(a.ai_provider)).length);
    loungeSign.position.set(0, 2.5, 0.6);
    scene.add(loungeSign);

    // Group departments to render clean pale studio rugs & glass partitions
    const zoneMap = new Map<string, { agents: AgentRecord[]; label: string }>();
    for (const ag of agents) {
      if (!zoneMap.has(ag.department_id)) {
        zoneMap.set(ag.department_id, {
          agents: [],
          label: ag.desk_position?.zone || ag.department_name || ag.department_id,
        });
      }
      zoneMap.get(ag.department_id)!.agents.push(ag);
    }

    const pickables: THREE.Object3D[] = [];
    const animTargets: { mesh: THREE.Mesh; working: boolean; blocked: boolean; baseY: number; phase: number }[] = [];

    const deskTopGeo = new THREE.BoxGeometry(1.5, 0.08, 0.82);
    const deskLegGeo = new THREE.BoxGeometry(0.08, 0.72, 0.72);
    const imacGeo = new THREE.BoxGeometry(0.64, 0.42, 0.05);
    const bodyGeo = new THREE.CapsuleGeometry(0.24, 0.48, 8, 14);
    const headGeo = new THREE.SphereGeometry(0.26, 18, 18);
    const orbGeo = new THREE.SphereGeometry(0.12, 12, 12);

    const oakMat = new THREE.MeshStandardMaterial({ color: 0xd4b48c, roughness: 0.65 });
    const aluminumMat = new THREE.MeshStandardMaterial({ color: 0xd1d5db, metalness: 0.35, roughness: 0.35 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xf7d7b5, roughness: 0.55 });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0xdbeafe,
      transparent: true,
      opacity: 0.28,
      roughness: 0.15,
    });

    let loungeSlotIdx = 0;

    zoneMap.forEach((zoneInfo, deptId) => {
      const xs = zoneInfo.agents.map((a) => a.desk_position.x);
      const zs = zoneInfo.agents.map((a) => a.desk_position.z);
      const minX = Math.min(...xs) - 1.6;
      const maxX = Math.max(...xs) + 1.6;
      const minZ = Math.min(...zs) - 1.5;
      const maxZ = Math.max(...zs) + 1.5;
      const cx = (minX + maxX) / 2;
      const cz = (minZ + maxZ) / 2;
      const zw = Math.max(5.4, maxX - minX);
      const zd = Math.max(4.4, maxZ - minZ);

      // Subtle Apple light rug per department
      const rug = new THREE.Mesh(
        new THREE.BoxGeometry(zw, 0.05, zd),
        new THREE.MeshStandardMaterial({ color: 0xf4f5f7, roughness: 0.92 })
      );
      rug.position.set(cx, 0.025, cz);
      rug.receiveShadow = true;
      scene.add(rug);

      // Low frosted glass partition for executive & audit suites
      if (deptId === "orch-vp-chu-tich" || deptId === "orch-ban-giam-sat" || deptId === "orch-ceo") {
        const glassBack = new THREE.Mesh(new THREE.BoxGeometry(zw, 1.35, 0.08), glassMat);
        glassBack.position.set(cx, 0.68, minZ);
        scene.add(glassBack);
      }

      const sign = makeZoneSign(zoneInfo.label, zoneInfo.agents.length);
      sign.position.set(cx, 2.7, minZ - 0.3);
      scene.add(sign);

      zoneInfo.agents.forEach((ag, idx) => {
        const isBlocked = blockedProviders.has(ag.ai_provider);
        const ws: WorkStatus = ag.work_status || "WORKING";
        const isAtDesk = ws === "WORKING" && !isBlocked;

        // Always render the agent's physical desk + silver Apple iMac in their department
        const deskGroup = new THREE.Group();
        deskGroup.position.set(ag.desk_position.x, 0, ag.desk_position.z);

        const top = new THREE.Mesh(deskTopGeo, oakMat);
        top.position.set(0, 0.74, 0.32);
        top.castShadow = true;
        top.receiveShadow = true;
        deskGroup.add(top);

        const legL = new THREE.Mesh(deskLegGeo, aluminumMat);
        legL.position.set(-0.68, 0.36, 0.32);
        deskGroup.add(legL);
        const legR = new THREE.Mesh(deskLegGeo, aluminumMat);
        legR.position.set(0.68, 0.36, 0.32);
        deskGroup.add(legR);

        const screen = new THREE.Mesh(
          imacGeo,
          new THREE.MeshStandardMaterial({
            color: isAtDesk ? 0x0071e3 : isBlocked ? 0xd93025 : 0x374151,
            emissive: isAtDesk ? 0x0071e3 : isBlocked ? 0xd93025 : 0x000000,
            emissiveIntensity: isAtDesk ? 0.35 : isBlocked ? 0.55 : 0,
          })
        );
        screen.position.set(0, 1.06, 0.54);
        deskGroup.add(screen);
        scene.add(deskGroup);

        // Place Chibi character at desk if WORKING cleanly, or at Central Lounge if resting / blocked!
        const personGroup = new THREE.Group();
        if (isAtDesk) {
          personGroup.position.set(ag.desk_position.x, 0, ag.desk_position.z - 0.32);
        } else {
          // Spread resting/blocked agents neatly around the central lounge/pantry!
          const lCol = loungeSlotIdx % 6;
          const lRow = Math.floor(loungeSlotIdx / 6);
          loungeSlotIdx += 1;
          const lx = -4.2 + lCol * 1.65;
          const lz = 4.6 + lRow * 1.2;
          personGroup.position.set(lx, 0, lz);
        }

        const suitColor = isBlocked ? 0xd93025 : ws === "WORKING" ? 0x1d1d1f : 0x6e6e73;
        const body = new THREE.Mesh(
          bodyGeo,
          new THREE.MeshStandardMaterial({ color: suitColor, roughness: 0.55 })
        );
        body.position.set(0, 0.62, 0);
        body.castShadow = true;
        body.userData = { agent: ag };
        personGroup.add(body);
        pickables.push(body);

        const head = new THREE.Mesh(headGeo, skinMat);
        head.position.set(0, 1.24, 0);
        head.castShadow = true;
        head.userData = { agent: ag };
        personGroup.add(head);
        pickables.push(head);

        const badgeColor = isBlocked ? STATUS_COLOR.BLOCKED : STATUS_COLOR[ws];
        const orb = new THREE.Mesh(
          orbGeo,
          new THREE.MeshStandardMaterial({
            color: badgeColor,
            emissive: badgeColor,
            emissiveIntensity: isBlocked ? 0.9 : isAtDesk ? 0.45 : 0.2,
          })
        );
        orb.position.set(0, 1.72, 0);
        orb.userData = { agent: ag };
        personGroup.add(orb);
        pickables.push(orb);

        animTargets.push({ mesh: orb, working: isAtDesk, blocked: isBlocked, baseY: 1.72, phase: idx * 0.65 });
        scene.add(personGroup);
      });
    });

    // Orbit, Zoom & Raycaster
    let isDragging = false;
    let moved = false;
    let prevX = 0;
    let prevY = 0;
    let yaw = 0;
    let pitch = 0.58;
    let radius = 52;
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
      pitch = Math.max(0.24, Math.min(1.36, pitch + dy * 0.006));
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
      const h = container.clientHeight || 600;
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

      for (const item of animTargets) {
        if (item.blocked) {
          item.mesh.position.y = item.baseY + Math.abs(Math.sin(t * 5.2 + item.phase)) * 0.22;
        } else if (item.working) {
          item.mesh.position.y = item.baseY + Math.sin(t * 2.6 + item.phase) * 0.06;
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
  }, [agents, blockedProviders]);

  const selBlocked = selectedAgent ? blockedProviders.has(selectedAgent.ai_provider) : false;

  return (
    <div className="office-3d-wrap">
      <div className="office-3d-hud">
        <button className={`btn btn-sm ${camPreset === "HQ" ? "btn-active-blue" : "btn-secondary"}`} aria-pressed={camPreset === "HQ"} onClick={() => setCamPreset("HQ")}>
          <Eye size={14} /> Toàn cảnh
        </button>
        <button className={`btn btn-sm ${camPreset === "LOUNGE" ? "btn-active-blue" : "btn-secondary"}`} aria-pressed={camPreset === "LOUNGE"} onClick={() => setCamPreset("LOUNGE")}>
          <Coffee size={14} /> Khu nghỉ / Hết token
        </button>
        <button className={`btn btn-sm ${camPreset === "MKT" ? "btn-active-blue" : "btn-secondary"}`} aria-pressed={camPreset === "MKT"} onClick={() => setCamPreset("MKT")}>
          Marketing (34+)
        </button>
        <button className={`btn btn-sm ${camPreset === "TECH" ? "btn-active-blue" : "btn-secondary"}`} aria-pressed={camPreset === "TECH"} onClick={() => setCamPreset("TECH")}>
          SP &amp; Công nghệ
        </button>
        <a
          className="btn btn-sm btn-secondary"
          href="http://localhost:4310"
          target="_blank"
          rel="noreferrer"
          title="Mở bản my-office đầy đủ (chạy BAT_MY_OFFICE_3D.bat trước)"
        >
          <ExternalLink size={13} /> Mở my-office (:4310)
        </a>
      </div>

      <div ref={mountRef} style={{ width: "100%", height: "100%" }} />

      <div className="office-3d-legend">
        <span><b style={{ color: "#1e8e3e" }}>●</b> Tại bàn (Đang làm việc)</span>
        <span><b style={{ color: "#b26a00" }}>●</b> Ra khu nghỉ (Chờ việc)</span>
        <span><b style={{ color: "#6e6e73" }}>●</b> Ra khu nghỉ (Đang nghỉ)</span>
        <span><b style={{ color: "#d93025" }}>●</b> Đình trệ (Hết token / Tạm dừng)</span>
      </div>

      {selectedAgent && (
        <div className="office-3d-inspector">
          <div className="row-head" style={{ marginBottom: 6 }}>
            <div>
              <code>{selectedAgent.employee_code}</code> <b>{selectedAgent.display_name}</b>
            </div>
            <button className="btn btn-ghost btn-sm" onClick={() => setSelectedAgent(null)}>Đóng</button>
          </div>
          <div className="muted" style={{ marginBottom: 8 }}>
            {selectedAgent.job_title} · {selectedAgent.department_name}
          </div>
          <div className="btn-row" style={{ marginBottom: 10 }}>
            <span className={`pill ${selBlocked ? "pill-danger" : selectedAgent.work_status === "WORKING" ? "pill-ok" : selectedAgent.work_status === "IDLE" ? "pill-warn" : "pill"}`}>
              {selBlocked ? "Bị đình trệ (Hết token / Auth)" : STATUS_LABEL[selectedAgent.work_status]}
            </span>
            <span className="pill pill-blue">{selectedAgent.ai_provider} / {selectedAgent.ai_model}</span>
          </div>
          <div className="muted" style={{ marginBottom: 12, fontSize: "0.82rem" }}>
            {selectedAgent.current_task || selectedAgent.task}
          </div>
          {selBlocked && (
            <button
              className="btn btn-danger btn-sm"
              style={{ width: "100%", marginBottom: 8 }}
              onClick={() => onOpenProviderFix(selectedAgent.ai_provider)}
            >
              <AlertTriangle size={14} /> Xử lý Key / Chuyển Model dự phòng ngay
            </button>
          )}
          <div className="btn-row">
            <button
              className={`btn btn-sm ${selectedAgent.work_status === "WORKING" ? "btn-active-ok" : "btn-secondary"}`}
              aria-pressed={selectedAgent.work_status === "WORKING"}
              onClick={() => onChangeWorkStatus(selectedAgent.id, "WORKING")}
            >
              <Play size={13} /> Làm việc
            </button>
            <button
              className={`btn btn-sm ${selectedAgent.work_status === "ON_BREAK" ? "btn-active-warn" : "btn-secondary"}`}
              aria-pressed={selectedAgent.work_status === "ON_BREAK"}
              onClick={() => onChangeWorkStatus(selectedAgent.id, "ON_BREAK")}
            >
              <Coffee size={13} /> Cho nghỉ
            </button>
            <button
              className={`btn btn-sm ${selectedAgent.work_status === "PAUSED" || selectedAgent.work_status === "OFFLINE" ? "btn-active-danger" : "btn-secondary"}`}
              aria-pressed={selectedAgent.work_status === "PAUSED" || selectedAgent.work_status === "OFFLINE"}
              onClick={() => onChangeWorkStatus(selectedAgent.id, "PAUSED")}
            >
              <Pause size={13} /> Dừng
            </button>
          </div>
          <div className="btn-row" style={{ marginTop: 8 }}>
            <button className="btn btn-secondary btn-sm" onClick={() => onOpenHrEdit(selectedAgent)}>
              <UserCog size={13} /> Sửa hồ sơ HR
            </button>
            <button className="btn btn-primary btn-sm" onClick={() => onJumpIntervene(selectedAgent.department_id, selectedAgent.id)}>
              <Zap size={13} /> Can thiệp
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
