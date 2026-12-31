# BPC Flow – Kế hoạch & tiến độ công việc Ban Pháp chế

Ứng dụng web lập kế hoạch, theo dõi tiến độ công việc hàng tháng của ban pháp chế: đính kèm tài liệu, nhắc việc theo hạn, ghi chú quan trọng, giao việc, giải trình việc quá hạn, tổng kết cuối tháng, lịch có âm lịch.

Bản này chạy bằng máy chủ Node (`server.js`) và **đăng nhập bằng Telegram**.

## Tài khoản
- Mỗi thành viên đăng nhập bằng Telegram của mình, chỉ thấy và quản lý dữ liệu của mình.
- **Trưởng ban** là tài khoản có Telegram ID nằm trong biến `HEAD_IDS`: xem dữ liệu cả ban, giao việc, duyệt thành viên.
- Tài khoản Telegram mới **tự động dùng được** ngay khi đăng nhập lần đầu. Trưởng ban có thể thu hồi quyền một người trong nút "👥 Thành viên". Muốn bắt buộc duyệt trước, đặt biến `REQUIRE_APPROVAL=1`.

## Cài đặt trên Railway
1. **Tạo bot Telegram**: chat với [@BotFather](https://t.me/BotFather) → `/newbot` → lấy *token* và *username* của bot.
2. **Gắn tên miền cho bot**: `/setdomain` → chọn bot → nhập tên miền Railway của bạn (ví dụ `kehoachcongviec-production.up.railway.app`). Bắt buộc, nếu không nút đăng nhập Telegram không hoạt động.
3. **Thêm Postgres** vào project Railway (biến `DATABASE_URL` tự có). Không có Postgres thì dữ liệu lưu ở tệp và sẽ mất khi deploy lại trừ khi gắn Volume vào `DATA_DIR`.
4. **Đặt biến môi trường** cho service:

| Biến | Ý nghĩa |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Token bot (bí mật, không đưa lên GitHub) |
| `TELEGRAM_BOT_USERNAME` | Username bot, không có `@` |
| `HEAD_IDS` | Telegram ID số của trưởng ban, nhiều người cách nhau bằng dấu phẩy. Lấy ID bằng [@userinfobot](https://t.me/userinfobot) |
| `SESSION_SECRET` | Chuỗi ngẫu nhiên dài để ký phiên đăng nhập |
| `REQUIRE_APPROVAL` | Tùy chọn. `1` = tài khoản mới phải được trưởng ban duyệt |
| `DATABASE_URL` | Do Railway cấp khi thêm Postgres |

5. Deploy. Railway chạy `npm start`.

## Chạy thử trên máy
```bash
npm install
npm run dev   # đăng nhập thử không cần Telegram: DEV_LOGIN=1, trưởng ban có ID 1
```
Mở http://localhost:3000, đăng nhập thử bằng ID `1` (trưởng ban) hoặc ID khác (thành viên).

## Thông báo chung gửi sang Telegram
Khi trưởng ban đăng thông báo chung và tick "📨 Gửi sang Telegram", bot nhắn riêng cho từng thành viên. Bot chỉ nhắn được cho người **đã cho phép** (tick đồng ý khi đăng nhập bằng Telegram) hoặc **đã mở bot và bấm Start**. Người chưa được sẽ hiện tên trong mục "chưa gửi được" dưới thông báo. Biến tùy chọn `APP_URL` đặt địa chỉ trang trong tin nhắn.

## Phân cấp: Trưởng ban → Phó phòng → Thành viên
- **Trưởng ban** (khai trong `HEAD_IDS`): thấy và giao việc cho toàn ban, đăng thông báo chung (phó phòng cũng đăng được), đặt phó phòng.
- **Phó phòng**: do trưởng ban đặt trong nút **👥 Thành viên** (chọn *mảng công việc* rồi đặt vai trò “Phó phòng”). Phân quyền theo **mảng công việc**, không theo phòng: phó phòng *Doanh nghiệp* chỉ thấy công việc nhóm “Doanh nghiệp” của mọi thành viên, phó phòng *Y tế* chỉ thấy nhóm “Y tế”. Chỉ giao/sửa/xoá được việc thuộc mảng của mình; được **xem** (không sửa) ghi chú và báo cáo của mọi thành viên; được đăng thông báo chung. Việc nhóm “Tranh chấp/khiếu nại/lao động” chỉ trưởng ban xem (không có phó phòng mảng Tranh chấp).
- **Thành viên**: chỉ thấy việc của mình.
- Phó phòng cũng nhận tin Telegram tổng hợp việc quá hạn thuộc mảng của mình.

## Nhắc việc qua Telegram
Mỗi sáng (mặc định 8h giờ Việt Nam, biến `REMIND_HOUR`), hệ thống nhắn cho từng người danh sách **việc hôm nay** (việc, bước checklist và việc tự thêm vào kế hoạch hôm nay), việc **quá hạn** và **sắp đến hạn** (trước hạn bao nhiêu ngày tùy từng việc, mặc định 3). Trưởng ban nhận thêm bản tổng hợp việc quá hạn của cả ban. Việc đã hoàn thành, đã chuyển tháng hoặc đang hoãn nhắc sẽ không được nhắc. Trưởng ban có nút **📨 Gửi nhắc việc ngay** để gửi thử. Tắt bằng `REMIND_ENABLED=0`.

## Cấu trúc
- `server.js` – đăng nhập Telegram, phiên, API dữ liệu, phân quyền, tải tệp, đồng bộ thời gian thực (SSE)
- `lib/store-pg.js` / `lib/store-file.js` – lưu trữ Postgres / tệp JSON
- `public/index.html` – giao diện ứng dụng (cũng là bản chạy trên claude.ai)
- `public/shim.js` – nối giao diện với máy chủ, thanh tài khoản và màn hình duyệt thành viên

## Bảo mật
- Chữ ký đăng nhập Telegram được kiểm tra bằng HMAC-SHA256 với token bot, hạn 24 giờ.
- Cookie phiên ký số, `HttpOnly`, `SameSite=Lax`, `Secure` khi chạy HTTPS; thao tác ghi yêu cầu header `X-Requested-With`.
- Thành viên chỉ đọc/ghi được `members/<ID của mình>/…`; danh sách thành viên và toàn bộ dữ liệu chỉ trưởng ban xem được.
- Tệp đính kèm chỉ mở được khi đã đăng nhập; tệp không phải ảnh/PDF luôn tải về, không chạy trong trình duyệt.


## Quyền với ghi chú và báo cáo
Ghi chú và báo cáo (nhận xét tháng) chỉ chính chủ được tạo/sửa/xoá. Trưởng ban và phó phòng xem được của mọi thành viên nhưng không sửa (máy chủ trả 403 khi ghi). Công việc: trưởng ban giao/sửa toàn bộ; phó phòng theo mảng được phụ trách.

## Bình luận công việc

Trưởng ban và phó phòng (với việc thuộc mảng của mình) viết bình luận trong cửa sổ chi tiết từng công việc. Chủ công việc chỉ xem được. Bình luận lưu tại `members/{chủ việc}/comments/{id}`; chỉ tác giả được xoá bình luận của mình, trưởng ban xoá được mọi bình luận. Tên người bình luận do máy chủ ghi, không giả được.

Công việc của thành viên: trưởng ban và phó phòng **chỉ xem và bình luận**. Chỉ được tạo mới (giao việc) và sửa/xoá việc do chính mình giao (`assignedBy`); máy chủ từ chối mọi thao tác ghi khác lên việc của người khác.

Khi trưởng ban hoặc phó phòng gửi bình luận mới, bot Telegram nhắn cho chủ công việc (tên người bình luận, tên công việc, nội dung, liên kết mở ứng dụng). Cần thành viên đã bấm Start với bot.

## Sao lưu dữ liệu

Trưởng ban bấm **💾 Sao lưu dữ liệu** (cuối thanh menu) để tải về một tệp JSON `bpcflow-backup-YYYY-MM-DD.json` gồm tài khoản, công việc, ghi chú, báo cáo, bình luận, thông báo chung và cả tệp đính kèm (mã hoá base64). Nút đổi sang chữ đậm kèm số ngày khi đã quá 30 ngày chưa sao lưu. API: `GET /api/backup?files=1` (bỏ `files=1` để không kèm tệp), `GET /api/backup/status`; chỉ trưởng ban dùng được. Nên lưu tệp ở nơi an toàn vì có dữ liệu cá nhân. Nếu chưa gắn Postgres hoặc Volume trên Railway thì dữ liệu mất khi deploy lại, nên sao lưu trước mỗi lần deploy.

### Khôi phục từ tệp sao lưu

Trưởng ban bấm **♻️ Khôi phục từ tệp**, chọn tệp `bpcflow-backup-….json`, xem tóm tắt rồi xác nhận. Hệ thống ghi tài khoản (vai trò, mảng, trạng thái duyệt), công việc, ghi chú, báo cáo, bình luận, thông báo và tệp đính kèm về như trong tệp. Mục trùng bị ghi đè; mục chỉ có ở hiện tại được giữ nguyên (không xoá gì). Tài khoản trưởng ban vẫn do `HEAD_IDS` quyết định. Mục có đường dẫn lạ hoặc sai định dạng bị bỏ qua và báo số lượng. API: `POST /api/restore` (chỉ trưởng ban, giới hạn 300 MB).

## Khai báo phó phòng bằng biến môi trường

Biến `DEPUTY_IDS` (Railway → Variables): danh sách `ID:mảng` hoặc `@username:mảng`, cách nhau dấu phẩy. Mảng: `dn` = Doanh nghiệp, `yt` = Y tế. Ví dụ: `123456789:dn,987654321:yt`. Khi người đó đăng nhập (hoặc khi máy chủ khởi động nếu họ đã có tài khoản), hệ thống tự đặt vai trò Phó phòng, đúng mảng và đã duyệt. Trưởng ban không đổi được vai trò hay mảng của họ trong danh sách thành viên; muốn đổi thì sửa biến. Xoá một người khỏi biến không tự hạ quyền: trưởng ban đổi vai trò của họ trong danh sách thành viên.

## Tài khoản quản trị hệ thống (ADMIN_IDS)

Biến `ADMIN_IDS` (ID số hoặc `@username`, cách nhau dấu phẩy) khai báo tài khoản quản trị hệ thống, tách khỏi trưởng ban. Quản trị **được**: quản lý thành viên (duyệt/thu hồi, đặt phó phòng và mảng), sao lưu và khôi phục dữ liệu, gửi nhắc việc ngay. Quản trị **không**: xem hay sửa việc, ghi chú, báo cáo, bình luận của người khác; giao việc; đăng thông báo chung; đổi tài khoản trưởng ban. Tài khoản quản trị không hiện trong bảng thành viên của trưởng ban, và trưởng ban không đổi được vai trò của quản trị (chỉ sửa biến). Người quản trị vẫn có dữ liệu riêng như thành viên thường.

Checklist: mỗi bước **bắt buộc** có thời hạn riêng (`checklist[].due`; không thêm được bước thiếu ngày, không lưu được công việc còn bước thiếu hạn). Bước muộn hơn hạn công việc được cảnh báo (viền cam, hộp cảnh báo, hỏi xác nhận khi lưu). Tin Telegram mỗi sáng nhắc cả bước quá hạn và sắp đến hạn (theo số ngày nhắc trước của công việc), ghi “bước của …”; tổng hợp việc quá hạn của trưởng ban và phó phòng tính cả bước quá hạn của thành viên.

## Bảng tin: thông báo và biên bản họp

Khung thông báo ở tab Tổng quan là **Bảng tin của Ban**, có hai loại bài:

- **Thông báo chung** (như trước).
- **Biên bản họp**: có ngày họp, tệp đính kèm và tab **Phân công việc**. Người đăng soạn bảng (việc, nhóm, người nhận, hạn, người giao), lưu nháp, rồi bấm **Giao việc** để tạo công việc cho từng thành viên (đính kèm biên bản, nhắn Telegram, không cần ai duyệt).

Quyền đăng bài và giao việc: trưởng ban, phó phòng (chỉ nhóm thuộc mảng của mình) và **người quản trị (`ADMIN_IDS`) kiêm thư ký**, giao thay trưởng ban hoặc một phó phòng. Thư ký chỉ đọc được các việc do chính mình tạo từ biên bản (để theo dõi trạng thái từng dòng phân công); không đọc được việc khác, ghi chú, báo cáo, bình luận của người khác. Việc thư ký tạo ghi `assignedBy` = người được giao thay (người này sửa, xoá được) và `createdBy` = thư ký (cũng sửa, xoá được). Mọi thành viên đều xem được biên bản.

Việc do cấp trên giao có viền và nhãn màu theo người giao: Trưởng ban (tím), PP Doanh nghiệp (cam), PP Y tế (xanh lá). Mọi việc mới được giao đều nhắn Telegram cho người nhận. API `GET /api/assignables` trả danh sách người nhận và người giao cho trưởng ban, phó phòng, quản trị.


## Kế hoạch ngày, việc phát sinh và đổi hạn

Giao diện có 4 tab: **Hôm nay**, **Công việc**, **Bảng tin**, **Tổng kết**.

- **Kế hoạch ngày** lưu ở `members/<id>/plans/<yyyy-mm-dd>` (đọc ghi: chủ tài khoản, kể cả thư ký; trưởng ban, phó phòng chỉ đọc). Mỗi tài liệu gồm `items` (kế hoạch của ngày đó), `removed`, `declared` (đã bấm Gửi kế hoạch), `locked` (đã chốt), `extras` (việc phát sinh ghi trong ngày đó).
- **17:00** (giờ Việt Nam) bot nhắc người chưa khai báo kế hoạch ngày mai; **17:30** máy chủ tự chốt bản nháp cho những người chưa gửi (`lib/plan.js` tính bản nháp: việc chưa xong chuyển sang, việc và bước đến hạn ngày mai, việc tự thêm). Kế hoạch khai cho **ngày làm việc kế tiếp** của từng người: bỏ qua Chủ nhật, ngày nghỉ lễ chung (`calendar/holidays`, trưởng ban và thư ký khai báo, mọi người đọc) và ngày người đó báo nghỉ (cờ `off` trong `plans/<ngày>`, đặt ở mục “Ngày nghỉ của tôi” hoặc nút “Nghỉ thứ Bảy” ngày thứ Sáu; thứ Bảy mặc định đi làm). Người đang nghỉ không bị nhắc 17:00 và không bị chốt. Việc, bước có hạn trong các ngày nghỉ được đưa vào bản nháp của ngày làm việc kế tiếp.
- **Việc phát sinh**: thành viên tự ghi trong tab Hôm nay, không cần duyệt; việc được giao mặc định tính là kế hoạch, thành viên đổi được sang phát sinh bằng nút “Tính” (cờ `asX` trên công việc). Thống kê theo tháng nằm ở tab Tổng kết.
- **Đổi hạn (lùi hạn)**: `POST /api/shift` `{taskId, days, why}`. Máy chủ cộng dồn từ hạn gốc (`due0`); từ 7 ngày trở xuống thì đổi ngay và nhắn trưởng ban, phó phòng của mảng; trên 7 ngày thì lưu `shiftPend`, hạn cũ giữ nguyên, nhắn trưởng ban để duyệt. Trưởng ban duyệt hoặc từ chối bằng `POST /api/shift/decide` `{uid, taskId, approve, why}`; người xin nhận tin kết quả. Lịch sử nằm ở `shifts[]` của công việc. Người nhận việc không sửa được `due`, `due0`, `shifts`, `shiftPend` bằng ghi tài liệu (máy chủ giữ nguyên các trường này).
- Biến `FAKE_NOW_MS` và `PLAN_TICK_MS` chỉ dùng khi kiểm thử.
- **Thư ký (`ADMIN_IDS`)** vừa là thành viên (có công việc, kế hoạch ngày, việc phát sinh, đổi hạn, nhận nhắc Telegram, được trưởng ban giao việc), vừa có thêm quyền đăng bảng tin, biên bản, giao việc thay trưởng ban hoặc phó phòng, quản lý tài khoản, sao lưu và gửi nhắc. Thư ký không đọc được dữ liệu của người khác.
- **Việc phát sinh** ghi trong `extras` của tài liệu ngày: `{id, t, cat, done, at}`; nhóm việc (`cat`) bắt buộc, sửa/xoá/đánh dấu xong được trong ngày. Việc kế hoạch cũng mang `cat` (nhóm của việc gốc hoặc nhóm người dùng chọn). **Phó phòng chỉ đọc được phần kế hoạch ngày thuộc mảng của mình**: máy chủ lọc `items`/`extras` theo `cat` khi phó phòng đọc kế hoạch người khác.
- **Lùi hạn**: ngoài `/api/shift` và `/api/shift/decide` còn có `POST /api/shift/cancel` (rút đề nghị đang chờ duyệt) và `POST /api/shift/undo` (hoàn tác lần lùi tự cập nhật trong 10 phút). Mỗi sáng 8:00 trưởng ban nhận thêm tin nhắc các đề nghị còn chờ duyệt.
- Giờ 17:30 và “hôm nay” của giao diện tính theo giờ máy chủ (`GET /api/time`, giờ Việt Nam), không theo đồng hồ máy người dùng.
- **Kế hoạch tuần** (tab Công việc → “Kế hoạch tuần”): thành viên xem của mình; trưởng ban xem cả ban; phó phòng xem theo mảng. Báo cáo tháng (văn bản, Word, CSV) có thêm phần kế hoạch ngày, việc phát sinh, lùi hạn; các chỉ số phần trăm đã bỏ, chỉ còn số đếm.
- Việc do người khác giao: ô “Người phụ trách” bị khoá với người nhận việc (chỉ khoá ở giao diện).
- **Việc phát sinh tạo luôn công việc** ở tab Công việc (nhóm việc đã chọn, hạn là hôm nay, cờ `phatSinh`) và gắn với mục `extras` bằng `ref`. Bấm Xong, Sửa, ✕ ở tab Hôm nay cập nhật công việc tương ứng (xoá có hoàn tác); hoàn thành hay đổi tên ở tab Công việc thì tab Hôm nay thấy ngay. Việc phát sinh chưa xong cuối ngày thành việc quá hạn bình thường.
- **Giao việc tự nhận:** việc được giao (trực tiếp hoặc từ biên bản họp) mặc định đã nhận (`seen:true`), không còn nút “Đã nhận việc” và biểu ngữ việc mới; người nhận vẫn được báo qua Telegram.
- **Việc gõ thêm khi lập kế hoạch ngày mai** (ô “…hoặc gõ việc khác”) tạo công việc thật ở tab Công việc (hạn là ngày kế hoạch, cờ `planFree`); bỏ khỏi kế hoạch thì xoá luôn công việc đó.
- **Người giao chọn cách tính:** form giao việc có ô “Việc giao tính là” (Việc kế hoạch / Việc phát sinh) và mỗi dòng ở tab Phân công việc của biên bản họp có cột “Tính là”. Lưu vào công việc dưới dạng cờ `asX`; người nhận không còn nút “Tính”.
- **Hai dạng form giao việc:** ở form công việc, chọn “Loại việc giao = Việc phát sinh” thì ẩn Hạn, Nhắc trước hạn, Tháng kế hoạch và Checklist; hạn tự đặt là hôm nay. Ở tab Phân công việc, chọn “Phát sinh” thì ô Hạn bị khoá và tự là hôm nay.
- **Bảo mật phía máy chủ:** việc được giao — chủ việc không sửa được tên, nhóm, ưu tiên, quan trọng, người phụ trách, người giao, loại phát sinh (`asX`); việc tự tạo không giả được dấu “được giao”; bước checklist mới bắt buộc có hạn hợp lệ (400 nếu thiếu); giới hạn 300 thao tác ghi/phút/người và 30 lần đăng nhập/10 phút/IP (429).
- **Hôm nay:** khối “Tổng quan tháng” và “Việc quá hạn” (trưởng ban) thu gọn được; việc phát sinh không có nút Đổi hạn; trưởng ban/thư ký nạp sẵn ngày nghỉ lễ 2026–2027 (cần đối chiếu thông báo chính thức).
- **Nhóm việc + mục con:** nhóm lớn chỉ còn Doanh nghiệp và Y tế; chọn nhóm nào thì bắt buộc chọn mục con (danh sách `SUBS` trong `server.js` và giao diện). Tranh chấp/khiếu nại/lao động đã bỏ (việc cũ giữ nguyên nhóm cũ). Máy chủ từ chối việc mới thiếu mục con (trừ bản chuyển tháng).
- **Khi hoàn thành:** người thực hiện nhập Khó khăn vướng mắc và Đề xuất (trường `fbIssue`, `fbProp`) trong chi tiết việc hoặc nút “✎ Nhận xét…” trên thẻ việc đã xong.
- **Tổng kết:** bỏ khung Nhận xét; báo cáo cuối tháng theo mẫu I. Tổng quan – II. Kết quả theo nhóm việc/mục con – III. Khó khăn, vướng mắc – IV. Đề xuất, kiến nghị – V. Kế hoạch trọng tâm tháng sau (tự tổng hợp từ các việc).
- **Nhắc việc 8:00:** bỏ qua Chủ nhật, ngày lễ chung và ngày người nhận báo nghỉ (nút “Gửi nhắc việc ngay” của quản trị vẫn gửi đủ).
- **Xoá việc:** các mục kế hoạch ngày và việc phát sinh gắn với việc đã xoá không còn được tính ở tab Hôm nay và Tổng kết.
- **Bảng Cả ban (tab Hôm nay):** cột Tổng việc, Quá hạn, Việc hôm nay (xong/tổng); nút “Xem hôm nay” (khung Việc hôm nay của người đó) và “Xem công việc” (tab Công việc lọc theo người).
- **Bảng Cả ban:** các số là liên kết — Tổng số công việc → tab Công việc của người đó; Quá hạn / Sắp đến hạn → danh sách việc ngay dưới bảng; Việc hôm nay → khung Việc hôm nay của người đó. Chỉ còn nút “+ Giao việc”. Tab Công việc bỏ khối Nhắc việc.
- **Sắp xếp danh sách công việc:** ô “↕” cạnh bộ lọc (Hạn gần nhất — mặc định, Hạn xa nhất, Mới tạo trước, Tên A–Z, Ưu tiên cao trước); việc đã xong luôn ở cuối.
- **Kế hoạch ngày không còn khoá lúc 17:30:** vẫn nhập, sửa, gửi lại được cả sau 17:30. Bot nhắc lúc 17:00; 17:30 máy chủ chỉ tự điền bản nháp cho người chưa khai báo (không khoá).
