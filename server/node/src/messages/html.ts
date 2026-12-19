// What a person reads in an HTML document, and where its links go. Not a sanitiser.
const NAMED: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', shy: '\u00ad', zwnj: '\u200c', zwj: '\u200d' };
const REFERENCE = /&(?:#([0-9]{1,8});?|#[xX]([0-9A-Fa-f]{1,7});?|(amp|lt|gt|quot|apos|nbsp|shy|zwnj|zwj);)/g;
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'code', 'em', 'font', 'i', 'mark', 's', 'small', 'span', 'strong', 'sub', 'sup', 'tt', 'u', 'wbr']);

function readReferences(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(REFERENCE, (_whole, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name !== undefined) return NAMED[name] as string;
    const point = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex as string, 16);
    if (point === 9 || point === 10 || point === 13) return String.fromCharCode(point);
    return point < 0x20 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) ? '\ufffd' : String.fromCodePoint(point);
  });
}

/** @internal */
export interface HtmlTexts {
  /** Each `alt` and `title`, then the text between the tags as the last one: never empty. */
  texts: string[];
  hrefs: string[];
}

/** @internal What a reader doesn't see. */
export interface HtmlRest {
  /** Every tag without its quoted `alt` and `title` (a closing tag whole), and what stands in a `style` or `script`. */
  elsewhere: string[];
  comments: string[];
}

const isLetter = (code: number): boolean => (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
const isBlank = (code: number): boolean => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d;

/** @internal */
export function withoutBlankEnds(value: string): string {
  let from = 0;
  let to = value.length;
  while (from < to && isBlank(value.charCodeAt(from))) from += 1;
  while (to > from && isBlank(value.charCodeAt(to - 1))) to -= 1;
  return value.slice(from, to);
}

/**
 * @internal Reads the texts and the `href`s of an HTML document, the way a browser splits it into tags and text.
 * `rest` gets the rest.
 */
export function readHtml(html: string, rest?: HtmlRest): HtmlTexts {
  const texts: string[] = [];
  const hrefs: string[] = [];
  const body: string[] = [];
  const length = html.length;
  const find = (what: string, from: number): number => {
    const at = html.indexOf(what, from);
    return at < 0 ? length : at;
  };
  let at = 0;
  while (at < length) {
    const open = find('<', at);
    if (open > at) body.push(readReferences(html.slice(at, open)));
    if (open >= length) break;
    const next = html.charCodeAt(open + 1);
    if (html.startsWith('<!--', open)) {
      // "<!-->" and "<!--->" are whole comments, and "--!>" ends one too
      if (html.startsWith('>', open + 4)) at = open + 5;
      else if (html.startsWith('->', open + 4)) at = open + 6;
      else {
        const end = /--!?>/g;
        end.lastIndex = open + 4;
        const found = end.exec(html);
        at = found === null ? length : found.index + found[0].length;
        rest?.comments.push(html.slice(open, at));
      }
      continue;
    }
    const closing = html[open + 1] === '/';
    if (html[open + 1] === '!' || html[open + 1] === '?' || (closing && !isLetter(html.charCodeAt(open + 2)))) {
      at = find('>', open + 1) + 1;
      rest?.elsewhere.push(html.slice(open, at));
      continue;
    }
    if (!closing && !isLetter(next)) {
      body.push('<');
      at = open + 1;
      continue;
    }
    let i = open + (closing ? 2 : 1);
    const nameFrom = i;
    while (i < length && !isBlank(html.charCodeAt(i)) && html[i] !== '/' && html[i] !== '>') i += 1;
    const name = html.slice(nameFrom, i).toLowerCase();
    const seen = new Set<string>();
    let tagFrom = open;
    for (;;) {
      while (i < length && (isBlank(html.charCodeAt(i)) || html[i] === '/')) i += 1;
      if (i >= length || html[i] === '>') break;
      const from = i;
      i += 1; // a "=" in the first place belongs to the name
      while (i < length && !isBlank(html.charCodeAt(i)) && html[i] !== '/' && html[i] !== '>' && html[i] !== '=') i += 1;
      const attribute = html.slice(from, i).toLowerCase();
      while (i < length && isBlank(html.charCodeAt(i))) i += 1;
      let value = '';
      if (html[i] === '=') {
        i += 1;
        while (i < length && isBlank(html.charCodeAt(i))) i += 1;
        const quote = html[i];
        if (quote === '"' || quote === "'") {
          const end = find(quote, i + 1);
          value = html.slice(i + 1, end);
          if (!closing && (attribute === 'alt' || attribute === 'title')) {
            rest?.elsewhere.push(html.slice(tagFrom, i));
            tagFrom = end;
          }
          i = end + 1;
        } else {
          const start = i;
          while (i < length && !isBlank(html.charCodeAt(i)) && html[i] !== '>') i += 1;
          value = html.slice(start, i);
        }
      }
      // Only the first of two attributes with one name counts
      if (closing || seen.has(attribute)) continue;
      seen.add(attribute);
      if (attribute === 'href') hrefs.push(readReferences(value));
      else if (attribute === 'alt' || attribute === 'title') texts.push(readReferences(value));
    }
    rest?.elsewhere.push(html.slice(tagFrom, i));
    at = i + 1;
    if (!INLINE.has(name)) body.push('\n');
    if (!closing && (name === 'style' || name === 'script')) {
      const end = new RegExp(`</${name}(?=[ \\t\\n\\f\\r/>])`, 'gi');
      end.lastIndex = at;
      const raw = at;
      at = end.exec(html)?.index ?? length;
      rest?.elsewhere.push(html.slice(raw, at));
    }
  }
  texts.push(body.join(''));
  return { texts, hrefs };
}
