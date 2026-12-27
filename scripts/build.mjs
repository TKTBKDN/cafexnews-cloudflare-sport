/**
 * BUILD: chuẩn bị mọi thứ Worker cần, vì Cloudflare Workers:
 *   - CẤM new Function/eval  => template EJS phải biên dịch SẴN ở đây thành JS thường
 *   - KHÔNG có ổ đĩa          => CSS, sites.json, ads.txt được đóng gói thành module JS
 *
 * Chạy tự động trước `wrangler dev` / `wrangler deploy` (xem [build] trong wrangler.toml).
 * Bạn chỉ cần sửa file trong views/, public/css/, config/, ads/ như bình thường.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import ejs from 'ejs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'src', 'generated');
fs.mkdirSync(OUT, { recursive: true });

// Chỉ ghi khi nội dung đổi -> tránh `wrangler dev` thấy file đổi rồi build lại vô hạn.
function writeIfChanged(file, content) {
    try { if (fs.readFileSync(file, 'utf8') === content) return; } catch { /* chưa có file */ }
    fs.writeFileSync(file, content);
}

// ---------- 1. TEMPLATES ----------
// Mọi biến mà template dùng. Template viết kiểu "article", "siteConfig"... (không có "locals.")
// nên khai báo ở đây để EJS tạo sẵn `var article = locals.article` (không dùng `with`,
// vì module JS chạy strict mode và `with` bị cấm).
const LOCALS = [
    'title', 'description', 'canonical', 'body', 'inlineCss',
    'siteConfig', 'currentHost',
    'newsGroups', 'lead', 'briefs',
    'article', 'secondArticle', 'hasSecondArticle', 'readingTime', 'publishedDate',
    'message',
    'story'
];

const VIEWS = {
    layout: 'layouts/main.ejs',
    home: 'home.ejs',
    article: 'article.ejs',
    error: 'error.ejs',
    contact: 'pages/contact.ejs',
    terms: 'pages/terms.ejs',
    privacy: 'pages/privacy.ejs'
};

let tpl = '// TỰ SINH bởi scripts/build.mjs - KHÔNG sửa tay. Sửa file trong views/ rồi build lại.\n';
for (const [name, file] of Object.entries(VIEWS)) {
    const filename = path.join(ROOT, 'views', file);
    // Bỏ ký tự BOM đầu file (EJS bản server tự bỏ khi đọc file, ở đây phải tự làm)
    // Template con: ghép thẳng vào lúc build (Worker không có ổ đĩa để include lúc chạy)
    const source = fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, '')
        .replace(/<%- include\('([\w-]+)'\) %>/g, (_, f) => fs.readFileSync(path.join(ROOT, 'views', `${f}.ejs`), 'utf8'));
    const fn = ejs.compile(source, {
        client: true,          // xuất ra hàm JS độc lập (kèm hàm escape), không cần thư viện EJS lúc chạy
        _with: false,
        localsName: 'locals',
        destructuredLocals: LOCALS,
        compileDebug: false,
        strict: true,
        filename
    });
    tpl += `export const ${name} = ${fn.toString()};\n`;
}
writeIfChanged(path.join(OUT, 'templates.js'), tpl);

// ---------- 2. CSS (nén nhẹ, sẽ inline vào <head>) ----------
const minifyCss = (file) => fs.readFileSync(path.join(ROOT, 'public', 'css', file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
const css = minifyCss('main.css');
const storyCss = minifyCss('story.css'); // chỉ nhúng vào trang truyện nhiều chương

// ---------- 3. SITES ----------
const sitesRaw = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'sites.json'), 'utf8'));
const sites = {};
for (const [host, cfg] of Object.entries(sitesRaw)) {
    if (host.startsWith('_') || !cfg || typeof cfg !== 'object') continue;
    sites[host.trim().toLowerCase()] = cfg;
}

// ---------- 4. ADS.TXT (gộp file trùng nội dung để bundle nhỏ) ----------
const adsDir = path.join(ROOT, 'ads');
const contents = [];
const index = {};
for (const f of fs.readdirSync(adsDir).filter(f => f.endsWith('.txt'))) {
    const text = fs.readFileSync(path.join(adsDir, f), 'utf8');
    let i = contents.indexOf(text);
    if (i === -1) { contents.push(text); i = contents.length - 1; }
    index[f.slice(0, -4).toLowerCase()] = i; // "_default" hoặc tên domain
}

const assets =
    '// TỰ SINH bởi scripts/build.mjs - KHÔNG sửa tay.\n' +
    `export const CSS = ${JSON.stringify(css)};\n` +
    `export const STORY_CSS = ${JSON.stringify(storyCss)};\n` +
    `export const SITES = ${JSON.stringify(sites)};\n` +
    `export const ADS_CONTENTS = ${JSON.stringify(contents)};\n` +
    `export const ADS_INDEX = ${JSON.stringify(index)};\n`;

// ---------- 5. BUILD_ID: mã phiên bản theo NỘI DUNG (template + css + sites + code src) ----------
// Dùng trong khóa cache HTML: đổi giao diện/mã quảng cáo/code -> mã đổi -> trang tự render mới,
// không phải chờ hết cache 30 ngày. Không đổi gì -> mã giữ nguyên (không làm rỗng cache vô cớ).
const hash = crypto.createHash('sha1').update(tpl).update(assets);
for (const f of fs.readdirSync(path.join(ROOT, 'src')).filter(f => f.endsWith('.js')).sort()) {
    hash.update(fs.readFileSync(path.join(ROOT, 'src', f)));
}
const BUILD_ID = hash.digest('hex').slice(0, 10);
writeIfChanged(path.join(OUT, 'assets.js'), assets + `export const BUILD_ID = ${JSON.stringify(BUILD_ID)};\n`);

console.log(`✅ Build xong: ${Object.keys(VIEWS).length} template, ${Object.keys(sites).length} domain, ` +
    `${Object.keys(index).length} ads.txt (${contents.length} nội dung khác nhau), CSS ${css.length} bytes, BUILD_ID ${BUILD_ID}`);
