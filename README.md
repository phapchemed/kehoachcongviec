# Kế hoạch & tiến độ công việc – Ban Pháp chế

Ứng dụng một trang (`index.html`) để lập kế hoạch, theo dõi tiến độ công việc hàng tháng: đính kèm tài liệu, nhắc việc theo hạn, ghim ghi chú quan trọng, tổng kết cuối tháng.

- Mở trực tiếp `index.html` trên trình duyệt: dữ liệu lưu cục bộ (localStorage).
- Khi chạy dưới dạng artifact trên claude.ai: dữ liệu dùng chung (db), tải tệp (assets), tải báo cáo (downloads).

## Tài khoản & phân quyền (khi chạy trên claude.ai)
- Mỗi thành viên dùng tài khoản của mình (cấp quyền **Contributor** qua Share): chỉ thấy và quản lý dữ liệu của mình (`members/<id>/...`).
- Trưởng ban là **Editor/Owner**: xem toàn bộ dữ liệu cả ban, tab "Cả ban", hộp thư thông báo và phản hồi.
- Công việc ở trạng thái *Chờ duyệt* / *Vướng mắc*: thành viên gửi thông báo cho trưởng ban (`inbox/<id>/msgs`).
