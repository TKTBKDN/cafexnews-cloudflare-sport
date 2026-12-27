/**
 * Render trang bằng template đã biên dịch sẵn (src/generated/templates.js)
 */
import * as T from './generated/templates.js';
import { CSS, STORY_CSS } from './generated/assets.js';

export function renderPage(view, data, siteConfig, host) {
    const locals = { ...data, siteConfig, currentHost: host };
    const body = T[view](locals);
    return T.layout({ ...locals, body, inlineCss: data.story ? CSS + STORY_CSS : CSS });
}

/**
 * Tạo Response HTML với header cache:
 *   300 = trang bình thường (cache 5 phút) | 60 = đang dùng bản cũ | 0 = trang lỗi (không cache)
 */
export function htmlResponse(html, status = 200, cacheSeconds = 300, extraHeaders = {}) {
    const headers = new Headers({ 'Content-Type': 'text/html; charset=utf-8', ...extraHeaders });
    if (cacheSeconds > 0) {
        const browser = Math.min(60, cacheSeconds);
        const swr = cacheSeconds >= 300 ? ', stale-while-revalidate=600' : '';
        headers.set('Cache-Control', `public, max-age=${browser}, s-maxage=${cacheSeconds}${swr}`);
    } else {
        headers.set('Cache-Control', 'no-store');
    }
    return new Response(html, { status, headers });
}
