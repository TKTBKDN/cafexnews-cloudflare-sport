/**
 * TRUYỆN NHIỀU CHƯƠNG: bài có từ 2 dòng chương ("Chapter 1", "Part 2: ...", "Chương 3 - ..." đứng riêng 1 dòng)
 * trở lên thì mỗi chương là 1 trang. Cùng quy tắc nhận chương với trang quản trị (StoryChapters.cs / storyChapters.js).
 *
 * Link: chương 1 = /<slug>, chương N = /<slug>/p/N (giống MGID, để domain chuyển qua lại
 * giữa web này và MGID thì link chương đã chia sẻ vẫn đúng chương)
 */
const TITLE = /^(chapter|part|episode|chương)\s+(\d{1,4}|[ivxlc]{1,7}|one|two|three|four|five|six|seven|eight|nine|ten)\s*($|[:.\-–—|)])/i;
const MAX_TITLE = 150;

const BLOCKS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'main']);
const VOIDS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const TOKEN = /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>|<(\/?)([a-z][a-z0-9]*)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;

const ENTITIES = {
    nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—',
    lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…'
};

function decode(s) {
    return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (m, dec, hex, name) => {
        if (name) return ENTITIES[name.toLowerCase()] ?? m;
        const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

/** Chữ thuần. gap = chuỗi thay cho thẻ (' ' khi lấy đoạn mô tả để không dính chữ giữa 2 đoạn văn) */
function textOf(html, gap = '') {
    return decode(html.replace(TOKEN, gap)).replace(/[\s\u00a0\ufeff\u200b]+/g, ' ').trim();
}

/** Các dòng tên chương: vị trí trong HTML + các thẻ đang mở bao quanh (để cắt mà không vỡ HTML) */
function findTitles(html) {
    const titles = [];
    const stack = [];
    const close = (i, end) => {
        const el = stack[i];
        stack.length = i;
        if (!BLOCKS.has(el.name)) return;
        for (const parent of stack) parent.hasBlock = true;
        if (el.hasBlock) return;
        const text = textOf(html.slice(el.innerStart, end.from));
        if (text && text.length <= MAX_TITLE && TITLE.test(text)) {
            titles.push({ text, start: el.start, end: end.to, parents: stack.map(x => ({ name: x.name, tag: x.tag })) });
        }
    };

    for (const m of html.matchAll(TOKEN)) {
        if (!m[3]) continue;
        const name = m[3].toLowerCase();
        const from = m.index;
        const to = from + m[0].length;
        if (m[2]) {
            const i = stack.findLastIndex(x => x.name === name);
            if (i >= 0) close(i, { from, to });
        } else if (!VOIDS.has(name) && !m[0].endsWith('/>')) {
            // Thẻ khối mới mở thì <p> đang mở tự đóng (như trình duyệt)
            const p = BLOCKS.has(name) ? stack.findLastIndex(x => x.name === 'p') : -1;
            if (p >= 0) close(p, { from, to: from });
            stack.push({ name, tag: m[0], start: from, innerStart: to, hasBlock: false });
        }
    }
    return titles;
}

/** @returns {{title: string, content: string}[] | null} null = bài thường */
export function splitChapters(html) {
    if (!html) return null;
    html = html.normalize('NFC');
    if (!/chapter|part|episode|chương/i.test(html)) return null;
    const titles = findTitles(html);
    if (titles.length < 2) return null;

    const opens = (t) => t.parents.map(x => x.tag).join('');
    const closes = (t) => t.parents.map(x => `</${x.name}>`).reverse().join('');

    const chapters = [];
    titles.forEach((t, i) => {
        const next = titles[i + 1];
        const content = opens(t) + (next ? html.slice(t.end, next.start) + closes(next) : html.slice(t.end));
        // Chương không có nội dung (mục lục đầu bài) -> bỏ, tránh trang trắng
        if (textOf(content) || /<(img|iframe|video)\b/i.test(content)) chapters.push({ title: t.text, content });
    });
    if (chapters.length < 2) return null;

    // Phần mở đầu trước chương đầu tiên -> nằm ở đầu chương 1
    const intro = html.slice(0, titles[0].start) + closes(titles[0]);
    if (textOf(intro) || /<(img|iframe|video)\b/i.test(intro)) chapters[0].content = intro + chapters[0].content;
    return chapters;
}

/** Link 1 chương (chương 1 dùng chính link bài) */
export function chapterPath(slug, number) {
    return `/${encodeURIComponent(slug)}${number > 1 ? `/p/${number}` : ''}`;
}

/**
 * Dữ liệu cho template: chương đang đọc, mục lục, chương trước, chương kế tiếp.
 * Chỉ mở tới chương kế tiếp; các chương xa hơn bị khóa (url = null, không có link trong trang) để người đọc đi lần lượt.
 */
export function buildStory(chapters, number, slug) {
    const toc = chapters.map((c, i) => ({ number: i + 1, title: c.title, url: i <= number ? chapterPath(slug, i + 1) : null }));
    return {
        number,
        total: chapters.length,
        title: chapters[number - 1].title,
        percent: Math.round(number / chapters.length * 1000) / 10,
        toc,
        prev: toc[number - 2] || null,
        next: toc[number] || null
    };
}

/**
 * Tiêu đề trang (thẻ title / og:title) khi mở hoặc chia sẻ từ chương 2: tên của chính chương đó.
 * Chương chỉ ghi "Chapter 2" không có tên -> ghép thêm tên truyện, bỏ "Chapter 1:" ở đầu tên bài nếu có.
 */
const CHAPTER_NO = new RegExp(TITLE.source + '[\\s:.\\-–—|)]*', 'i');
export function chapterPageTitle(chapterTitle, articleName) {
    if (chapterTitle.replace(CHAPTER_NO, '')) return chapterTitle;
    const name = String(articleName || '').normalize('NFC').trim().replace(CHAPTER_NO, '');
    const head = chapterTitle.replace(/[\s:.\-–—|)]+$/, '');
    return name ? `${head} - ${name}` : head;
}

/** Mô tả ngắn của chương (thẻ description / og:description) */
export function excerpt(html) {
    return textOf(html, ' ').slice(0, 160);
}
