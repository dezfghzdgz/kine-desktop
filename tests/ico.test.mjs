// Ikona zástupců v barvě hráče: soubor .ico složený z PNG (src/shared/ico.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIco } from '../dist/esm/ico.js';

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const fakePng = (bytes) => new Uint8Array([...PNG_SIG, ...Array.from({ length: bytes }, (_, i) => i % 251)]);

test('ico: hlavička, položky a data sedí (256 px se píše jako 0)', () => {
  const images = [
    { size: 256, png: fakePng(1000) },
    { size: 48, png: fakePng(300) },
    { size: 16, png: fakePng(120) },
  ];
  const ico = buildIco(images);
  const view = new DataView(ico.buffer);
  assert.equal(view.getUint16(0, true), 0);
  assert.equal(view.getUint16(2, true), 1, 'typ 1 = ikona');
  assert.equal(view.getUint16(4, true), 3);
  let expectedOffset = 6 + 16 * 3;
  images.forEach((image, n) => {
    const at = 6 + 16 * n;
    assert.equal(ico[at], image.size === 256 ? 0 : image.size, 'šířka');
    assert.equal(ico[at + 1], image.size === 256 ? 0 : image.size, 'výška');
    assert.equal(view.getUint16(at + 4, true), 1, 'roviny');
    assert.equal(view.getUint16(at + 6, true), 32, 'hloubka');
    assert.equal(view.getUint32(at + 8, true), image.png.length, 'délka dat');
    const offset = view.getUint32(at + 12, true);
    assert.equal(offset, expectedOffset, 'data jdou za sebou');
    assert.deepEqual([...ico.subarray(offset, offset + 8)], PNG_SIG, 'na místě je PNG');
    assert.deepEqual([...ico.subarray(offset, offset + image.png.length)], [...image.png]);
    expectedOffset += image.png.length;
  });
  assert.equal(ico.length, expectedOffset);
});

test('ico: nesmyslné velikosti a prázdné obrázky se vynechají', () => {
  const ico = buildIco([{ size: 512, png: fakePng(10) }, { size: 32, png: new Uint8Array(0) }, { size: 32, png: fakePng(10) }]);
  assert.equal(new DataView(ico.buffer).getUint16(4, true), 1);
  assert.equal(ico[6], 32);
});
