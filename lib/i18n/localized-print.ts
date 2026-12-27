import { displayText, ensureDisplayTexts, getDisplayLanguage } from "./display-store";

const ARABIC = /[\u0621-\u064a\u066e-\u06d3]/;
const decode = (text: string) => text.replace(/&#(x[0-9a-f]+|\d+);/gi, (_, code: string) => String.fromCodePoint(code[0].toLowerCase() === "x" ? parseInt(code.slice(1), 16) : parseInt(code, 10))).replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const encode = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
interface Token { source: string; translate: boolean }
/** A conservative text tokenizer: never passes HTML, SVG or private URLs to AI. */
export function printableTextTokens(html: string): Token[] {
  const chunks = html.split(/(<(?:[^>"']|"[^"]*"|'[^']*')*>)/g);
  const result: Token[] = [];
  const protectedTags: string[] = [];
  for (const chunk of chunks) {
    if (!chunk) continue;
    if (chunk.startsWith("<")) {
      const open = chunk.match(/^<\s*(script|style|svg|canvas|code|pre)\b/i);
      const close = chunk.match(/^<\s*\/\s*(script|style|svg|canvas|code|pre)\s*>/i);
      if (open && !/\/\s*>$/.test(chunk)) protectedTags.push(open[1].toLowerCase());
      result.push({ source: chunk, translate: false });
      if (close && protectedTags[protectedTags.length - 1] === close[1].toLowerCase()) protectedTags.pop();
    } else result.push({ source: chunk, translate: !protectedTags.length && ARABIC.test(decode(chunk)) });
  }
  return result;
}
export async function localizePrintHtml(html: string): Promise<string> {
  if (getDisplayLanguage() !== "en") return html;
  const tokens = printableTextTokens(html);
  const texts = tokens.filter(token => token.translate).map(token => decode(token.source));
  await ensureDisplayTexts(texts, 25000);
  if (getDisplayLanguage() !== "en") throw new Error("تغيرت اللغة أثناء تجهيز الطباعة؛ افتح الطباعة مجددًا.");
  if (texts.some(source => ARABIC.test(displayText(source)))) throw new Error("تعذر إكمال ترجمة بعض نصوص الطباعة. تحقق من خدمة الترجمة أو اختر العربية لطباعة الأصل.");
  let output = tokens.map(token => token.translate ? encode(displayText(decode(token.source))) : token.source).join("");
  output = output.replace(/<html\b([^>]*)>/i, (_, attrs: string) => `<html${attrs.replace(/\s(?:lang|dir)=(?:"[^"]*"|'[^']*')/gi, "")} lang="en" dir="ltr">`);
  output = output.replace(/<(svg|script|code|pre)\b[^>]*>[\s\S]*?<\/\1\s*>|direction\s*:\s*rtl|text-align\s*:\s*right/gi,
    (match, protectedTag: string | undefined) => protectedTag ? match : /^direction/i.test(match) ? "direction:ltr" : "text-align:left");
  return output;
}
