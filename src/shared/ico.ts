/**
 * Soubor .ico z obrázků PNG (Windows Vista a novější čtou PNG uvnitř ICO přímo).
 * Na ikonu zástupců appky v barvě, kterou si hráč vybral (src/main/icon.ts). Čisté - má test.
 *
 * Tvar: hlavička (6 B: 0, typ 1, počet), za ní 16 B na každý obrázek (šířka, výška - 0
 * znamená 256 -, 0, 0, roviny 1, hloubka 32, délka dat, kde data začínají) a pak data.
 */
export function buildIco(images: { size: number; png: Uint8Array }[]): Uint8Array {
  const list = images.filter((i) => i.size >= 1 && i.size <= 256 && i.png.length > 0);
  const head = 6 + 16 * list.length;
  const out = new Uint8Array(head + list.reduce((sum, i) => sum + i.png.length, 0));
  const view = new DataView(out.buffer);
  view.setUint16(0, 0, true);
  view.setUint16(2, 1, true);
  view.setUint16(4, list.length, true);
  let offset = head;
  list.forEach((image, n) => {
    const at = 6 + 16 * n;
    out[at] = image.size === 256 ? 0 : image.size;
    out[at + 1] = image.size === 256 ? 0 : image.size;
    out[at + 2] = 0;
    out[at + 3] = 0;
    view.setUint16(at + 4, 1, true);
    view.setUint16(at + 6, 32, true);
    view.setUint32(at + 8, image.png.length, true);
    view.setUint32(at + 12, offset, true);
    out.set(image.png, offset);
    offset += image.png.length;
  });
  return out;
}
