const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', rlm: '', lrm: '' };

function decode(text: string): string {
  return text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (whole, hex, dec, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? whole;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
  });
}

/** An email body as one line of text. Nothing here is ever rendered, only matched. */
export function htmlToLine(html: string): string {
  const text = html
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    // Bold and the like can sit inside a word; every other tag separates words.
    .replace(/<\/?(b|strong|i|em|u|span|font|a)\b[^>]*>/gi, '')
    .replace(/<[^>]*>/g, ' ');
  return toLine(decode(text));
}

export const toLine = (text: string): string => text.replace(/[\s\u00a0\u200b\u200c\u200d\ufeff]+/g, ' ').trim();
