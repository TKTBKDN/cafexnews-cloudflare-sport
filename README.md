# homecafexnews – bản Cloudflare Workers

Cùng giao diện và cùng logic với dự án IIS `../homecafexnews`, nhưng chạy trên Cloudflare Workers.
Hai bản **chạy song song được**: domain nào được khai báo trong `routes` của `wrangler.toml` thì chạy bằng Worker,
các domain còn lại vẫn chạy bằng IIS như cũ.

## Cấu trúc

| Thư mục / file | Nội dung |
|---|---|
| `views/`, `public/css/main.css`, `config/sites.json`, `ads/*.txt` | **Bản sao** từ dự án IIS. Sửa bên IIS thì nhớ chép sang đây. |
| `scripts/build.mjs` | Biên dịch template EJS + đóng gói CSS/sites/ads vào `src/generated/` (tự chạy trước dev/deploy) |
| `src/worker.js` | Định tuyến: `/`, `/:slug`, `/page/*`, `/ads.txt`, `/_purge/:slug` |
| `src/data.js` | Gọi API → backup → bản cũ (KV), cache, chống gọi trùng |
| `src/site-config.js` | Cấu hình theo domain (GA, GTM, Plausible, Adsconex) |
| `wrangler.toml` | Cấu hình Worker, KV, domain |

## Chạy thử trên máy

```bash
npm install
npm run dev          # http://127.0.0.1:8787
```

Muốn xem như một domain cụ thể: `curl -H "Host: celedaily.cafex.biz" http://127.0.0.1:8787/`

File `.dev.vars` chứa `PURGE_KEY` dùng khi chạy local (không bị deploy, đã nằm trong .gitignore).

## Deploy lần đầu

1. **Đăng nhập** (mở trình duyệt): `npx wrangler login`
2. **Nâng gói Workers Paid ($5/tháng)** trong dashboard: gói Free chỉ cho 10 ms CPU mỗi request và 100k request/ngày, không đủ cho trang tin.
3. **Tạo KV** (nên làm, để API sập vẫn hiện bài):
   ```bash
   npx wrangler kv namespace create STALE
   npx wrangler kv namespace create CONFIG
   ```
   Chép 2 `id` in ra vào `wrangler.toml`, bỏ dấu `#` ở 2 khối `[[kv_namespaces]]`.
4. **Đặt khóa purge** (nhập giá trị khi được hỏi, nên dùng chung khóa với IIS):
   `npx wrangler secret put PURGE_KEY`
5. **Khai báo domain, thử 1 domain trước.** Trong `wrangler.toml`:
   ```toml
   routes = [
     { pattern = "celedaily.cafex.biz/*", zone_name = "cafex.biz" },
   ]
   ```
   Domain phải đang dùng DNS Cloudflare và bật proxy (đám mây cam).
6. **Deploy:** `npm run deploy`
7. **Kiểm tra:**
   ```bash
   curl -sI https://celedaily.cafex.biz/ | grep -i x-worker-cache   # có header này = đang chạy Worker
   npm run tail                                                       # xem log trực tiếp
   ```
   Lần đầu là `MISS`, lần sau (cùng datacenter) là `HIT`.

Ổn định vài ngày thì thêm dần domain vào `routes` rồi `npm run deploy` lại.

## Quay về IIS (rollback)

Xóa domain khỏi `routes` rồi `npm run deploy`, hoặc vào dashboard → Workers → homecafexnews → Settings → Domains & Routes → xóa route.
Cloudflare trả request về IIS ngay, không cần đổi DNS.

Ngoài ra `FALLBACK_TO_ORIGIN = "true"`: nếu Worker lỗi bất ngờ, request tự chuyển về IIS.

## Thêm hoặc sửa domain

- **Cách 1 (đơn giản):** sửa `config/sites.json`, chép file ads vào `ads/` rồi `npm run deploy`.
- **Cách 2 (không cần deploy):** ghi toàn bộ nội dung sites.json vào KV `CONFIG`, key `sites`:
  ```bash
  npx wrangler kv key put --binding=CONFIG sites --path=config/sites.json --remote
  ```
  Worker tự nhận sau tối đa 60 giây. JSON sai thì Worker giữ cấu hình cũ.

Domain mới vẫn phải được thêm vào `routes` mới chạy bằng Worker.

## Truyện nhiều chương

Bài có từ 2 dòng chương đứng riêng (`Chapter 1`, `Part 2: ...`, `Chương 3 - ...`) tự tách mỗi chương 1 trang. Bài thường không đổi gì.

- Link: chương 1 = link bài như cũ, chương N = `<link bài>/p/N` (giống MGID, để đổi domain qua lại link vẫn đúng chương). Thống kê view bên APITCT (`ViewStatisticAppService.WithoutChapter`) bỏ phần `/p/N` để cộng view vào đúng bài.
- Code: `src/story.js` (tách chương), `views/story-toc.ejs` (chương trước/sau, mục lục), `public/css/story.css` (chỉ nhúng vào trang truyện).
- Purge theo tag `a-<12 ký tự cuối>` xóa luôn mọi chương.

## Thời gian cache

| Trang | Ở Cloudflare | Ở trình duyệt người đọc |
|---|---|---|
| Bài viết | **5 ngày** | 60 giây |
| Trang chủ | 5 phút | 60 giây |
| Đang dùng bản dự phòng (API lỗi) | 60 giây | 60 giây |
| Trang lỗi / 404 | không cache | không cache |

- Mỗi lần deploy có thay đổi (giao diện, mã quảng cáo, sites.json, code) thì cache HTML **tự làm mới**.
- Cài đặt zone **Caching → Configuration → Browser Cache TTL** phải là **Respect Existing Headers**, nếu không trình duyệt sẽ giữ trang lâu hơn 60 giây.

## Xóa bài

Bài được cache **5 ngày**, nên **sau khi xóa (hoặc sửa) bài trên API + backup BẮT BUỘC phải purge**, nếu không bài còn hiện tới 5 ngày.
(Đã test 22/12/2026: purge 1 tag xóa bài ở cả 3 domain đang cache.)

dashboard → zone `hotnewsus24h.com` → **Caching → Configuration → Purge Cache → Custom Purge → Tag**, nhập:
```
a-<12 ký tự cuối của link bài>
```
Ví dụ link `/3-low-cost-free-agents-...-c1c41255c97a` thì tag là `a-c1c41255c97a`.
Lệnh này xóa bài ở **cả 6 domain và mọi datacenter**. Lần mở sau, Worker hỏi API, thấy bài đã xóa thì trả 404 và gỡ luôn bản dự phòng trong KV.

Bài phụ nhúng trong trang bài khác cũng được gắn tag, nên purge bài phụ thì các trang chứa nó cũng được làm mới.

Đường link `https://<domain>/_purge/<slug-bài>?key=<PURGE_KEY>` chỉ xóa ở **1 datacenter, 1 domain** (kèm bản dự phòng KV), nên chỉ dùng phụ.

## Cách xử lý lỗi (giống bản IIS)

| Tình huống | Kết quả |
|---|---|
| API bình thường | Bài cache 5 ngày, trang chủ 5 phút ở edge |
| API chậm/lỗi | Gọi backup CDN |
| API + backup đều lỗi | Dùng bản cũ trong KV, cache 60 giây để tự hồi phục |
| Không có bản cũ | 503, không cache |
| Bài bị xóa (API trả rỗng, backup 404) | 404, không cache, nhớ "không tồn tại" 60 giây để không gọi API liên tục |
| Nhiều người mở cùng bài một lúc | Chỉ 1 lần gọi API |

## Giới hạn cần biết

- Địa chỉ thử: https://cafexnews-cloudflare-sport.takhanhthient3.workers.dev (dùng cấu hình mặc định vì không có trong sites.json).
- Giao diện, CSS, sites.json và ads là bản sao: sửa bên IIS phải chép sang đây rồi deploy.
- Chi phí: $5/tháng gồm 10 triệu request và 30 triệu ms CPU. Vượt mức: $0.30 mỗi triệu request, $0.02 mỗi triệu ms CPU.
