/**
 * CLOUDFLARE WORKER - homecafexnews
 * Cùng giao diện + logic với bản IIS. Xem README.md để deploy.
 */
import { getSiteConfig } from './site-config.js';
import { fetchNewsList, fetchArticle, purgeArticle } from './data.js';
import { insertContentAds, lazyImages, readingMinutes } from './content.js';
import { renderPage, htmlResponse } from './render.js';
import { ADS_CONTENTS, ADS_INDEX } from './generated/assets.js';

export default {
    async fetch(request, env, ctx) {
        try {
            return await handle(request, env, ctx);
        } catch (err) {
            console.error('Worker lỗi:', err && err.stack || err);
            // Dự phòng: chuyển request về server gốc (IIS) nếu domain có server gốc
            if (env.FALLBACK_TO_ORIGIN === 'true') {
                try { return await fetch(request); } catch (e) { /* server gốc cũng lỗi */ }
            }
            return new Response('Temporarily unavailable', {
                status: 503,
                headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '60' }
            });
        }
    }
};

async function handle(request, env, ctx) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }

    const url = new URL(request.url);
    const host = url.host.toLowerCase();
    const base = url.origin;
    const path = url.pathname;
    const site = await getSiteConfig(host, env);
    const isHead = request.method === 'HEAD';

    // ---------- ads.txt ----------
    if (path === '/ads.txt') {
        let i = /^[a-z0-9.-]+(:\d+)?$/.test(host) ? ADS_INDEX[host] : undefined;
        if (i === undefined) i = ADS_INDEX['_default'];
        let text = i !== undefined ? ADS_CONTENTS[i] : '';
        if (!text) {
            if (site.config.googleClientId) text += `google.com, pub-${site.config.googleClientId}, DIRECT, f08c47fec0942fa0\n`;
            text += `# Ads.txt for ${host}\n`;
        }
        return new Response(isHead ? null : text, {
            headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }
        });
    }

    // ---------- Trang tĩnh ----------
    const staticPages = {
        '/page/contact': ['contact', 'Contact Us', 'Contact us for any inquiries'],
        '/page/terms': ['terms', 'Terms & Conditions', 'Terms and conditions of use'],
        '/page/privacy': ['privacy', 'Privacy Policy', 'Our privacy policy']
    };
    if (staticPages[path]) {
        const [view, t, d] = staticPages[path];
        const html = renderPage(view, {
            title: `${t} - ${site.siteName}`, description: d, canonical: `https://${host}${path}`
        }, site, host);
        return finish(htmlResponse(html), isHead);
    }

    // ---------- Purge cache 1 bài ----------
    const purge = path.match(/^\/_purge\/([^/]+)$/);
    if (purge) {
        const noStore = { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' };
        if (!env.PURGE_KEY || url.searchParams.get('key') !== env.PURGE_KEY) {
            return new Response('Not found', { status: 404, headers: noStore });
        }
        const slug = decodeURIComponent(purge[1]);
        const articleId = slug.slice(-12);
        if (!/^[a-f0-9]{12}$/i.test(articleId)) return new Response('ID bài không hợp lệ', { status: 400, headers: noStore });
        const had = await purgeArticle(env, base, articleId, slug.length > 12 ? slug : null);
        return new Response(
            `Đã xóa cache cho bài ${articleId}${had ? '' : ' (không có trong cache)'} tại datacenter này + bản cũ trong KV.\n` +
            `Muốn xóa ở MỌI datacenter ngay: Cloudflare dashboard > Caching > Purge Cache > Custom Purge URL:\n` +
            `  ${base}/${slug.length > 12 ? slug : '<link-bài>'}\n  ${base}/__cache/article/${articleId}\n`,
            { headers: noStore });
    }

    // ---------- Trang chủ ----------
    if (path === '/') {
        return cachedHtml(request, ctx, isHead, () => renderHome(env, ctx, base, host, site));
    }

    // ---------- Bài viết: /<slug-...-12 ký tự hex> ----------
    const m = path.match(/^\/([^/]+)$/);
    if (m && !m[1].startsWith('__')) {
        const slug = decodeURIComponent(m[1]);
        const articleId = slug.slice(-12);
        if (!/^[a-f0-9]{12}$/i.test(articleId)) {
            return finish(errorPage(404, 'Page not found', 'This story does not exist or the link is incorrect.', site, host), isHead);
        }
        return cachedHtml(request, ctx, isHead, () => renderArticle(env, ctx, base, host, site, slug, articleId));
    }

    return finish(errorPage(404, 'Page not found', 'The page you are looking for does not exist.', site, host), isHead);
}

// ---------- Cache HTML tại datacenter (bỏ query string: ?fbclid=... không làm hụt cache) ----------
async function cachedHtml(request, ctx, isHead, render) {
    const url = new URL(request.url);
    const cacheKey = new Request(url.origin + url.pathname, { method: 'GET' });
    const hit = await caches.default.match(cacheKey);
    if (hit) {
        const res = new Response(isHead ? null : hit.body, hit);
        res.headers.set('X-Worker-Cache', 'HIT');
        return res;
    }

    const res = await render();
    if (res.status === 200 && !/no-store/.test(res.headers.get('Cache-Control') || '')) {
        ctx.waitUntil(caches.default.put(cacheKey, res.clone()).catch(() => {}));
    }
    res.headers.set('X-Worker-Cache', 'MISS');
    return finish(res, isHead);
}

function finish(res, isHead) {
    return isHead ? new Response(null, res) : res;
}

function errorPage(status, title, message, site, host) {
    const html = renderPage('error', { title, message }, site, host);
    return htmlResponse(html, status, 0, status === 503 ? { 'Retry-After': '60' } : {});
}

// ---------- Render trang chủ ----------
async function renderHome(env, ctx, base, host, site) {
    const newsData = await fetchNewsList(env, ctx, base);
    const newsGroups = newsData.data || [];

    const all = [];
    newsGroups.forEach(g => (g.detail || []).forEach(a => all.push(a)));
    for (let i = all.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [all[i], all[j]] = [all[j], all[i]];
    }

    const html = renderPage('home', {
        title: site.siteName + ' - Tin tức mới nhất',
        description: 'Cập nhật tin tức mới nhất về NFL, WNBA, Entertainment và nhiều hơn nữa.',
        newsGroups,
        lead: all[0] || null,
        briefs: all.slice(1, 6),
        canonical: `https://${host}/`
    }, site, host);

    if (all.length === 0) return htmlResponse(html, 503, 0, { 'Retry-After': '60' });
    return htmlResponse(html, 200, newsData.stale ? 60 : 300);
}

// ---------- Render bài viết ----------
async function renderArticle(env, ctx, base, host, site, slug, articleId) {
    const result = await fetchArticle(env, ctx, base, articleId);

    if (!result || !result.articles || result.articles.length === 0) {
        return result && result.notFound
            ? errorPage(404, 'Story not found', 'This story is no longer available.', site, host)
            : errorPage(503, 'Temporarily unavailable', 'We could not load this story right now. Please refresh in a minute.', site, host);
    }

    const main = result.articles[0];
    const second = result.hasSecondArticle ? result.articles[1] : null;

    const html = renderPage('article', {
        title: main.name,
        description: main.summary || main.name.substring(0, 160),
        article: { ...main, content: insertContentAds(lazyImages(main.content), site.ads.contentAds) },
        readingTime: readingMinutes(main.content),
        secondArticle: second ? { ...second, content: lazyImages(second.content) } : null,
        hasSecondArticle: result.hasSecondArticle,
        canonical: `https://${host}/${slug}`,
        publishedDate: main.dateTimeStart
    }, site, host);

    return htmlResponse(html, 200, result.stale ? 60 : 300);
}
