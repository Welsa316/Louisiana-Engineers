import type { Page } from "@playwright/test";

/**
 * Lists text whose glyphs run past the edge of the nearest box that clips
 * it (any overflow other than visible). The box the browser reports for a
 * run of text stops short of a display face's descenders, so the ink is
 * measured from the font itself: canvas text metrics give how far the
 * glyphs reach past the font's own ascent and descent.
 *
 * Masked line reveals are the usual cause: each line sits in a mask one
 * line tall, and a tight line-height leaves no room for g, j, p and y.
 * Text that is moved (a reveal not yet played, or still playing) is
 * skipped; only text at rest is judged.
 */
export async function clippedText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const moving = (transform: string) => {
      if (transform === "none") return false;
      const t = new DOMMatrixReadOnly(transform);
      return Math.abs(t.m41) > 0.5 || Math.abs(t.m42) > 0.5;
    };
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return found;
    const range = document.createRange();
    const seen = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim() ?? "";
      const host = node.parentElement;
      if (!text || !host || host.closest("[hidden], script, style, svg, .sr-only")) continue;
      const style = getComputedStyle(host);
      if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") continue;
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      if (!rects.length) continue;
      ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const m = ctx.measureText(text);
      const inkBelow = m.actualBoundingBoxDescent - m.fontBoundingBoxDescent;
      const inkAbove = m.actualBoundingBoxAscent - m.fontBoundingBoxAscent;
      for (let up: HTMLElement | null = host; up && up !== document.documentElement; up = up.parentElement) {
        const s = getComputedStyle(up);
        // A line still sliding through its mask is meant to be cut off; judge it once it settles.
        if (moving(s.transform)) break;
        if (s.overflowX === "visible" && s.overflowY === "visible") continue;
        // A scrolling box moves its content rather than cutting it off.
        if (s.overflowY === "auto" || s.overflowY === "scroll") break;
        const box = up.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) break;
        for (const r of rects) {
          if (r.top >= box.bottom || r.bottom <= box.top) continue;
          const below = r.bottom + inkBelow - box.bottom;
          const above = box.top - (r.top - inkAbove);
          if (below <= 0.5 && above <= 0.5) continue;
          const key = `${text.slice(0, 40)}|${up.className}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const name = typeof up.className === "string" && up.className ? `.${up.className.trim().split(/\s+/).join(".")}` : "";
          found.push(`"${text.slice(0, 40)}" cut ${Math.max(below, above).toFixed(1)}px by ${up.tagName.toLowerCase()}${name}`);
        }
        break;
      }
    }
    return found;
  });
}
