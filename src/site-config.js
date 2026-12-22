/**
 * CẤU HÌNH NHIỀU DOMAIN (giống bản IIS: config/subdomains.js)
 *
 * Nguồn cấu hình:
 *   1. config/sites.json  -> đóng gói lúc build (sửa xong phải deploy lại)
 *   2. (tùy chọn) KV binding "CONFIG", khóa "sites" -> ghi đè/bổ sung, áp dụng sau ~60s, KHÔNG cần deploy
 *      Tạo: wrangler kv key put --binding=CONFIG sites "$(cat config/sites.json)"
 */
import { SITES } from './generated/assets.js';

// ---------- Header scripts ----------
function buildHeaderScripts(config) {
    let scripts = '';

    if (config.googleTagId) {
        scripts += `
<script async src="https://www.googletagmanager.com/gtag/js?id=${config.googleTagId}"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', '${config.googleTagId}');
</script>`;
    }

    if (config.gtmId) {
        scripts += `
<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${config.gtmId}');</script>`;
    }

    if (config.plausibleScript) {
        scripts += `
<script async src="${config.plausibleScript}"></script>
<script>
  window.plausible=window.plausible||function(){(plausible.q=plausible.q||[]).push(arguments)},plausible.init=plausible.init||function(i){plausible.o=i||{}};
  plausible.init()
</script>`;
    }

    const adsconexConfig = config.adsconexConfig || 'all';
    const adsconexVerification = config.adsconexVerification || '1o2k4MXxKg';
    const adsconexPlayerScript = config.adsconexPlayerScript || 'https://cdn.adsconex.com/js/adsconex-player.js';
    const adsconexBannerScript = config.adsconexBannerScript || 'https://cdn.adsconex.com/js/adsconex-banner-cafex-newest.js';
    const adsconexPopupScript = config.adsconexPopupScript || 'https://cdn.adsconex.com/js/adsconex-banner-cafex-newest-popup.js';

    scripts += `
<!-- Metaconex tag (gtag.js) -->
<script defer src="https://adsconex.com/js/config.js" data-config="${adsconexConfig}"></script>
<meta name="verification" content="${adsconexVerification}">

<!-- VIDEO Head Part -->
<script defer src="${adsconexPlayerScript}"></script>

<!-- BANNER Head Part -->
<script async src="${adsconexBannerScript}"></script>
<script defer src="${adsconexPopupScript}"></script>`;

    if (config.customScripts) scripts += config.customScripts;
    return scripts;
}

// ---------- Vị trí quảng cáo ----------
function buildAdsConfig(config) {
    const adsconexRunId = config.adsconexRunId || 'cafex_default';
    return {
        beforeTitle: `
<!-- Place this in your body tag -->
<script>
  window.adsconex = window.adsconex || { cmd: [] };
  adsconex.cmd.push(function () {
    adsconex.run("${adsconexRunId}");
  });
</script>
<div class="ad-container">
  <div id="div_adsconex_banner_responsive_15"></div>
</div>`,
        afterTitle: `
<div class="ad-container">
  <!-- Place this in your body tag -->
  <div id="adsconex-video-container"></div>
</div>`,
        afterParagraph2: '',
        afterParagraph4: '',
        endContent: '',
        contentAds: []
    };
}

const DEFAULT_VALUES = {
    siteName: 'NewsEdge',
    googleTagId: 'G-XNSNRWBWH1',
    adsconexConfig: 'all',
    adsconexVerification: '1o2k4MXxKg',
    adsconexPlayerScript: 'https://cdn.adsconex.com/js/adsconex-player.js',
    adsconexBannerScript: 'https://cdn.adsconex.com/js/adsconex-banner-cafex-newest.js',
    adsconexPopupScript: 'https://cdn.adsconex.com/js/adsconex-banner-cafex-newest-popup.js',
    adsconexRunId: 'cafex_default'
};

function generateSiteName(hostname) {
    const parts = hostname.replace(/:\d+$/, '').split('.');
    if (parts.length >= 2) {
        const name = parts[0];
        const formattedName = name.charAt(0).toUpperCase() + name.slice(1);
        const suffixes = ['Post', 'Pulse', 'Journal', 'Herald', 'Echo', 'Observer', 'Dispatch', 'Chronicle'];
        let sum = 0;
        for (let i = 0; i < name.length; i++) sum += name.charCodeAt(i);
        if (name.toLowerCase().includes('news')) return formattedName;
        return `${formattedName} ${suffixes[sum % suffixes.length]}`;
    }
    return 'NewsEdge';
}

// ---------- Nạp cấu hình (bundle + KV ghi đè), cache trong isolate ----------
let sites = SITES;
let sitesLoadedAt = 0;
const SITES_TTL_MS = 60 * 1000;
const resolved = new Map();
const MAX_RESOLVED = 500;

async function refreshSites(env) {
    if (!env.CONFIG || Date.now() - sitesLoadedAt < SITES_TTL_MS) return;
    sitesLoadedAt = Date.now();
    try {
        const raw = await env.CONFIG.get('sites');
        if (!raw) return;
        const parsed = JSON.parse(raw);
        const merged = { ...SITES };
        for (const [host, cfg] of Object.entries(parsed)) {
            if (host.startsWith('_') || !cfg || typeof cfg !== 'object') continue;
            merged[host.trim().toLowerCase()] = cfg;
        }
        sites = merged;
        resolved.clear();
    } catch (e) {
        // KV lỗi hoặc JSON hỏng -> GIỮ cấu hình đang dùng
        console.error('CONFIG KV lỗi, giữ cấu hình cũ:', e.message);
    }
}

export async function getSiteConfig(host, env) {
    await refreshSites(env);
    const hostname = String(host || '').toLowerCase();
    const cached = resolved.get(hostname);
    if (cached) return cached;

    const sub = sites[hostname];
    const merged = { ...DEFAULT_VALUES, ...(sub || {}) };
    if (!sub || !sub.siteName) merged.siteName = generateSiteName(hostname);

    const result = {
        siteName: merged.siteName,
        logo: '/images/logo.png',
        headerScripts: buildHeaderScripts(merged),
        ads: buildAdsConfig(merged),
        config: merged
    };
    if (resolved.size >= MAX_RESOLVED) resolved.clear();
    resolved.set(hostname, result);
    return result;
}
