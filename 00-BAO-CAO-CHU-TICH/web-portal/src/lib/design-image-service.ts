import fs from "fs";
import os from "os";
import path from "path";
import { spawn } from "child_process";
import { getCompanyConfig, getGroupRoot } from "./corp-service";
import { buildCompliantFileName } from "./rules-service";
import { ensureStructuredBusinessDataDirs, getDepartmentDataSlug } from "./business-data-service";

export interface DesignSpecItem {
  code: string;
  name: string;
  category: string; // midi_dress | long_sleeve_dress | tweed_set | blazer_set | skirt_set
  tier: string;
  target_price: string;
  fabric_name: string;
  fabric_texture: string; // tweed | silk | lace | crepe | stripe
  fabric_composition: string;
  lining: string;
  colors: Array<{ name: string; hex: string }>;
  front_details: string;
  back_details: string;
  fit_checklist: string[];
  sizes: Array<{ size: string; bust: string; waist: string; hip: string; length: string }>;
  photo_prompt?: string;
}

export interface GeneratedDesignAsset {
  id: string;
  code: string;
  name: string;
  tier: string;
  target_price: string;
  fabric_name: string;
  summary: string;
  filename: string;
  stored_name: string;
  relative_path: string;
  explorer_path: string;
  preview_url: string;
  size_bytes: number;
  engine: string;
}

export function isVisualDesignTask(deptId: string, title: string, description: string): boolean {
  const combined = `${title || ""} ${description || ""}`.toLowerCase();
  if (deptId === "orch-thiet-ke") {
    // Almost any design/sample/collection task in Design Dept MUST output real visual images!
    if (/(mẫu|mau|thiết kế|thiet ke|phác thảo|phac thao|bst|bộ sưu tập|bo suu tap|lookbook|ảnh|anh|vẽ|ve|ra rập|ra rap|may mẫu|may mau|form|váy|vay|đầm|dam|set|áo|ao|vest|blazer|tweed)/i.test(combined)) {
      return true;
    }
  }
  return /(thiết kế mẫu|thiet ke mau|mẫu thiết kế|mau thiet ke|lên mẫu mới|len mau moi|phác thảo thiết kế|phac thao thiet ke|ảnh thiết kế|anh thiet ke|tạo ảnh|tao anh|vẽ mẫu|ve mau|lookbook|techpack|tech-pack)/i.test(
    combined
  );
}

export function extractRequestedDesignCount(text: string): number {
  const m = (text || "").match(/(\d+)\s*(?:mẫu|mau|thiết kế|thiet ke|phương án|phuong an|bộ|bo|outfit|set|ảnh|anh)/i);
  if (m) {
    const n = parseInt(m[1], 10);
    if (Number.isFinite(n) && n >= 1) return Math.min(6, Math.max(1, n));
  }
  return 3;
}

function nowDateStr(): string {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(vn.getUTCDate())}/${p(vn.getUTCMonth() + 1)}/${vn.getUTCFullYear()} ${p(vn.getUTCHours())}:${p(vn.getUTCMinutes())}`;
}

function defaultFashionSpecs(count: number, brandName: string): DesignSpecItem[] {
  const catalog: DesignSpecItem[] = [
    {
      code: "CHY-NEW-01",
      name: "Đầm Midi Cổ Vuông Xếp Ly Eo — ELISE",
      category: "long_sleeve_dress",
      tier: "DÒNG DỄ MẶC · CHỐT NHANH",
      target_price: "1.090.000đ",
      fabric_name: "Tuyết Mưa Nhật 260gsm Đứng Form",
      fabric_texture: "crepe",
      fabric_composition: "65% Viscose · 30% Poly · 5% Spandex (co giãn nhẹ 2 chiều)",
      lining: "Lót lụa Habutai thoáng khí, không hằn nội y",
      colors: [
        { name: "Kem Ngà Ivory", hex: "#EAE0D5" },
        { name: "Đen Tuyền Noir", hex: "#222226" },
        { name: "Đỏ Rượu Bordeaux", hex: "#7A2331" },
      ],
      front_details: "Cổ vuông cách điệu tôn xương quai xanh, chiết eo cao tỷ lệ 3:7 kèm đai rời điều chỉnh 3cm giúp che bụng dưới và hạ tỷ lệ hoàn do chật/rộng eo.",
      back_details: "Khóa kéo giọt lệ YKK ẩn sau lưng, 2 ben chiết dọc ôm sống lưng không bị phồng gáy khi ngồi làm việc.",
      fit_checklist: [
        "Vòng eo có biên độ cử động +2cm tránh lỗi chật eo (rút kinh nghiệm nhóm Cindy/Jyly).",
        "Tay dài lỡ bo măng-sét nhẹ tôn bắp tay thon gọn, không kích nách.",
        "Túi sườn ẩn sâu 14cm đựng vừa điện thoại, tăng tính ứng dụng công sở.",
      ],
      sizes: [
        { size: "S", bust: "82-85", waist: "64-67", hip: "88-92", length: "108" },
        { size: "M", bust: "86-89", waist: "68-71", hip: "93-96", length: "110" },
        { size: "L", bust: "90-94", waist: "72-76", hip: "97-101", length: "112" },
      ],
    },
    {
      code: "CHY-NEW-02",
      name: "Set Tweed Cropped Viền Bện & Chân Váy Chữ A — CLAIRE",
      category: "tweed_set",
      tier: "AOV CAO > 1,2 TRIỆU · CHỦ LỰC",
      target_price: "1.490.000đ",
      fabric_name: "Tweed Dệt Nổi Hàn Quốc 320gsm",
      fabric_texture: "tweed",
      fabric_composition: "55% Wool Blend · 35% Cotton · 10% Lurex ánh nhẹ",
      lining: "Lót lụa Satin trượt mượt chống dặm ngứa tuyệt đối",
      colors: [
        { name: "Kem Dệt Kim Tuyến", hex: "#E5DACB" },
        { name: "Nâu Espresso", hex: "#6F5849" },
        { name: "Trắng Sữa Pearl", hex: "#F2EFE9" },
      ],
      front_details: "Áo khoác dáng cropped phối viền bện tương phản, 4 túi đắp couture cúc ngọc trai viền vàng; chân váy cạp cao ly hộp giữa tôn chiều cao.",
      back_details: "Áo chiết 2 đường cúp sườn ôm nhẹ phần lưng; chân váy khóa giọt lệ ẩn kết hợp quần bảo hộ may liền bên trong.",
      fit_checklist: [
        "Viền cổ & gấu tay lót nẹp mềm chống xước da cổ/cổ tay (khắc phục lỗi vải tweed thô).",
        "Chân váy chữ A có quần lót lụa bên trong chống lộ khi di chuyển.",
        "Phát triển tiếp DNA thắng lớn của CATHY & DALLY TWEED nhắm AOV >1,45 triệu.",
      ],
      sizes: [
        { size: "S", bust: "82-86", waist: "64-67", hip: "88-92", length: "46 / 62" },
        { size: "M", bust: "87-90", waist: "68-71", hip: "93-96", length: "47 / 64" },
        { size: "L", bust: "91-95", waist: "72-76", hip: "97-101", length: "48 / 65" },
      ],
    },
    {
      code: "CHY-NEW-03",
      name: "Set Blazer Cúp Eo & Quần Ống Suông — VALERIE SUIT",
      category: "blazer_set",
      tier: "AOV CAO > 1,2 TRIỆU · QUIET LUXURY",
      target_price: "1.590.000đ",
      fabric_name: "Len Mịn Nano Ý (Fine Wool Suiting) 280gsm",
      fabric_texture: "stripe",
      fabric_composition: "60% Wool Blend · 36% Poly · 4% Elastane chống nhăn",
      lining: "Lót Bemberg thoáng khí, độn vai mỏng 5mm chuẩn phom",
      colors: [
        { name: "Xám Khói Charcoal", hex: "#6B6E75" },
        { name: "Be Cát Warm Taupe", hex: "#CBBBA8" },
        { name: "Xanh Than Midnight", hex: "#283447" },
      ],
      front_details: "Ve áo nhọn bản vừa kéo dài thân trên, 4 cúc đồng mờ Quiet Luxury phối đai eo rời; quần ống suông ly trước đứng dáng che khuyết điểm đùi.",
      back_details: "Đường sống lưng thẳng xẻ tà sau 14cm thoáng bước đi; quần cạp chun ẩn 2 bên hông giãn +2,5cm cực dễ chốt size online.",
      fit_checklist: [
        "Quần tích hợp bản chun giấu 2 hông giúp tỷ lệ vừa size đạt >92%, giảm hoàn mạnh.",
        "Vai áo cắt nách vừa (không trễ, không kích) phù hợp khung vai phụ nữ Việt 25–44 tuổi.",
        "Định vị kế thừa thành công của REMI SET (ROAS 5,16x T11).",
      ],
      sizes: [
        { size: "S", bust: "82-86", waist: "64-68", hip: "88-92", length: "64 / 101" },
        { size: "M", bust: "87-90", waist: "69-73", hip: "93-97", length: "65 / 103" },
        { size: "L", bust: "91-95", waist: "74-78", hip: "98-102", length: "66 / 104" },
      ],
    },
    {
      code: "CHY-NEW-04",
      name: "Đầm Công Sở Dáng A Tay Bồng Nhẹ — SOLENE",
      category: "midi_dress",
      tier: "DÒNG DỄ MẶC · DỄ PHỐI",
      target_price: "990.000đ",
      fabric_name: "Lụa Crepe Cao Cấp Chống Nhăn 220gsm",
      fabric_texture: "silk",
      fabric_composition: "72% Polyester Lụa · 24% Rayon · 4% Spandex rủ mềm",
      lining: "Lót toàn thân cùng tông màu chống xuyên thấu dưới nắng",
      colors: [
        { name: "Nâu Sữa Latte", hex: "#C8B29D" },
        { name: "Xanh Rêu Sage", hex: "#7D8C7D" },
        { name: "Đen Cổ Điển", hex: "#26262A" },
      ],
      front_details: "Cổ chữ V mềm vừa phải (sâu chuẩn 15cm không lộ ngực), tay phồng nhẹ che bắp tay, bản đai eo liền tạo điểm nhấn khóa kim loại mảnh.",
      back_details: "Cổ sau kín lịch sự, khóa kéo giọt lệ mượt cùng 2 đường ben chiết mảnh giữ form chuẩn từ góc nhìn sau.",
      fit_checklist: [
        "Độ sâu cổ V cố định 15cm (loại bỏ lỗi hở ngực khi cúi như phản hồi mẫu Mery/Rosa).",
        "Tùng váy xòe chữ A mềm không kén hông, khách dễ chọn size chỉ cần chiều cao & cân nặng.",
        "Vải rủ ít nhăn, giữ phom đẹp ngay khi mở kiện Viettel Post.",
      ],
      sizes: [
        { size: "S", bust: "82-85", waist: "64-67", hip: "88-92", length: "106" },
        { size: "M", bust: "86-89", waist: "68-71", hip: "93-96", length: "108" },
        { size: "L", bust: "90-94", waist: "72-76", hip: "97-101", length: "110" },
      ],
    },
    {
      code: "CHY-NEW-05",
      name: "Đầm Ren Phối Lụa Tiệc Nhẹ — CAMILLE LACE",
      category: "midi_dress",
      tier: "DÒNG DỄ MẶC · ĐI TIỆC & CÔNG SỞ",
      target_price: "1.190.000đ",
      fabric_name: "Ren Hoa Nổi Pháp Phối Taffeta Lụa",
      fabric_texture: "lace",
      fabric_composition: "60% Cotton Lace · 40% Silk-Poly mềm không xù",
      lining: "Lót lụa Satin ngọc trai che kín thân trong",
      colors: [
        { name: "Trắng Kem Ngọc Trai", hex: "#F0EAE1" },
        { name: "Hồng Phấn Dusty Rose", hex: "#D6B7B5" },
        { name: "Đen Huyền Bí", hex: "#232227" },
      ],
      front_details: "Thân trên ren hoa nổi dệt mịn phối chân váy chữ A xòe nhẹ, nẹp eo định hình kèm phụ kiện cài ngọc trai tháo rời linh hoạt.",
      back_details: "Lưng chữ V nông thanh lịch, khóa kéo ẩn chìm tinh tế không cấn ren khi kéo.",
      fit_checklist: [
        "Mặt trái ren ép keo lụa mỏng không gây ngứa cổ/vai (lỗi hay bị khách hoàn ở đồ ren).",
        "Kế thừa sức hút ROAS 10,38x của ROSA LACE TRẮNG nhưng tối ưu rập dễ mặc hơn.",
        "Đường may cuốn bọc sạch sẽ bên trong xứng tầm Quiet Luxury.",
      ],
      sizes: [
        { size: "S", bust: "82-85", waist: "64-67", hip: "88-92", length: "109" },
        { size: "M", bust: "86-89", waist: "68-71", hip: "93-96", length: "111" },
        { size: "L", bust: "90-94", waist: "72-76", hip: "97-101", length: "113" },
      ],
    },
    {
      code: "CHY-NEW-06",
      name: "Set Áo Peplum Dệt Gân & Chân Váy Bút Chì — AUREL",
      category: "tweed_set",
      tier: "AOV CAO > 1,2 TRIỆU · TÔN DÁNG",
      target_price: "1.350.000đ",
      fabric_name: "Dệt Gân Cao Cấp 290gsm Đứng Phom",
      fabric_texture: "crepe",
      fabric_composition: "68% Viscose · 28% Nylon · 4% Spandex co giãn nhẹ",
      lining: "Lót lụa mềm mát, đường xẻ sau chân váy đi lại thoải mái",
      colors: [
        { name: "Kem Cát Sand", hex: "#DDD0BF" },
        { name: "Nâu Cacao", hex: "#765B4B" },
        { name: "Đen Tuyền", hex: "#1F1F23" },
      ],
      front_details: "Áo peplum chiết eo che vòng 2 tinh tế, hàng cúc bọc đồng màu tối giản; chân váy midi dáng ôm vừa phải tôn đường cong.",
      back_details: "Khóa kéo giọt lệ sau áo & chân váy, xẻ tà sau 18cm giúp bước đi thoải mái không căng gối.",
      fit_checklist: [
        "Biên độ hông chân váy +2,5cm co giãn nhẹ chống lỗi chật mông.",
        "Gấu áo peplum phủ qua cạp váy 10cm, không hở bụng khi giơ tay.",
        "Chuẩn phong cách Quiet Luxury cho khách nữ văn phòng 25–44 tuổi.",
      ],
      sizes: [
        { size: "S", bust: "82-85", waist: "64-67", hip: "88-92", length: "54 / 72" },
        { size: "M", bust: "86-89", waist: "68-71", hip: "93-96", length: "55 / 74" },
        { size: "L", bust: "90-94", waist: "72-76", hip: "97-101", length: "56 / 75" },
      ],
    },
  ];
  return catalog.slice(0, count).map((item, idx) => ({
    ...item,
    tier: item.tier.includes(brandName) ? item.tier : item.tier,
    code: item.code || `CHY-NEW-0${idx + 1}`,
  }));
}

async function generateSpecsWithCodexLive(
  count: number,
  taskTitle: string,
  taskDescription: string,
  brandName: string
): Promise<DesignSpecItem[] | null> {
  const tmpOut = path.join(os.tmpdir(), `design_specs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.json`);
  const prompt = [
    `BẠN LÀ GIÁM ĐỐC SÁNG TẠO THỜI TRANG CỦA ${brandName} (phong cách Quiet Luxury / Smart Office Fashion cho nữ 25–44 tuổi).`,
    `Yêu cầu của Chủ tịch: "${taskTitle}" — ${taskDescription}`,
    `Hãy thiết kế ĐÚNG ${count} MẪU THỜI TRANG MỚI HOÀN CHỈNH NGAY LẬP TỨC.`,
    `TUYỆT ĐỐI KHÔNG chạy lệnh shell, KHÔNG đọc file ngoài. Trả về DUY NHẤT 1 mảng JSON hợp lệ gồm ${count} phần tử:`,
    `[`,
    `  {`,
    `    "code": "CHY-TK01",`,
    `    "name": "Tên mẫu tiếng Việt + tên BST sang trọng",`,
    `    "category": "midi_dress | long_sleeve_dress | tweed_set | blazer_set | skirt_set",`,
    `    "tier": "DÒNG DỄ MẶC · CHỐT NHANH hoặc AOV CAO > 1,2 TRIỆU · QUIET LUXURY",`,
    `    "target_price": "1.290.000đ",`,
    `    "fabric_name": "Tên loại vải chính cụ thể + định lượng gsm",`,
    `    "fabric_texture": "tweed | silk | lace | crepe | stripe",`,
    `    "fabric_composition": "Thành phần sợi cụ thể",`,
    `    "lining": "Loại lót & phụ kiện",`,
    `    "colors": [{"name": "Kem Ngà", "hex": "#E8DFD5"}, {"name": "Nâu Tây", "hex": "#8C735B"}, {"name": "Đen Tuyền", "hex": "#232327"}],`,
    `    "front_details": "Mô tả chi tiết thiết kế mặt trước (25-40 từ)",`,
    `    "back_details": "Mô tả chi tiết thiết kế mặt sau, khóa kéo, đường chiết (20-35 từ)",`,
    `    "fit_checklist": ["Tiêu chí kiểm form 1 chống hoàn", "Tiêu chí 2", "Tiêu chí 3"],`,
    `    "sizes": [{"size":"S","bust":"82-85","waist":"64-67","hip":"88-91","length":"108"},{"size":"M","bust":"86-89","waist":"68-71","hip":"92-95","length":"110"},{"size":"L","bust":"90-94","waist":"72-76","hip":"96-100","length":"112"}]`,
    `  }`,
    `]`,
  ].join("\n");

  const pyCmd = process.platform === "win32" ? "python" : "python3";
  const pyLauncher = `
import shutil, subprocess, sys, tempfile
codex = shutil.which("codex.cmd") or shutil.which("codex.exe") or shutil.which("codex")
if not codex:
    sys.exit(2)
prompt = sys.stdin.read()
out_file = sys.argv[1]
cmd = [codex, "exec", "--skip-git-repo-check", "--sandbox", "read-only", "-c", 'model_reasoning_effort="low"', "-o", out_file, "-"]
p = subprocess.run(cmd, cwd=tempfile.gettempdir(), input=prompt, text=True, encoding="utf-8", errors="replace", capture_output=True, timeout=50)
sys.exit(p.returncode)
`;

  try {
    const code = await new Promise<number>((resolve) => {
      const child = spawn(pyCmd, ["-c", pyLauncher, tmpOut], {
        cwd: os.tmpdir(),
        shell: false,
        windowsHide: true,
      });
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          try {
            child.kill("SIGKILL");
          } catch {}
          resolve(124);
        }
      }, 55000);
      child.on("error", () => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(1);
        }
      });
      child.on("close", (c) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(c ?? 1);
        }
      });
      try {
        child.stdin?.write(prompt, "utf-8");
        child.stdin?.end();
      } catch {}
    });

    if (code === 0 && fs.existsSync(tmpOut)) {
      const raw = fs.readFileSync(tmpOut, "utf-8").trim();
      try {
        fs.unlinkSync(tmpOut);
      } catch {}
      const match = raw.match(/\[[\s\S]*\]/);
      if (match) {
        const parsed = JSON.parse(match[0]);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.slice(0, count).map((x: any, idx: number) => ({
            code: String(x.code || `CHY-TK0${idx + 1}`),
            name: String(x.name || `Mẫu thiết kế mới #${idx + 1}`),
            category: String(x.category || "midi_dress"),
            tier: String(x.tier || "BST MỚI · QUIET LUXURY"),
            target_price: String(x.target_price || "1.290.000đ"),
            fabric_name: String(x.fabric_name || "Vải cao cấp đứng form"),
            fabric_texture: String(x.fabric_texture || "crepe"),
            fabric_composition: String(x.fabric_composition || "65% Viscose · 30% Poly · 5% Spandex"),
            lining: String(x.lining || "Lót lụa Habutai mềm mát"),
            colors:
              Array.isArray(x.colors) && x.colors.length > 0
                ? x.colors.map((c: any) => ({ name: String(c.name || "Màu chuẩn"), hex: /^#[0-9a-fA-F]{6}$/.test(String(c.hex || "")) ? String(c.hex) : "#E8DFD5" }))
                : [{ name: "Kem Ngà", hex: "#E8DFD5" }, { name: "Nâu Tây", hex: "#8C735B" }],
            front_details: String(x.front_details || "Phom dáng tinh gọn tôn eo."),
            back_details: String(x.back_details || "Khóa giọt lệ ẩn sau lưng, chiết eo vừa vặn."),
            fit_checklist: Array.isArray(x.fit_checklist) && x.fit_checklist.length > 0 ? x.fit_checklist.map(String) : ["Kiểm tra vòng eo & hạ ngực chuẩn size S/M/L."],
            sizes:
              Array.isArray(x.sizes) && x.sizes.length > 0
                ? x.sizes
                : [
                    { size: "S", bust: "82-85", waist: "64-67", hip: "88-91", length: "108" },
                    { size: "M", bust: "86-89", waist: "68-71", hip: "92-95", length: "110" },
                    { size: "L", bust: "90-94", waist: "72-76", hip: "96-100", length: "112" },
                  ],
          }));
        }
      }
    }
  } catch {}

  try {
    if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
  } catch {}
  return null;
}

async function tryGeminiPhotorealImage(promptText: string, apiKey: string, outPath: string): Promise<boolean> {
  if (!apiKey) return false;
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: promptText }] }],
        generationConfig: { responseModalities: ["IMAGE"] },
      }),
      signal: AbortSignal.timeout(35000),
    });
    if (!resp.ok) return false;
    const j: any = await resp.json();
    const parts = j?.candidates?.[0]?.content?.parts || [];
    const imgPart = parts.find((p: any) => p?.inlineData?.data || p?.inline_data?.data);
    const b64 = imgPart?.inlineData?.data || imgPart?.inline_data?.data;
    if (!b64) return false;
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, Buffer.from(b64, "base64"));
    return true;
  } catch {
    return false;
  }
}

export async function generateDesignImagesForTask(params: {
  dept: any;
  agentName: string;
  employeeCode: string;
  taskTitle: string;
  taskDescription: string;
  envMap?: Record<string, string>;
}): Promise<GeneratedDesignAsset[]> {
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  ensureStructuredBusinessDataDirs();

  const brandName = (cfg.company_name || "DESIGN BY CHY").toUpperCase();
  const count = extractRequestedDesignCount(`${params.taskTitle} ${params.taskDescription}`);
  const deptSlug = getDepartmentDataSlug(params.dept);
  const deptCode = String(params.dept?.code || "TK").toUpperCase();

  // 1. Generate tailored design specs (LIVE Codex OAuth -> fallback catalog)
  let specs = await generateSpecsWithCodexLive(count, params.taskTitle, params.taskDescription, brandName);
  if (!specs || specs.length < count) {
    const defaults = defaultFashionSpecs(count, brandName);
    specs = specs && specs.length > 0 ? [...specs, ...defaults.slice(specs.length)].slice(0, count) : defaults;
  }

  const outDesignsDir = path.join(root, "BUSINESS DATA", "OUT", deptSlug, "designs");
  const deptSanPhamDir = path.join(root, params.dept.path, "SAN-PHAM");
  fs.mkdirSync(outDesignsDir, { recursive: true });
  fs.mkdirSync(deptSanPhamDir, { recursive: true });

  const scriptPath = path.join(root, "00-TAI-NGUYEN-TAP-DOAN", "TOOLS", "render_design_images.py");
  const stamp = Date.now().toString(36).slice(-4);

  const itemsForRenderer = specs.map((sp, idx) => {
    const fileName = buildCompliantFileName({
      title: `MauThietKe_${idx + 1}_${sp.code}_${sp.name.slice(0, 26)}`,
      agent: params.agentName || "NhatMinh",
      dept_code: deptCode,
      ext: "png",
    });
    const outBizPath = path.join(outDesignsDir, fileName);
    const outDeptPath = path.join(deptSanPhamDir, fileName);
    return {
      ...sp,
      _fileName: fileName,
      _outBizPath: outBizPath,
      _outDeptPath: outDeptPath,
      output_paths: [outBizPath, outDeptPath],
    };
  });

  // 2. Render crisp 1400x920 Retina PNG Atelier Design Plates via Playwright Chromium
  const tmpSpecPath = path.join(os.tmpdir(), `atelier_spec_${Date.now()}_${stamp}.json`);
  fs.writeFileSync(
    tmpSpecPath,
    JSON.stringify(
      {
        brand_name: brandName,
        designer_label: `${params.agentName} (${params.employeeCode}) — ${params.dept.name}`,
        created_date: nowDateStr(),
        designs: itemsForRenderer,
      },
      null,
      2
    ),
    "utf-8"
  );

  let renderedOk = false;
  if (fs.existsSync(scriptPath)) {
    const pyCmd = process.platform === "win32" ? "python" : "python3";
    renderedOk = await new Promise<boolean>((resolve) => {
      const child = spawn(pyCmd, [scriptPath, tmpSpecPath], {
        cwd: os.tmpdir(),
        shell: false,
        windowsHide: true,
      });
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          try {
            child.kill("SIGKILL");
          } catch {}
          resolve(false);
        }
      }, 60000);
      child.on("error", () => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(false);
        }
      });
      child.on("close", (c) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(c === 0);
        }
      });
    });
  }
  try {
    if (fs.existsSync(tmpSpecPath)) fs.unlinkSync(tmpSpecPath);
  } catch {}

  // Optional Tier-1 photorealistic Gemini Image bonus if GEMINI_API_KEY is configured
  const geminiKey = (params.envMap?.GEMINI_API_KEY || params.envMap?.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || "").trim();

  const assets: GeneratedDesignAsset[] = [];
  for (const it of itemsForRenderer) {
    if (fs.existsSync(it._outBizPath)) {
      const st = fs.statSync(it._outBizPath);
      const explorerPath = `OUT/${deptSlug}/designs/${it._fileName}`;
      assets.push({
        id: `DES-${stamp}-${it.code}`,
        code: it.code,
        name: it.name,
        tier: it.tier,
        target_price: it.target_price,
        fabric_name: it.fabric_name,
        summary: `${it.front_details} | Mặt sau: ${it.back_details} | Vải: ${it.fabric_name}`,
        filename: it._fileName,
        stored_name: it._fileName,
        relative_path: `BUSINESS DATA/${explorerPath}`,
        explorer_path: explorerPath,
        preview_url: `/api/business-data/raw?path=${encodeURIComponent(explorerPath)}`,
        size_bytes: st.size,
        engine: renderedOk ? "Atelier Playwright 2x Retina PNG" : "Design Renderer",
      });
    }

    // If user later adds GEMINI_API_KEY, also produce a photorealistic fashion model photo per design!
    if (geminiKey) {
      const photoFile = it._fileName.replace(/\.png$/i, "_LookbookPhoto.png");
      const photoBizPath = path.join(outDesignsDir, photoFile);
      const photoOk = await tryGeminiPhotorealImage(
        `High-fashion editorial studio lookbook photography for ${brandName} Quiet Luxury Vietnamese women's fashion: ${it.name}. Fabric: ${it.fabric_name}. Front details: ${it.front_details}. Colors: ${it.colors.map((c) => c.name).join(", ")}. Clean ivory studio backdrop, natural soft daylight, full-body front view, sharp tailoring.`,
        geminiKey,
        photoBizPath
      );
      if (photoOk && fs.existsSync(photoBizPath)) {
        const photoDeptPath = path.join(deptSanPhamDir, photoFile);
        try {
          fs.copyFileSync(photoBizPath, photoDeptPath);
        } catch {}
        const st2 = fs.statSync(photoBizPath);
        const exp2 = `OUT/${deptSlug}/designs/${photoFile}`;
        assets.push({
          id: `PHOTO-${stamp}-${it.code}`,
          code: `${it.code}-PHOTO`,
          name: `${it.name} (Ảnh Mẫu Studio AI)`,
          tier: it.tier,
          target_price: it.target_price,
          fabric_name: it.fabric_name,
          summary: `Ảnh phối mẫu studio photorealistic tạo trực tiếp bằng Gemini Image API.`,
          filename: photoFile,
          stored_name: photoFile,
          relative_path: `BUSINESS DATA/${exp2}`,
          explorer_path: exp2,
          preview_url: `/api/business-data/raw?path=${encodeURIComponent(exp2)}`,
          size_bytes: st2.size,
          engine: "google/gemini-2.5-flash-image (LIVE)",
        });
      }
    }
  }

  return assets;
}
