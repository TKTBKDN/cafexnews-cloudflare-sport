/**
 * Xử lý nội dung bài viết (giống hệt bản IIS: server.js + utils/api.js)
 */

/** Xóa suffix _300x300 khỏi link ảnh: xxx_300x300.webp -> xxx.webp */
export function cleanImageUrl(url) {
    if (!url) return url;
    return url.replace(/_\d+x\d+(\.\w+)$/, '$1');
}

/** Giải mã HTML entity hay gặp trong tiêu đề ("GOMEZ&#39;S" -> "GOMEZ'S") */
export function decodeEntities(str) {
    if (!str || str.indexOf('&') === -1) return str;
    return str
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&');
}

export function cleanArticle(article) {
    if (!article) return article;
    return {
        ...article,
        name: decodeEntities(article.name),
        summary: decodeEntities(article.summary),
        avatarLink: cleanImageUrl(article.avatarLink),
        urlRootLink: cleanImageUrl(article.urlRootLink)
    };
}

/** Bài viết hợp lệ = có tiêu đề VÀ có nội dung */
export function isValidArticle(a) {
    return !!(a
        && typeof a.name === 'string' && a.name.trim()
        && typeof a.content === 'string' && a.content.trim());
}

/** Danh sách có ít nhất 1 bài? */
export function hasArticles(groups) {
    return Array.isArray(groups) && groups.some(g => g && Array.isArray(g.detail) && g.detail.length > 0);
}

/**
 * Ảnh/iframe trong nội dung -> lazy-load; iframe Twitter hỏng -> mã nhúng chính thức
 */
export function lazyImages(content) {
    if (!content) return content;
    return content
        .replace(
            /<iframe\b[^>]*\bsrc="https:\/\/platform\.twitter\.com\/embed\/Tweet\.html\?[^"]*?[?&;]id=(\d+)[^"]*"[^>]*>\s*<\/iframe>/gi,
            '<blockquote class="twitter-tweet" data-dnt="true" data-align="center"><a href="https://twitter.com/i/status/$1"></a></blockquote>'
        )
        .replace(/<img\b(?![^>]*\bloading=)/gi, '<img loading="lazy"')
        .replace(/<img\b(?![^>]*\bdecoding=)/gi, '<img decoding="async"')
        .replace(/<iframe\b(?![^>]*\bloading=)/gi, '<iframe loading="lazy"');
}

/** Ước tính thời gian đọc (~230 từ/phút) */
export function readingMinutes(content) {
    if (!content) return 0;
    const words = content.replace(/<[^>]*>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.round(words / 230));
}

/** Chèn quảng cáo vào nội dung dựa trên số từ (> 40 từ) */
export function insertContentAds(content, adsList) {
    if (!content || !adsList || adsList.length === 0) return content;

    const parts = content.split(/<\/p>/i);
    const resultParts = [];
    let accumulatedWords = 0;
    let adIndex = 0;

    for (let i = 0; i < parts.length; i++) {
        resultParts.push(parts[i]);
        if (i < parts.length - 1) {
            resultParts.push('</p>');
            const plainText = parts[i].replace(/<[^>]*>/g, ' ').trim();
            accumulatedWords += plainText ? plainText.split(/\s+/).length : 0;
            if (accumulatedWords > 40 && adIndex < adsList.length) {
                resultParts.push(adsList[adIndex]);
                adIndex++;
                accumulatedWords = 0;
            }
        }
    }
    return resultParts.join('');
}
