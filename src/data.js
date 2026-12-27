/**
 * LẤY DỮ LIỆU - cùng logic với bản IIS (utils/api.js), đổi nơi lưu cho hợp Workers:
 *
 *   Bản IIS                         ->  Bản Workers
 *   node-cache (bộ nhớ)             ->  Cache API (cache của Cloudflare tại mỗi datacenter)
 *   bản cũ trong RAM + file đĩa     ->  KV "STALE" (toàn cầu, tùy chọn)
 *   nhớ "không tồn tại" 60s         ->  Cache API 60s
 *   gộp request trùng               ->  Map trong isolate (vẫn có ích khi nhiều người cùng lúc)
 *
 * Thứ tự: cache -> API chính (2.5s) -> backup CDN (4s) -> bản cũ KV -> 404/503
 * Dữ liệu RỖNG = LỖI: không cache, không ghi đè bản tốt.
 */
import { cleanArticle, isValidArticle, hasArticles } from './content.js';

const DEFAULTS = {
    NEWS_LIST: 'https://apisport.vbonews.com/News/news-list',
    NEWS_DETAIL: 'https://apisport.vbonews.com/News/news-detailvip',
    BACKUP_URL: 'https://file.lifenews247.com/sportnews/backup',
    TIMEOUT: 2500,
    LIST_TIMEOUT: 6000,
    BACKUP_TIMEOUT: 4000,
    TTL_LIST: 300,
    TTL_ARTICLE: 600,
    TTL_STALE: 60,
    TTL_NOT_FOUND: 60,
    STALE_WRITE_EVERY: 6 * 3600,      // bản trong KV cũ hơn 6 giờ mới ghi lại (toàn cầu) -> tiết kiệm phí ghi
    STALE_CHECK_EVERY: 24 * 3600,     // mỗi datacenter/domain kiểm tra KV tối đa 1 lần/ngày/bài -> tiết kiệm phí đọc
    STALE_KEEP: 60 * 60 * 24 * 30     // bản cũ giữ 30 ngày
};

/** Cho phép đổi URL API qua biến môi trường (để test kịch bản API lỗi) */
function cfg(env) {
    return {
        ...DEFAULTS,
        NEWS_LIST: env.API_NEWS_LIST || DEFAULTS.NEWS_LIST,
        NEWS_DETAIL: env.API_NEWS_DETAIL || DEFAULTS.NEWS_DETAIL,
        BACKUP_URL: env.API_BACKUP_URL || DEFAULTS.BACKUP_URL
    };
}

// ---------- Cache API helpers ----------
async function cacheGetJSON(key) {
    try {
        const r = await caches.default.match(key);
        return r ? await r.json() : null;
    } catch (e) {
        return null;
    }
}

function cachePutJSON(ctx, key, data, ttl, tag) {
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${ttl}` };
    if (tag) headers['Cache-Tag'] = tag; // để Purge theo Tag xóa luôn dữ liệu bài
    const res = new Response(JSON.stringify(data), { headers });
    ctx.waitUntil(caches.default.put(key, res).catch(() => {}));
}

function cacheDelete(key) {
    return caches.default.delete(key).catch(() => false);
}

// ---------- KV bản cũ (tùy chọn: chỉ chạy khi có binding STALE) ----------
async function staleGet(env, k) {
    if (!env.STALE) return null;
    try { return await env.STALE.get(k, 'json'); } catch (e) { return null; }
}

async function stalePut(env, ctx, base, k, data) {
    if (!env.STALE) return;
    const c = cfg(env);
    const marker = `${base}/__cache/stale-written/${encodeURIComponent(k)}`;
    if (await caches.default.match(marker)) return; // datacenter này vừa kiểm tra gần đây
    ctx.waitUntil((async () => {
        // Đọc thời điểm ghi của bản trong KV (metadata) -> chỉ ghi khi bản đó đã cũ.
        // Nhờ vậy dù có bao nhiêu datacenter/domain, mỗi bài chỉ bị ghi khoảng 4 lần/ngày.
        const { value, metadata } = await env.STALE.getWithMetadata(k, 'stream');
        if (value) await value.cancel();
        const now = Date.now();
        if (!metadata || !metadata.t || now - metadata.t > c.STALE_WRITE_EVERY * 1000) {
            await env.STALE.put(k, JSON.stringify(data), { expirationTtl: c.STALE_KEEP, metadata: { t: now } });
        }
        await caches.default.put(marker, new Response('1', { headers: { 'Cache-Control': `public, max-age=${c.STALE_CHECK_EVERY}` } }));
    })().catch(e => console.error('Ghi KV STALE lỗi:', e.message)));
}

// ---------- Gộp request trùng ----------
const inflight = new Map();
function singleFlight(key, task) {
    if (inflight.has(key)) return inflight.get(key);
    const p = task().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
}

async function fetchWithTimeout(url, timeout) {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), timeout);
    try {
        return await fetch(url, {
            signal: controller.signal,
            headers: { 'Accept': 'application/json', 'User-Agent': 'SportNews/1.0' }
        });
    } finally {
        clearTimeout(t);
    }
}

// ============================================
// DANH SÁCH TIN (TRANG CHỦ)
// ============================================
export async function fetchNewsList(env, ctx, base) {
    const key = `${base}/__cache/news-list`;
    const cached = await cacheGetJSON(key);
    if (cached) return cached;
    return singleFlight(key, () => loadNewsList(env, ctx, base, key));
}

async function loadNewsList(env, ctx, base, key) {
    const c = cfg(env);
    try {
        const response = await fetchWithTimeout(c.NEWS_LIST, c.LIST_TIMEOUT);
        if (!response.ok) throw new Error(`API trả về status ${response.status}`);
        const data = await response.json();
        if (!data || !hasArticles(data.data)) throw new Error('API trả về danh sách RỖNG');

        data.data = data.data.map(group => ({
            ...group,
            detail: Array.isArray(group.detail) ? group.detail.map(cleanArticle) : []
        }));

        cachePutJSON(ctx, key, data, c.TTL_LIST);
        await stalePut(env, ctx, base, 'list', data);
        return data;
    } catch (error) {
        console.error('Lỗi fetchNewsList:', error.message);
        const stale = await staleGet(env, 'list');
        if (stale && hasArticles(stale.data)) {
            const staleResult = { ...stale, stale: true };
            cachePutJSON(ctx, key, staleResult, c.TTL_STALE);
            return staleResult;
        }
        return { code: 500, data: [], error: error.message };
    }
}

// ============================================
// CHI TIẾT BÀI VIẾT
// @returns { articles, hasSecondArticle, stale?, notFound? }
// ============================================
const NOT_FOUND = Object.freeze({ articles: [], hasSecondArticle: false, notFound: true });

export async function fetchArticle(env, ctx, base, articleId) {
    const key = `${base}/__cache/article/${articleId}`;
    const cached = await cacheGetJSON(key);
    if (cached) return cached;

    // Vừa xác nhận không tồn tại trong 60s qua -> 404 ngay, không gọi API
    if (await caches.default.match(`${base}/__cache/nf/${articleId}`)) return NOT_FOUND;

    return singleFlight(key, () => loadArticle(env, ctx, base, articleId, key));
}

async function loadArticle(env, ctx, base, articleId, key) {
    const c = cfg(env);
    let apiSaysEmpty = false;
    let backupNotFound = false;

    const remember = async (result) => {
        const tags = [`a-${articleId.toLowerCase()}`];
        for (const a of result.articles.slice(1)) if (a && a.id) tags.push(`a-${String(a.id).toLowerCase()}`);
        cachePutJSON(ctx, key, result, c.TTL_ARTICLE, tags.join(','));
        await stalePut(env, ctx, base, `a:${articleId}`, result);
        return result;
    };

    // 1. API chính
    try {
        const response = await fetchWithTimeout(`${c.NEWS_DETAIL}?id=${articleId}`, c.TIMEOUT);
        if (response.ok) {
            const data = await response.json();
            const list = data && data.code === 200 && Array.isArray(data.data) ? data.data : [];
            if (isValidArticle(list[0])) {
                const articles = [list[0], ...list.slice(1).filter(isValidArticle)].map(cleanArticle);
                return remember({ articles, hasSecondArticle: articles.length > 1 });
            }
            apiSaysEmpty = true;
            console.warn(`API trả về RỖNG cho ${articleId} -> thử backup`);
        } else {
            console.warn(`API chính status ${response.status} cho ${articleId} -> thử backup`);
        }
    } catch (error) {
        console.warn(`API chính lỗi cho ${articleId} (${error.message}) -> thử backup`);
    }

    // 2. Backup JSON CDN
    try {
        const response = await fetchWithTimeout(`${c.BACKUP_URL}/${articleId}.json`, c.BACKUP_TIMEOUT);
        if (response.ok) {
            const data = await response.json();
            if (isValidArticle(data)) {
                return remember({ articles: [cleanArticle(data)], hasSecondArticle: false });
            }
        } else if (response.status === 404) {
            backupNotFound = true;
        }
    } catch (error) {
        console.error(`Backup CDN lỗi cho ${articleId}:`, error.message);
    }

    // 3. Cả 2 nguồn XÁC NHẬN không có -> đã xóa: gỡ bản cũ, nhớ "không tồn tại" 60s
    if (apiSaysEmpty && backupNotFound) {
        if (env.STALE && await staleGet(env, `a:${articleId}`)) {
            ctx.waitUntil(env.STALE.delete(`a:${articleId}`).catch(() => {}));
        }
        ctx.waitUntil(caches.default.put(`${base}/__cache/nf/${articleId}`,
            new Response('1', { headers: { 'Cache-Control': `public, max-age=${c.TTL_NOT_FOUND}` } })).catch(() => {}));
        return NOT_FOUND;
    }

    // 4. Nguồn đang LỖI -> bản cũ
    const stale = await staleGet(env, `a:${articleId}`);
    if (stale && stale.articles && stale.articles.length) {
        const staleResult = { ...stale, stale: true };
        cachePutJSON(ctx, key, staleResult, c.TTL_STALE);
        return staleResult;
    }

    // 5. Hết cách -> lỗi tạm thời
    return { articles: [], hasSecondArticle: false, notFound: false };
}

/**
 * Xóa cache 1 bài. Lưu ý: Cache API chỉ xóa ở DATACENTER đang xử lý request này;
 * KV (bản cũ) thì xóa toàn cầu. Muốn xóa HTML ở mọi nơi: Purge trên dashboard Cloudflare.
 */
export async function purgeArticle(env, base, articleId, slug, buildId) {
    const html = `${base}/__v/${buildId}`; // khóa cache HTML (xem cachedHtml trong worker.js)
    const results = await Promise.all([
        cacheDelete(`${base}/__cache/article/${articleId}`),
        cacheDelete(`${base}/__cache/nf/${articleId}`),
        cacheDelete(`${base}/__cache/news-list`),
        slug ? cacheDelete(`${html}/${slug}`) : false,
        cacheDelete(`${html}/`),
        // Truyện: xóa luôn trang các chương (tối đa chương 30; đủ mọi chương thì Purge theo Tag)
        ...(slug ? Array.from({ length: 29 }, (_, i) => cacheDelete(`${html}/${slug}/p/${i + 2}`)) : []),
        cacheDelete(`${base}/__cache/stale-written/${encodeURIComponent(`a:${articleId}`)}`),
        env.STALE ? env.STALE.delete(`a:${articleId}`).then(() => true).catch(() => false) : false
    ]);
    return results.some(Boolean);
}
