# ĐẶC TẢ SỬ DỤNG PHÒNG MARKETING — TẬP ĐOÀN `NEXTAI` (AGENT-ORCHESTRATOR EDITION)

> [!IMPORTANT]
> **Bản nâng cấp Tập đoàn v5.0:** Tài liệu gốc toàn Tập đoàn (9 Orchestrator, Web Portal Chủ tịch, Paseo & Nhà máy nhân bản Công ty Mẫu) nằm tại [README.md](../../README.md) ở thư mục gốc. File này là tài liệu tham khảo chuyên sâu cho riêng **Phòng Marketing (`orch-marketing`)**.

**Tài liệu cầm tay chỉ việc** — Hỗ trợ vận hành dây chuyền Content Automation 4 kênh của Phòng Marketing trong hệ sinh thái Tập đoàn `NextAI`.

---

## PHẦN 1 — BỨC TRANH TỔNG THỂ: AI LÀM GÌ, ANH LÀM GÌ?

Hệ thống của anh được chia làm **3 lớp tách bạch**, anh chỉ cần đứng ở đỉnh (lớp CEO) để duyệt kết quả:

```mermaid
flowchart TB
    subgraph CEO["👑 LỚP 1: ANH (CEO CÔNG TY 1 NGƯỜI - CHỈ 10–15 PHÚT/NGÀY)"]
        IN["1. Thả link Video / Source App mới vào Hộp thư (inbox_links.txt)"]
        APP["2. Xem Kanban PC hoặc App AO Mobile trên Điện thoại\n(Nhận Push Notification ở cột 'Needs you' & bấm Duyệt)"]
    end

    subgraph SHELL["🖥️ LỚP 2: PHẦN MỀM ORCHESTRATOR (VỎ ĐIỀU PHỐI - DÙNG NGUYÊN BẢN)"]
        SIMON["Chánh Văn Phòng Simon (Project Orchestrator)\nTự đọc AGENTS.md + goals.md -> Chia việc qua ao spawn"]
        WORKTREE["Các Worker chạy song song trong Git Worktree cách ly\n(Không giẫm chân lên code của nhau)"]
        GATE["Cổng Phản Biện (PHAN-BIEN / ao review)\nSoi sót brand cũ, Live Ads Key -> Lỗi tự đẩy về sửa"]
    end

    subgraph BRAIN["⚙️ LỚP 3: KHO LUẬT & NHÀ MÁY PYTHON (E:\1COMPANY\VAN-HANH)"]
        RULES["AGENTS.md · CLAUDE.md · .clinerules · goals.md · 4 Skills\n(Đặc tả kịch bản từ yeu_cau.txt & Task.txt)"]
        SCRIPTS["Nhà máy chạy ngầm 0 tốn Token:\nnextai_automation_tools.py · one_company_34_agents_runner.py\n(yt-dlp, Whisper CUDA, FFmpeg lách bản quyền, Port 1000-10000)"]
    end

    IN --> SIMON
    SIMON <--> RULES
    SIMON --> WORKTREE --> SCRIPTS
    WORKTREE --> GATE
    GATE -->|"Cần Sếp quyết (Live Ads / Chi tiền / Store)"| APP
    GATE -->|"Xanh sạch -> Ready to merge"| APP
```

### Quy tắc vàng cần nhớ
1. **Anh KHÔNG quản lý vi mô từng con AI nữa:** Việc của anh là đưa **Đầu vào** (`NHIEM-VU/inbox_links.txt` hoặc thả source vào `SOURCE/input_apps/`) và ra **Quyết định cuối (`Escalation`)**.
2. **Mọi thứ đã viết sẵn thành Luật & Skills trong `VAN-HANH`:** Bất kỳ AI nào anh bật lên (Claude Code, Codex, Gemini, Qwen, DeepSeek...) đều tự đọc [AGENTS.md](AGENTS.md), [goals.md](goals.md), [PROJECT_ERROR.md](CONTEXT-WIKI/PROJECT_ERROR.md) và 4 bộ kỹ năng trong [.agents/skills/](.agents/skills/).

---

## PHẦN 2 — GIAI ĐOẠN 0: CÀI ĐẶT LẦN ĐẦU TIÊN (CHỈ LÀM 1 LẦN TRONG 15 PHÚT)

Nếu máy tính của anh vừa mới tích hợp xong repo `VAN-HANH` nhưng chưa cài phần mềm `Orchestrator`, hãy làm lần lượt đúng **4 bước** dưới đây:

### Bước 0.1 — Chuẩn bị ít nhất 1 công cụ AI Coding CLI trên máy
`Orchestrator` không tự nghĩ ra trí thông minh mà nó điều khiển các công cụ AI CLI đã đăng nhập sẵn trên Windows của anh (như **Claude Code**, **Codex**, **Gemini CLI**, **Qwen Code**, **Aider**, **Cline**...).
* Mở PowerShell kiểm tra nhanh xem máy đã nhận công cụ nào:
  ```powershell
  claude --version; codex --version; gemini --version; qwen --version
  ```
* Đảm bảo anh đã đăng nhập tài khoản (hoặc cấu hình API Key) cho ít nhất **1–2 công cụ** (ví dụ: 1 con mạnh như `claude` / `codex` cho Chỉ huy, và 1 con rẻ/nhanh cho Worker).

### Bước 0.2 — Tải và Cài đặt `Orchestrator` Desktop (.exe)
1. Vào thư mục `E:\1COMPANY\VAN-HANH` và **nhấp đúp** file [KHOI_DONG_ORCHESTRATOR.bat](KHOI_DONG_ORCHESTRATOR.bat).
2. Vì máy chưa cài sẵn `ao`, màn hình đen sẽ hỏi:
   `Ban co muon tu dong tai bo cai Windows chinh thuc ... ngay bay gio khong? [Y/N]`
3. Gõ **`Y`** rồi nhấn `Enter`. Script sẽ tự tải `agent-orchestrator-win32-x64.exe` về `SOURCE/installer/` và bật trình cài đặt lên cho anh bấm `Next -> Install`.

> [!NOTE]
> Sau khi cài đặt `.exe` xong, hãy **đóng và mở lại cửa sổ Terminal mới** (hoặc khởi động ứng dụng Orchestrator vừa cài) để Windows nhận diện được lệnh `ao` trên `PATH`.

### Bước 0.3 — Bơm tự động Dự án, 4 nút `Cues` và 2 lịch `Cron`
1. Nhấp đúp lại [KHOI_DONG_ORCHESTRATOR.bat](KHOI_DONG_ORCHESTRATOR.bat) **lần thứ hai**.
2. Lúc này đã có `ao`, script [bootstrap_orchestrator.ps1](SOURCE/scripts/bootstrap_orchestrator.ps1) sẽ tự động chạy hết toàn bộ phần cấu hình cho anh (không bị trùng lặp nếu chạy lại nhiều lần):
   - Bật Orchestrator Daemon (`ao start`).
   - Đăng ký repo `E:\1COMPANY\VAN-HANH` với ID **`nextai-van-hanh`**, đặt nhánh gốc là `main`, gắn file luật mặc định là `AGENTS.md`.
   - Nạp sẵn **4 nút bấm nhanh (`Project Cues`)**:
     1. `1. Do Smart Things (Tu chu toan cong ty)`
     2. `2. Rebrand App/Game sang NextAI (Task.txt)`
     3. `3. San xuat & Dong goi Video 4 Kenh (yeu_cau.txt)`
     4. `4. Chay Kiem Tra Nhanh He Thong (Command Cue)`
   - Nạp sẵn **2 lịch tự hành mỗi ngày (`Asia/Ho_Chi_Minh`)**:
     - **`07:30` sáng:** `Ca sang 07:30 - Do Smart Things`
     - **`20:30` tối:** `Ca toi 20:30 - Ra soat & Bao cao CEO`
3. Chạy thử trong Terminal để kiểm tra toàn bộ AI Harness nào đã sẵn sàng trên máy:
   ```powershell
   ao agent ls --refresh
   ```

### Bước 0.4 — Kết nối Điện Thoại (`AO Mobile`) Để Duyệt Việc Từ Xa
1. Tải app **AO Mobile** trên điện thoại ([iPhone App Store](https://apps.apple.com/app/ao-mobile/id6792552173) hoặc [Android Google Play](https://play.google.com/store/apps/details?id=aoagents.dev)).
2. Trên ứng dụng Orchestrator Desktop ở máy tính, vào **Settings $\rightarrow$ Connect Mobile**.
3. Dùng điện thoại **quét mã QR** hiện trên màn hình. Từ giây phút này, dù anh đi ra ngoài, hễ Agent cần hỏi hay báo xong việc là điện thoại rung ngay!

---

## PHẦN 3 — BẮT ĐẦU TỪ ĐÂU? 3 KỊCH BẢN CẦM TAY CHỈ VIỆC NGAY HÔM NAY

Sau khi xong Giai đoạn 0, anh hãy bắt đầu đúng theo thứ tự từ Kịch bản 1 $\rightarrow$ Kịch bản 2 $\rightarrow$ Kịch bản 3 để làm chủ hệ thống ngay trong ngày đầu tiên:

### KỊCH BẢN 1 (Bắt đầu trong 2 phút): Chạy thử lệnh 3 chữ `"do smart things"`
*Mục tiêu: Làm quen cách bấm 1 nút để cả hệ thống tự kiểm tra sức khỏe công cụ, đọc `goals.md`, đẻ task và báo cáo lên bảng điều khiển.*

1. **Thao tác:**
   - Mở ứng dụng **Orchestrator Desktop** $\rightarrow$ chọn dự án **`NextAI 1-Person Company (nextai-van-hanh)`**.
   - Mở phiên **Orchestrator chính** (hoặc tạo mới 1 phiên Orchestrator).
   - **Cách A (Nhanh nhất):** Bấm nút **Play (`▶` Cue)** trong thanh công cụ phiên chat $\rightarrow$ chọn **`1. Do Smart Things (Tu chu toan cong ty)`**.
   - **Cách B (Gõ tay):** Nhắn đúng 3 chữ: **`do smart things`**.
2. **Điều gì tự động xảy ra sau đó?**
   - AI tự đọc [AGENTS.md](AGENTS.md), [goals.md](goals.md), [PROJECT_ERROR.md](CONTEXT-WIKI/PROJECT_ERROR.md) và [inbox_links.txt](NHIEM-VU/inbox_links.txt).
   - AI gọi chạy [one_company_34_agents_runner.py](SOURCE/scripts/one_company_34_agents_runner.py) để kiểm tra `FFmpeg`, `yt-dlp`, `Node.js`, quét cổng trống `1000..10000` (ra cổng `:1000`), và kiểm tra xem điện thoại `Samsung A50` có đang bật ADB không.
   - AI cập nhật báo cáo vào [BAO_CAO_TONG_HOP_34_AGENTS.json](AGENT-BAO-CAO/BAO_CAO_TONG_HOP_34_AGENTS.json) và [TRUNG_TAM_CHI_HUY_1COMPANY.html](TRUNG_TAM_CHI_HUY_1COMPANY.html).
3. **Anh kiểm tra kết quả ở đâu?**
   - Nếu AI cần anh quyết định, thẻ công việc nhảy lên cột **`Needs you`** trên bảng Kanban (và báo về **AO Mobile**), đồng thời ghi chi tiết tại [ESCALATION_CHO_SEP_DUYET.json](KE-HOACH-CEO/ESCALATION_CHO_SEP_DUYET.json).
   - Mở trình duyệt xem [TRUNG_TAM_CHI_HUY_1COMPANY.html](TRUNG_TAM_CHI_HUY_1COMPANY.html) để ngắm toàn cảnh 6 Giám đốc & 34 Agent.

---

### KỊCH BẢN 2 (Kiếm Traffic & Tiền theo [yeu_cau.txt](yeu_cau.txt)): Dây chuyền Sản xuất Video & Đăng 4 Kênh
*Mục tiêu: Biến 1 link video Facebook/YouTube/TikTok bất kỳ thành video đã biến đổi lách bản quyền + bộ bài đăng cho Facebook Reels, YouTube Shorts, Threads, X kèm CTA kéo về Web AdSense / App AdMob / Affiliate.*

1. **Việc duy nhất anh cần làm (30 giây):**
   - Mở tệp [NHIEM-VU/inbox_links.txt](NHIEM-VU/inbox_links.txt).
   - Dán các link video anh muốn cày vào cuối file (mỗi dòng 1 link), rồi bấm `Ctrl + S` lưu lại (nhớ `git add` / `commit` hoặc báo trực tiếp trong chat nếu cần chia cho Worktree).
2. **Kích hoạt:**
   - Trong Orchestrator, bấm nút **Play (`▶` Cue)** $\rightarrow$ chọn **`3. San xuat & Dong goi Video 4 Kenh (yeu_cau.txt)`** *(hoặc nhắn vào Chat kèm luôn link: `"Xử lý link video này theo content-monetization-factory: https://..."`)*.
3. **Đội Agent tự chạy những gì?**
   - Thực thi theo [content-monetization-factory/SKILL.md](.agents/skills/content-monetization-factory/SKILL.md):
     - Tải video bằng `yt-dlp --ignore-errors` (`ERR-002`).
     - Tách âm thanh & chạy **Whisper CUDA (`fp16=False`)** (`ERR-001`) tách phụ đề Việt/Anh.
     - Sinh lệnh biến đổi chống trùng bản quyền bằng `generate_anti_copyright_ffmpeg_command()` trong [nextai_automation_tools.py](SOURCE/scripts/nextai_automation_tools.py) (`scale=1112:1978,crop=1080:1920`, chỉnh màu `eq`, tốc độ `1.02x`, xóa metadata `-map_metadata -1`).
     - Sinh gói bài đăng đầy đủ cho **FB Reels (kèm Pinned Comment)**, **YouTube Shorts**, **Threads (chuỗi 3 bài)**, và **X** qua `generate_multichannel_distribution_pack()` $\rightarrow$ xuất kết quả ra `NHIEM-VU/TASK_01_Content_Pipeline_And_AntiCopyright.json` và đính kèm artifact.
4. **Cách lấy thành phẩm & Mở rộng hàng ngàn Page:**
   - Video thành phẩm & gói caption/CTA nằm sẵn trong thư mục báo cáo artifact của phiên làm việc đó và `NHIEM-VU/`.
   - **Lưu ý quy mô:** Agent không tự bấm đăng hàng loạt lên cụm Page mới nếu anh chưa phê duyệt thông số Proxy/Antidetect & cấu hình tài khoản.

---

### KỊCH BẢN 3 (Xây Sản Phẩm Sở Hữu theo [Task.txt](Task.txt)): Tái Dựng Game/App `NextAI` + Backend + Web Portal
*Mục tiêu: Đưa 1 source game/app (hoặc APK decompile) vào để AI làm sạch 100% thương hiệu cũ, đổi sang `com.nextai.solution`, gắn AdMob Test Keys, dựng Backend TypeScript/Node.js, đưa lên Web Game HTML5 và test trên máy thật Samsung A50.*

1. **Chuẩn bị đầu vào:**
   - Tạo thư mục chứa source cần làm lại, ví dụ: `E:\1COMPANY\VAN-HANH\SOURCE\input_apps\game_01\`.
2. **Kích hoạt:**
   - Bấm nút **Play (`▶` Cue)** $\rightarrow$ chọn **`2. Rebrand App/Game sang NextAI (Task.txt)`**, sau đó nhắn bổ sung tên thư mục source: *"Làm cho source tại `SOURCE/input_apps/game_01/`"*.
3. **Quá trình Orchestrator tự chia quân chạy song song:**
   - **Worker 1 (Kotlin + Jetpack Compose):** Áp dụng [rebrand-nextai-app/SKILL.md](.agents/skills/rebrand-nextai-app/SKILL.md), gọi `sanitize_code_text_to_nextai()` xóa sạch tên gốc $\rightarrow$ đổi thành `nextai` / `com.nextai.solution` / `nextai.global`, khóa chặt **Google AdMob Test Keys** (`ca-app-pub-3940256099942544/...`), tải đủ 100% asset còn thiếu từ CDN/R2/S3.
   - **Worker 2 (Backend TS + Web Portal):** Dựng `Backend/` (TypeScript + Node.js, API, CMS, Relational & OLAP schema + seed data) dùng hàm `find_available_port(1000, 10000)` để tránh đụng cổng đang chạy, đồng thời nhúng bản web game vào [nextai_web_game_portal.html](SOURCE/nextai_web_game_portal.html) và mở xem trước qua `ao preview`.
   - **Kết nối máy thật `SAMSUNG A50` để test (`Task.txt` mục 8):**
     - Trên điện thoại Samsung A50: bật *Tùy chọn nhà phát triển (Developer Options)* $\rightarrow$ bật *Gỡ lỗi không dây (Wireless Debugging)*.
     - Nếu máy tính chưa pair với điện thoại ở `192.168.1.2:35977` (port ghép `28721`, mã `741742`), chỉ cần nhấp đúp [AUTO_RETRY_ADB_SAMSUNG_A50.bat](NHIEM-VU-LAM-LAI/AUTO_RETRY_ADB_SAMSUNG_A50.bat).
     - Nếu điện thoại đang tắt Wi-Fi Debugging, hệ thống tuân thủ `ERR-003` (tuyệt đối không báo "Đã test thành công" giả tạo mà gửi `ao report --stuck` nhắc anh bật lại).
   - **Cổng Phản Biện `PHAN-BIEN`:** Chạy [critic-qa-gate/SKILL.md](.agents/skills/critic-qa-gate/SKILL.md) (hoặc `ao review trigger`) soi 100% xem còn sót chữ brand cũ hay lộ Live Key nào không. Đạt hết mới chuyển sang cột **`Ready to merge`** để anh bấm **Merge**!

---

## PHẦN 4 — LỊCH SINH HOẠT HẰNG NGÀY CỦA CEO 1 NGƯỜI (CHỈ 10–15 PHÚT/NGÀY)

Sau khi nạp 2 lịch tự động ở Bước 0.3, guồng quay hằng ngày của công ty diễn ra gần như tự động:

| Khung giờ | Hệ thống tự làm gì? | Việc anh (CEO) cần làm (Mỗi lần ~5 phút) |
| :--- | :--- | :--- |
| **07:30 Sáng** *(Tự động)* | Lịch `Ca sang 07:30 - Do Smart Things` tự kích hoạt Simon quét `inbox_links.txt` & `NHIEM-VU-LAM-LAI/` và phân việc cho Worker. | Mở điện thoại (`AO Mobile`) xem thông báo tóm tắt đầu ngày; bấm **`Approve`** các mục đang chờ nếu cần. |
| **Trong ngày** *(Tùy ý anh)* | Các Worker chạy ngầm trong Git Worktree riêng; gặp lỗi Reviewer tự bắt sửa. | Bất cứ lúc nào thấy link video hay hoặc kiếm được source game/app mới $\rightarrow$ thả vào `NHIEM-VU/inbox_links.txt` hoặc gõ 1 dòng vào App điện thoại. |
| **20:30 Tối** *(Tự động)* | Lịch `Ca toi 20:30 - Ra soat & Bao cao CEO` tổng hợp kết quả ngày, cập nhật `PROJECT_ERROR.md` / `ACQUIREMENTS.md`, và ghi ý tưởng 10x. | Ngồi 10 phút trước Desktop: kiểm tra các thẻ ở cột **`Ready to merge`** $\rightarrow$ xem `ao preview` $\rightarrow$ bấm **Merge** vào nhánh `main`; quyết định các mục trong `ESCALATION_CHO_SEP_DUYET.json`. |

---

## PHẦN 5 — BẢN ĐỒ Ý NGHĨA TỪNG THƯ MỤC & TỆP TRONG `E:\1COMPANY\VAN-HANH`

Để anh **không bị ngợp** bởi nhiều file trong repo, chỉ cần phân biệt rõ cột *"Anh nên mở"* và cột *"Để AI tự lo"*:

| Thư mục / Tệp | Ai dùng chính? | Ý nghĩa & Cách sử dụng nhanh |
| :--- | :---: | :--- |
| [KHOI_DONG_ORCHESTRATOR.bat](KHOI_DONG_ORCHESTRATOR.bat) | **Anh bấm** | Chạy cài đặt / bật Orchestrator & đồng bộ Cues, Cron. |
| [NHIEM-VU/inbox_links.txt](NHIEM-VU/inbox_links.txt) | **Anh thả vào** | Hộp thư nhận link Video / đường dẫn Source mới hằng ngày. |
| [KE-HOACH-CEO/ESCALATION_CHO_SEP_DUYET.json](KE-HOACH-CEO/ESCALATION_CHO_SEP_DUYET.json) | **Anh duyệt** | Những quyết định hệ trọng AI không dám tự làm (chi tiền, Live Ads, xuất bản hàng loạt). |
| [TRUNG_TAM_CHI_HUY_1COMPANY.html](TRUNG_TAM_CHI_HUY_1COMPANY.html) | **Anh xem** | Giao diện bảng chỉ huy trực quan của Đội 34 Agent (`do smart things`). |
| [DO_SMART_THINGS.bat](DO_SMART_THINGS.bat) | **Anh bấm** *(Khi chạy offline không mở App AO)* | Kích hoạt nhanh bộ script Python `one_company_34_agents_runner.py` trực tiếp trên Windows và tự mở Dashboard HTML. |
| [goals.md](goals.md), [yeu_cau.txt](yeu_cau.txt), [Task.txt](Task.txt) | **Anh sửa khi đổi chiến lược** | Kim chỉ nam mục tiêu công ty. Mỗi quý anh cập nhật 1 lần thì cả 34 Agent tự đổi hướng theo. |
| [AGENTS.md](AGENTS.md), [CLAUDE.md](CLAUDE.md), [.clinerules](.clinerules) | **AI tự đọc** | Hiến pháp điều phối lệnh `ao` CLI chung cho toàn bộ hơn 35 loại AI Agent. |
| [.agents/skills/](.agents/skills/) & [.claude/skills/](.claude/skills/) | **AI tự đọc** | 4 quy trình chuyên môn (`do-smart-things`, `rebrand-nextai-app`, `content-monetization-factory`, `critic-qa-gate`). |
| `CONTEXT-WIKI/` ([company_profile_nextai.md](CONTEXT-WIKI/company_profile_nextai.md), [PROJECT_ERROR.md](CONTEXT-WIKI/PROJECT_ERROR.md), [ACQUIREMENTS.md](CONTEXT-WIKI/ACQUIREMENTS.md)) | **AI tự đọc & ghi thêm** | Trí nhớ dài hạn của công ty: giúp AI ngày càng khôn ra và không lặp lại lỗi cũ. |
| `PHAN-BIEN/`, `NHIEM-VU-LAM-LAI/`, `AGENT-BAO-CAO/` | **AI tự xử lý** | Khu vực kiểm duyệt nội bộ và trả hàng làm lại giữa Worker và Thanh tra QA. |
| `SOURCE/` ([nextai_web_game_portal.html](SOURCE/nextai_web_game_portal.html), `scripts/`) | **Code & Công cụ nền** | Cổng Web Game HTML5 và thư viện Python tự động hóa chạy ngầm (`0 tốn Token`). |

---

## PHẦN 6 — CHIẾN LƯỢC CHỌN MODEL TIẾT KIỆM CHI PHÍ ("NOT EVERYTHING NEEDS OPUS")

Áp dụng đúng kinh nghiệm của Allie K. Miller trong video anh đã phân tích:

| Vai trò trong Orchestrator | Khuyến nghị chọn Harness / Model | Lý do tối ưu chi phí & chất lượng |
| :--- | :--- | :--- |
| **1. Project Orchestrator (`Simon` — Tổng chỉ huy)** | Model suy luận mạnh nhất (`Claude Opus` / `Gemini Pro` / `GPT-5`) | Ít lượt gọi nhất, nhưng cần đầu óc sắc bén nhất để đọc `goals.md`, chia đúng việc và không ra quyết định sai. |
| **2. Coding Workers (Dựng Kotlin Compose, Node.js Backend)** | Model tầm trung mạnh về code (`Claude Sonnet` / `Codex` / `Gemini Flash/Pro`) | Viết code nhanh, ít lỗi cú pháp, chi phí hợp lý để chạy nhiều Worktree song song. |
| **3. Sub-agents làm sạch text, đổi brand, đóng gói JSON** | Model siêu nhẹ/rẻ (`Haiku` / `Qwen` / `DeepSeek` / `Gemini Flash-Lite`) | Tiết kiệm 5–10 lần chi phí API cho các việc cày cuốc lặp lại. |
| **4. Reviewer (`Chandler` — Cổng `PHAN-BIEN`)** | Nên dùng **model khác hãng** với Worker (ví dụ: Worker dùng `Qwen`/`Codex` thì Reviewer dùng `Claude`/`Gemini`) | Soi lỗi chéo khách quan, tránh kiểu tự viết tự khen. |
| **5. Tải 1.000 Video / Render FFmpeg / Tách sub Whisper CUDA** | **Script Python/FFmpeg cục bộ (`SOURCE/scripts/`)** | Tốn **0 đồng Token LLM**, chạy tối đa sức mạnh card GPU `GTX 1660 Ti` tại máy. |

---

## PHẦN 7 — CÁC CẤM KỴ SỐNG CÒN & XỬ LÝ SỰ CỐ NHANH (FAQ)

### 3 Điều Tuyệt Đối Cấm (Để Không "Toang" Hệ Thống)
1. ❌ **KHÔNG tự sửa file trong `E:\1COMPANY\VAN-HANH` bừa bãi mà quên `git commit`:**
   - Vì `agent-orchestrator` tách **Git Worktree** trực tiếp từ nhánh `main`. Nếu anh sửa `inbox_links.txt` hay `goals.md` xong hãy nhớ chạy `git add . && git commit -m "update"` (hoặc giao việc trực tiếp qua ô Chat của Orchestrator) để tất cả Worker mới mở ra nhìn thấy dữ liệu mới nhất!
2. ❌ **KHÔNG thay mã Google AdMob / AdSense Live thật khi đang test trên máy Samsung A50:**
   - Rất dễ bị Google khóa vĩnh viễn tài khoản do *Invalid Traffic*. Luôn giữ Test IDs `ca-app-pub-3940256099942544/...` cho đến khi bản build hoàn thiện 100% và được duyệt ở `ESCALATION_CHO_SEP_DUYET.json`.
3. ❌ **KHÔNG cho phép Agent dùng Token LLM để đọc từng frame video hay đăng bài tay quy mô lớn:**
   - Mọi việc nặng về media phải đi qua `SOURCE/scripts/nextai_automation_tools.py`.

### Xử Lý Nhanh 3 Lỗi Thường Gặp
* **Hỏi: Sao máy tính khởi động lại thì không thấy bảng Kanban hoặc không bấm được Cue?**
  * *Trả lời:* Mở **Orchestrator Desktop** (hoặc chạy [KHOI_DONG_ORCHESTRATOR.bat](KHOI_DONG_ORCHESTRATOR.bat)) để Daemon chạy nền hoạt động lại (`ao status --json` báo khỏe).
* **Hỏi: Sao Agent báo `STANDBY_WAIT_WIFI_PAIR` ở thiết bị Samsung A50 (`192.168.1.2:35977`)?**
  * *Trả lời:* Trên điện thoại Samsung A50 có thể đã tự tắt *Wireless Debugging* sau khi mất Wi-Fi hoặc khởi động lại. Bật lại Wireless Debugging trên điện thoại rồi chạy file [AUTO_RETRY_ADB_SAMSUNG_A50.bat](NHIEM-VU-LAM-LAI/AUTO_RETRY_ADB_SAMSUNG_A50.bat).
* **Hỏi: Tôi muốn thêm 1 quy trình kiếm tiền mới (ví dụ tự động làm TikTok Shop hay tự build game Unity) thì sửa ở đâu?**
  * *Trả lời:* Anh không cần sửa code của Orchestrator! Chỉ cần thêm 1 mục vào [goals.md](goals.md) và bảo con **Orchestrator Chính** tự viết thêm 1 thư mục Skill mới trong [.agents/skills/](.agents/skills/) (rồi copy sang `.claude/skills/`) là từ hôm sau toàn bộ đội quân sẽ biết làm quy trình mới đó!
