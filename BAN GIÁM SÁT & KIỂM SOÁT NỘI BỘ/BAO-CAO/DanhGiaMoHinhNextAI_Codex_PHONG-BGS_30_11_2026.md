# Đánh giá mô hình NextAI — 30/11/2026

Người thực hiện: Codex, phiên đánh giá trực tiếp theo yêu cầu Chủ tịch; không cấp mới nhân sự NV-AI, không thay đổi sổ bộ HR.

Điều chỉnh theo Chủ tịch ngày 30/11/2026: YouTube không nhất thiết là nguồn doanh thu trực tiếp. Rút nhận định coi điều kiện kiếm tiền YouTube/“FFmpeg Anti-Copyright” là vấn đề P0 của mô hình; đánh giá media theo mục tiêu cụ thể của từng chiến dịch.

## Kết luận

Mô hình có nền tảng tổ chức hợp lý: phân quyền, bàn giao liên phòng, kiểm toán báo thẳng Chủ tịch, kho lỗi và quy trình tái sử dụng. Tuy nhiên, bằng chứng mã nguồn hiện tại cho thấy khoảng cách đáng kể giữa mô tả một tập đoàn tự chủ và cơ chế thực thi, đo lường, kiểm soát quyền của hệ thống.

Ưu tiên là làm cho một chuỗi kinh doanh vận hành được và đo được từ đầu đến cuối, sau đó mở rộng. Chưa cần thêm phòng ban hay tăng số lượng agent. Giữ 10 đơn vị như các vai trò logic, kích hoạt theo nhu cầu; giới hạn số phiên chạy đồng thời và ngân sách thực thi.

Đây là đánh giá thiết kế và đọc mã có chọn lọc, không phải chứng nhận production, kiểm thử xâm nhập hay xác nhận doanh thu. Không chạy pipeline sản xuất, không gọi model trả phí, không mở tunnel, không xác minh cấu hình bí mật hoặc trạng thái Cloudflare/DB đang chạy.

## Những phát hiện có căn cứ

### 1. Dữ liệu mẫu và trạng thái thực chưa được tách rõ — ưu tiên P0

- `00-BAO-CAO-CHU-TICH/web-portal/src/lib/work-service.ts:122`: `seedDefaultWorkIfMissing()` tạo yêu cầu, tiến độ và vấn đề mẫu; có task mang `COMPLETED`, `progress_pct: 100`. Hàm được gọi từ đường đọc bảng công việc.
- `00-TAI-NGUYEN-TAP-DOAN/TOOLS/seed_department_orchestrators.py:126`: KPI kiểm toán được khởi tạo `current: 100`.
- Cùng file, khoảng dòng 479–490: trạng thái WORKING/IDLE/ON_BREAK được khởi tạo theo chỉ số nhân sự, không phải tín hiệu từ tiến trình thực thi.
- `00-TAI-NGUYEN-TAP-DOAN/KPI/group_kpi_master.json` chứa các mức tự chủ và sẵn sàng nhân bản nhưng chưa kèm nguồn đo, công thức, kỳ đo và bằng chứng trong bản ghi.

Đề xuất: tách DEMO và LIVE; mặc định trạng thái chưa đo là UNKNOWN/NOT_MEASURED. Mỗi chỉ số có nguồn, công thức, thời gian đo, thời hạn còn tin cậy và liên kết bằng chứng. WORKING phải gắn với phiên chạy và tín hiệu sống còn hạn.

Nghiệm thu: một môi trường LIVE mới không tự sinh việc đã hoàn thành hay KPI 100%; tắt worker thì trạng thái tự hết hạn; không có dữ liệu phải hiện chưa đo.

### 2. Giao việc trên bảng chưa chứng minh đã thực thi — P0

`work-service.ts:680–809`, hàm `createChairmanRequest()`, lấy cấu hình routing, chọn agent, tạo task, ghi JSON và đồng bộ MySQL. Trong chính luồng này có nhãn “Model thực chạy”, nhưng chưa có lời gọi suy luận tương ứng hoặc xác nhận worker đã nhận việc. Điều này không có nghĩa mọi runner trong kho đều không chạy; nó có nghĩa nhãn của luồng này vượt quá bằng chứng hiện có.

Đề xuất: tách REQUESTED → QUEUED → RUNNING → SUCCEEDED/FAILED/CANCELLED/BLOCKED. Có `run_id`, model được yêu cầu, model thực dùng, thời gian bắt đầu/kết thúc, mã thoát, usage, đầu ra và kết quả nghiệm thu. Worker cần cơ chế nhận việc có thời hạn, chống xử lý trùng, giới hạn thử lại, hàng đợi lỗi và khôi phục sau gián đoạn.

Nghiệm thu: yêu cầu trên portal tạo một lần chạy có artifact thật; mất kết nối rồi khởi động lại không đăng bài hoặc thu tiền hai lần.

### 3. Health và fallback chưa đủ chứng minh năng lực thực — P0

`src/lib/provider-health.ts:150–181` coi có key hoặc có CLI là HEALTHY. Đây mới là kiểm tra cấu hình/cài đặt. `src/lib/autonomy-service.ts:176–237` chọn fallback theo provider và có thể quay về CEO mà không kiểm tra modality hoặc tính độc lập của kiểm toán trong hàm đó.

Đề xuất: phân biệt CONFIGURED, AUTHENTICATED, AVAILABLE và DEGRADED; kiểm tra năng lực model bằng tác vụ nhỏ được phép hoặc bằng lần gọi gần nhất còn hiệu lực. Fallback phải giữ đúng text/image/video/tool/schema và quyền dữ liệu. Thiếu model tạo ảnh không được coi một model text là đã thay thế thành công; thiếu kiểm toán độc lập phải chờ đúng reviewer.

Nghiệm thu: key không dùng được hoặc CLI hết phiên không hiện AVAILABLE; fallback không phù hợp chuyển BLOCKED_CAPABILITY thay vì báo thành công.

### 4. Quyền Chủ tịch và luật cứng cần được cưỡng chế trong đường thực thi — P0

`src/lib/corp-service.ts:37–42`: `checkChairmanPin()` trả `ok: true` khi chưa cấu hình PIN. Tài liệu tunnel có đường Quick Tunnel, trong khi hướng dẫn Access/PIN nằm ở phần domain chính thức. Chưa kiểm tra triển khai thực có lớp bảo vệ bên ngoài hay không.

`src/app/api/blueprint/route.ts:10–30` kiểm tra PIN rồi gọi bộ sinh công ty, chưa kiểm tra một escalation APPROVED trong chính route này. Đây là khoảng trống so với Điều 8 nếu dùng route để nhân bản công ty mới.

Đề xuất: xác thực bắt buộc khi truy cập từ xa; phân quyền từng hành động, thư mục và connector. Quyết định duyệt phải gắn đúng hành động, đối tượng, phạm vi, hạn mức, thời hạn và dấu vết sử dụng. Thêm cơ chế dừng toàn hệ thống có hiệu lực đến worker; thu hồi credential theo từng agent. Agent đọc nội dung ngoài không được để nội dung đó tự nâng quyền hoặc sửa luật.

Cách làm này phù hợp nguyên tắc quyền tối thiểu và kiểm tra quyền độc lập trước thực thi trong [OWASP AI Agent Security](https://cheatsheetseries.owasp.org/cheatsheets/AI_Agent_Security_Cheat_Sheet.html).

### 5. Công cụ kiểm định luật chưa kiểm tra hết nghĩa vụ đã tuyên bố — P0

Đã chạy `python Rule_for_Agents/validators/agent_rule_enforcer.py audit`: trả PASS, 1 post-task log và 1 lesson tại thời điểm trước khi ghi báo cáo này.

Đọc hàm `audit_compliance()` cho thấy nó chủ yếu kiểm tra sự tồn tại file luật và cờ tên file trong các log đã có. Không đối chiếu toàn bộ task COMPLETED với sáu hạng mục, bằng chứng đầu ra hoặc thời gian thực thi; JSONL lỗi bị bỏ qua. Vì vậy PASS hiện tại không chứng minh toàn công ty đã tuân thủ.

`record_task_completion()` chỉ cập nhật task nếu tìm thấy task_id nhưng vẫn trả `ok: true` khi không khớp. Cần kiểm tra tồn tại task, bắt buộc bằng chứng, báo riêng từng hạng mục thành công/thất bại; không dùng một cờ OK chung thay cho đủ nghĩa vụ.

Nghiệm thu: cố ý tạo task hoàn thành thiếu bằng chứng trong môi trường kiểm thử thì audit phải phát hiện; log hỏng phải được báo.

### 6. Nguồn dữ liệu và tính nhất quán cần làm rõ — P1

`src/lib/corp-service.ts:32–34` ghi trực tiếp JSON; `syncAllToMySql()` đọc các file rồi ghi từng bảng. CLI enforcer cũng ghi nhiều file riêng lẻ. Trong các đường đã đọc chưa thấy giao dịch xuyên các bản ghi, kiểm soát phiên bản hay khóa liên tiến trình. Nhiều worker có thể đọc cùng phiên bản rồi ghi đè cập nhật của nhau.

Đề xuất: chọn nguồn dữ liệu chuẩn cho trạng thái vận hành. Một phương án là MySQL có transaction và ràng buộc duy nhất; JSON dùng cho cấu hình và bản xuất. Nếu giữ JSON là chuẩn, cần khóa, ghi thay thế nguyên tử, version và cơ chế hòa giải với DB. Bổ sung sao lưu, thử phục hồi, mục tiêu mất dữ liệu tối đa và thời gian phục hồi do Chủ tịch chấp thuận.

## Bổ sung cách đánh giá vai trò media theo mục tiêu kinh doanh

Không mặc định mục tiêu của YouTube hoặc bất kỳ kênh phân phối nào là tiền quảng cáo do nền tảng trả. Media có thể phục vụ nhận diện, tiếp cận khách hàng, kéo traffic về web/app, tạo lead, hỗ trợ bán hàng hoặc phát triển cộng đồng. Nguồn thu cụ thể được chọn theo sản phẩm và chiến dịch; doanh thu trực tiếp từ nền tảng là một lựa chọn, không phải điều kiện bắt buộc.

Phần này là đề xuất bổ sung đo lường, không phải một phát hiện lỗi hay điều kiện chặn dây chuyền media.

| Mục tiêu chiến dịch | Chỉ số đánh giá phù hợp | Bàn giao/kết quả cần theo dõi |
|---|---|---|
| Nhận diện, cộng đồng | Tiếp cận đúng nhóm mục tiêu, tương tác có ý nghĩa, người xem quay lại | Tệp khán giả và phản hồi nội dung |
| Kéo traffic về web/app | Click, phiên truy cập từ chiến dịch, cài đặt/đăng ký và kích hoạt | Hành vi tại trang đích hoặc sản phẩm |
| Tạo lead B2B/dịch vụ | Lead đủ điều kiện, cuộc hẹn, chi phí/lead | CT-02 sang Kinh doanh, có phản hồi chất lượng lead |
| Hỗ trợ bán sản phẩm/affiliate | Đơn hàng hoặc chuyển đổi được xác nhận, đóng góp doanh thu, chi phí/chuyển đổi | Đối soát với hệ thống bán hàng/đối tác |
| Kiếm tiền trực tiếp từ nền tảng, nếu chọn | Doanh thu nền tảng thực tế và hiệu quả chi phí | Chỉ áp dụng cho chiến dịch có mục tiêu này |

Mỗi chiến dịch nên khai báo: `campaign_id`, mục tiêu, nhóm khách hàng, sản phẩm/đích đến, CTA, KPI chính, ngân sách và đơn vị nhận kết quả. Gắn mã chiến dịch/UTM khi phù hợp để nối nội dung → traffic/lead → kết quả cuối; phần không đo hoặc không quy nguồn được phải ghi rõ, không mặc định mọi lượt xem là doanh thu. Chốt mục tiêu trước khi đặt ngưỡng nghiệm thu.

## Những phần nên bổ sung cho mô hình kinh doanh và tổ chức

1. **Một người chịu trách nhiệm kết quả của từng sản phẩm:** chủ sở hữu doanh thu/chất lượng phối hợp xuyên phòng, với một backlog và tiêu chí nghiệm thu chung. Tránh mỗi phòng hoàn thành KPI riêng nhưng khách hàng chưa nhận được giá trị.
2. **Chọn một sản phẩm và một nhóm khách hàng thí điểm:** ghi rõ vấn đề, lời hứa giá trị, cách bán, giả thuyết cần kiểm chứng và điều kiện tiếp tục/dừng. Không triển khai đồng thời media, mobile game, web tools và gói B2B chỉ vì bộ máy đã có đủ phòng.
3. **KPI theo vai trò trong chuỗi giá trị:** media đo nhận diện, traffic, kích hoạt hoặc lead theo mục tiêu chiến dịch; sản phẩm/kinh doanh đo khách hàng trả tiền, sử dụng lại/gia hạn, doanh thu thực thu và thời gian hỗ trợ. Theo dõi chi phí trên kết quả được nghiệm thu ở từng bước; không áp KPI tiền quảng cáo YouTube cho chiến dịch không có mục tiêu đó. Token miễn phí không đồng nghĩa tổng chi phí bằng 0: còn thiết bị, điện, vận hành và sửa lỗi.
4. **Ngân sách máy thực thi:** giới hạn chi phí theo task/ngày/phòng, số worker đồng thời, số vòng suy luận, thời gian và số lần retry. Chạm trần thì dừng hoặc chuyển hàng đợi xin duyệt.
5. **Handoff có hợp đồng dữ liệu:** ngoài bên giao/nhận, thêm đầu vào bắt buộc, schema version, tiêu chí chấp nhận, deadline nhận việc, lỗi trả về và người xử lý tranh chấp. CT-03 hiện mô tả kiểm tra pháp lý sau hợp đồng đã chốt; nên có bước rà soát trước cam kết.
6. **Đo thời gian Chủ tịch thực sự phải can thiệp:** số quyết định/ngày, thời gian chờ duyệt, quyết định quá hạn, số lần làm lại. Chỉ chuyển ngoại lệ quan trọng lên Chủ tịch; gộp các việc thường lệ thành bản tổng hợp.
7. **Kiểm định model/skill trước khi đổi:** dùng bộ tác vụ đại diện để so chất lượng, chi phí, độ trễ và quyền truy cập; lưu phiên bản và cách quay lại. Không chọn “model mạnh nhất” chỉ theo tên hãng hoặc tên model.
8. **Quản lý tri thức có vòng đời:** phân biệt quan sát, giả thuyết, bài học đã kiểm chứng và quy tắc bắt buộc. Có chủ sở hữu, phạm vi áp dụng, nguồn bằng chứng, phiên bản và ngày xem lại. Ghi sáu hạng mục theo biểu mẫu ngắn, tránh sinh thêm nhiều văn bản không có thông tin mới.
9. **Phân biệt nhân sự logic và phiên chạy:** HR quản lý vai trò, quyền, năng lực và ngân sách; worker run là một thực thể riêng. Làm rõ fallback tạm thời có cần đổi hồ sơ nhân sự hay không để không xung đột với quy định HR độc quyền đổi model.
10. **Nhân bản theo tiêu chí sẵn sàng:** cài được trên máy sạch, tách được dữ liệu/credential từng công ty, phục hồi được, không mang theo KPI hoặc task hoàn thành của công ty mẫu, và chạy qua một quy trình kinh doanh có kiểm chứng.

## Lộ trình đề xuất

| Giai đoạn | Kết quả cần đạt | Đơn vị đầu mối |
|---|---|---|
| 1 — Độ tin cậy | Tách DEMO/LIVE; sửa trạng thái health; chặn hành động thiếu xác thực/phê duyệt; kiểm định task có bằng chứng | SPCN, BGS |
| 2 — Thực thi | Một luồng portal → hàng đợi → worker → artifact → QA; retry không tạo tác dụng trùng; giới hạn chi phí và dừng khẩn | SPCN, VHHT, TCKT |
| 3 — Hiệu quả | Một chuỗi giá trị thí điểm: media đạt mục tiêu chiến dịch → traffic/lead/kích hoạt theo lựa chọn → kết quả sản phẩm/kinh doanh; đo chi phí thực và thời gian can thiệp của Chủ tịch | CEO, KD, MKT |
| 4 — Nhân bản | Cài sạch, cách ly dữ liệu, thử phục hồi, tài liệu vận hành và tiêu chí nghiệm thu đã đạt | DTDA, SPCN, VHHT, BGS |

Các giai đoạn trên là thứ tự phụ thuộc, chưa phải cam kết thời gian triển khai.

## Hồ sơ đánh giá và giới hạn

- Đã đọc bộ luật chung, luật BGS, tầm nhìn, cấu hình công ty, kho lỗi, playbook, hợp đồng liên phòng, registry model, KPI và các đường mã nêu trên.
- Không sửa mã nghiệp vụ hoặc thiết lập vận hành trong đợt đánh giá này. Chỉ tạo báo cáo và cập nhật hồ sơ hậu kiểm theo quy định.
- Sự cố thao tác đọc: lệnh đầu dùng encoding mặc định làm hiển thị sai dấu; đã đọc lại UTF-8. `company.config.json` không nằm ở root như cách tham chiếu rút gọn; đã tìm và đọc bản trong `01-DINH-HUONG-TAM-NHIN/`. Không có mất dữ liệu.
- Các vấn đề thiếu bằng chứng liên hệ ERR-003 đã có; không tạo mã lỗi trùng. Trường hợp xác thực chấp nhận khi thiếu PIN được ghi nhận riêng bằng công cụ hậu kiểm; đây là phát hiện mã nguồn, không phải tuyên bố có sự cố xâm nhập thực tế.
