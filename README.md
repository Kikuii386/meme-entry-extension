# Meme Entry — Chrome extension สำหรับ Dexscreener

## ติดตั้ง

1. ไปที่ **[หน้า Releases ล่าสุด](https://github.com/Kikuii386/meme-entry-extension/releases/latest)**
2. ใต้หัวข้อ **Assets** ดาวน์โหลดไฟล์ **`meme-entry-vX.Y.Z-ติดตั้งไฟล์นี้.zip`** (ไฟล์ที่ได้จะชื่อ `meme-entry-vX.Y.Z-install.zip`)

> [!CAUTION]
> # ⛔ อย่ากดปุ่ม "Source code (zip)" หรือ "Source code (tar.gz)"
> **สองไฟล์นั้นเป็นซอร์สโค้ดที่ยังไม่ได้ build — เอาไป Load unpacked ไม่ได้** ให้โหลดไฟล์ที่ชื่อลงท้ายว่า `ติดตั้งไฟล์นี้.zip` เท่านั้น

3. แตกไฟล์ zip → ได้โฟลเดอร์ **`meme-entry-extension`** (ย้ายไปไว้ที่ที่จะไม่ลบ เช่น Documents — Chrome อ่านจากโฟลเดอร์นี้ตลอด)
4. เปิด `chrome://extensions` → เปิด **Developer mode** (มุมขวาบน)
5. กด **Load unpacked** → เลือกโฟลเดอร์ **`meme-entry-extension`**
6. เปิดหน้า pair บน dexscreener.com เช่น `https://dexscreener.com/solana/<pairAddress>` → แผงจะขึ้นมุมขวาบน

**อัปเดตเป็นเวอร์ชันใหม่** — เลือกอย่างใดอย่างหนึ่ง:
- ลบตัวเก่าใน `chrome://extensions` แล้วติดตั้งตัวใหม่ตามขั้นบน (Watchlist และการตั้งค่าจะหาย)
- แตก zip ตัวใหม่ แล้วเอาไฟล์ไปแทนที่ไฟล์ในโฟลเดอร์ `meme-entry-extension` เดิม → กด ⟳ ที่การ์ด Meme Entry → รีเฟรชหน้า Dexscreener (Watchlist และการตั้งค่ายังอยู่)

ในไฟล์ zip มี `วิธีติดตั้ง.txt` เขียนขั้นตอนเดียวกันนี้ไว้ · repo นี้เป็น private — ต้องได้รับเชิญเข้า repo ก่อนถึงจะเห็นหน้า Releases

macOS: ถ้าไม่เห็นแจ้งเตือน ให้เปิดสิทธิ์แจ้งเตือนของ Google Chrome ใน System Settings → Notifications

## Meme Entry ทำอะไร

แผงลอยบนหน้า pair ของ Dexscreener ที่ทำ 4 อย่าง:

1. **เช็คความปลอดภัย** ของเหรียญ (liquidity, Liq/MC, ขายได้จริง, mint/freeze, LP, holder, RugCheck, Honeypot.is) — ไม่ผ่านข้อไหนขึ้น ❌ ทับทุกสัญญาณ
2. **หาจุดเข้าแบบ Pullback Ladder** จากแท่งที่ปิดแล้วล่าสุด → ❌ / ⏳ / 🟡 / ✅ พร้อมเหตุผล
3. **วางแผน SL / TP แบบบันได** (ขั้น 1 ที่ 1.5R สุทธิหลังหักต้นทุน → ย้าย SL ไปทุน, ขั้น 2 ที่ +30%, ที่เหลือ trailing ด้วย ATR, time stop) และบอกว่าถ้าโดน SL ขาดทุนกี่ % (= 1R) — แสดงเป็น % และ R เท่านั้น ไม่มีขนาดไม้
4. **Watchlist ≤ 50 เหรียญ** สแกนเบื้องหลัง + แจ้งเตือน และ **backtest** กลยุทธ์บนเหรียญที่เปิดดู เทียบกับ baseline รวมถึง random entry

ไม่ต่อ wallet ไม่ส่งคำสั่งซื้อขาย ไม่โหลดโค้ดจากภายนอก — ข้อมูลทั้งหมดอยู่ใน `chrome.storage.local` ของเครื่องคุณ

> ⚠️ ไม่ใช่คำแนะนำทางการเงิน เครื่องมือนี้คัดกรองตามกฎ ไม่รับประกันกำไร

## ใช้งาน

| ที่ | ทำอะไร |
|---|---|
| แผงบนหน้า pair | verdict, เงื่อนไขเข้า 4 ข้อ, แผน ladder, checklist ความปลอดภัย, ข้อมูลตลาด, ลิงก์ (RugCheck, GMGN, explorer, ค้นใน X) · ปุ่ม ⭐ เพิ่มเข้า watchlist · 🧪 backtest · เลือก TF · ⟳ โหลดใหม่ · — ย่อ |
| Popup → ⭐ Watchlist | วางหลาย CA/ลิงก์ทีเดียว, ตั้งราคาแจ้งเตือน ≥ / ≤ (เด้งครั้งเดียว), เปิด/ปิดแจ้ง setup, เลือก TF ต่อเหรียญ, สแกนตอนนี้, คัดลอกรายชื่อ CA |
| Popup → 🧪 Backtest | ผล backtest ล่าสุด |
| Popup → ⚙️ ตั้งค่า | ต้นทุนต่อขา, TF, พารามิเตอร์ทั้งหมดของ Pullback Ladder, latency ของ backtest |
| Popup → 🩺 วินิจฉัย | error ล่าสุด 100 รายการ (เก็บในเครื่องเท่านั้น) · ปุ่ม **คัดลอกข้อมูลวินิจฉัย** ไว้วางให้คนช่วยดู |

## กฎโดยย่อ

รายละเอียดเต็มอยู่ใน [SPEC.md](SPEC.md) และเหตุผลอยู่ใน [docs/research-report.md](docs/research-report.md)

- **เลือก pool**: pool ที่เปิดดูอยู่ หรือ pool ที่มีการเทรด 24h มากสุดในกลุ่มที่ liquidity ≥ $1K (ไม่เลือกตาม liquidity สูงสุด — pool ปลอมมี)
- **อายุ pool < 2 ชม.** → ⏳ เสมอ ไม่ดึงกราฟ
- **TF อัตโนมัติ**: 2–24 ชม. → 5m · 1–7 วัน → 15m · > 7 วัน → 1h
- **เข้าเมื่อครบ 4 ข้อ**: EMA9 > EMA20 และปิดเหนือ EMA20 · low 3 แท่งล่าสุดแตะโซน EMA20/VWAP แล้วยืนได้ · ย่อด้วย volume ต่ำกว่าค่าเฉลี่ย 20 แท่ง · แท่งปิดเขียว
- **รอก่อน** ถ้า RSI > 80, เขียวติด ≥ 3 แท่งรวม > 20%, ห่าง EMA20 > 15%, ราคาขึ้นแต่ volume หาย, ไส้บนยาว, อยู่ใต้ EMA20 และ VWAP, +500% ใน 24 ชม., Buy/Sell 1h < 0.8

## ความเสถียร (SPEC §9)

- **ข้อมูลไม่ครบ = ไม่มีทางได้ ✅** — ส่วนไหนโหลดไม่ได้หรือรูปแบบผิดขึ้น ❔ และแผงบอกในกล่อง "❔ ข้อมูลที่ขาด" · ท้ายแผงบอกอายุข้อมูลแต่ละแหล่ง
- ตรวจรูปแบบ response ทุก API · timeout 15 วิ · retry 5xx/network สูงสุด 3 ครั้ง · 429 พักคิวของ API นั้น
- service worker ถูก kill กลางคันก็ทำต่อได้ (state อยู่ใน storage, handler รันซ้ำได้) · storage มี schema version + migration
- ถ้ามีอะไรแปลก: popup → 🩺 วินิจฉัย → คัดลอกข้อมูลวินิจฉัย

## ข้อจำกัดที่ควรรู้

- เช็ค mint / freeze / LP กันได้ราว 1 ใน 4 ของ rug บน Solana — ~76% เป็น pump-and-dump ที่ผ่านเช็คพวกนี้
- เกณฑ์ holder ดูทีละกระเป๋า แตกหลายกระเป๋าในเครือเดียวกันหลบได้
- pool แบบ concentrated (Orca / DLMM / CLMM / DAMM) ไม่มี LP token → แสดง ❔ และเจ้าของ position ถอน liquidity ได้
- EVM ตรวจ LP ไม่ได้ (❔) จึงไม่มีทางได้ ✅ — ได้อย่างดีที่สุด 🟡
- Backtest ใช้ได้แค่เหรียญที่เปิดดู (ยังไม่ตาย → **survivorship bias**) และ 300 แท่งจาก GeckoTerminal ไม่พอสำหรับข้อสรุปทางสถิติ · ใช้ต้นทุนคงที่ % ต่อขา ยังไม่รวม slippage ตามขนาดไม้
- GeckoTerminal แบบไม่มี key ได้ ~10 ครั้ง/นาที → watchlist เช็คกราฟวนทีละเหรียญ (ดูจำนวนนาทีต่อรอบใน popup) · แจ้งเตือนทำงานเมื่อ Chrome เปิดอยู่

## พัฒนา

ต้องมี Node.js 20+ — build จากซอร์สแล้ว Load unpacked โฟลเดอร์ `dist/`:

```bash
npm ci
npm run build        # ได้โฟลเดอร์ dist/ · แก้โค้ดแล้ว build ใหม่ → กด ⟳ ที่การ์ด extension แล้วรีเฟรชหน้า Dexscreener
npm run check        # lint + typecheck + test + build — ต้องผ่านก่อน commit ทุกครั้ง
npm test             # vitest (unit + fixture จาก response จริงใน tests/fixtures/)
npm run lint         # ESLint: ห้าม floating promise / eval / innerHTML / เรียกเครือข่ายนอก http.ts
npm run check:live   # เรียก API จริง เช็คว่ารูปแบบ response ยังตรง schema (รันเองเป็นครั้งคราว)
npm run zip          # build + แพ็กไฟล์ติดตั้ง → artifacts/meme-entry-vX.Y.Z-install.zip (+ SHA256SUMS)
npm run watch        # build ใหม่อัตโนมัติเมื่อแก้ src/ (static/ คัดลอกครั้งเดียวตอนเริ่ม)
npm run icons        # สร้างไอคอนใน static/icons/ ใหม่
```

### ออกเวอร์ชัน

1. เพิ่มหัวข้อ `## [x.y.z] — วันที่` ใน [CHANGELOG.md](CHANGELOG.md) แล้ว commit
2. `npm run release -- x.y.z` → bump เวอร์ชัน (package.json / lockfile / manifest), รัน `npm run check` + `npm run zip`, commit และสร้าง tag `vx.y.z` (ลองก่อนได้ด้วย `--dry-run`)
3. `git push && git push origin vx.y.z` → GitHub Actions ([.github/workflows/release.yml](.github/workflows/release.yml)) รัน typecheck + lint + test + build + zip แล้วสร้าง GitHub Release แนบ `meme-entry-vx.y.z-install.zip` (แสดงชื่อเป็น `…-ติดตั้งไฟล์นี้.zip`) กับ `SHA256SUMS` พร้อมคำอธิบายจาก CHANGELOG ของเวอร์ชันนั้น

ย้อนกลับเวอร์ชัน: ดาวน์โหลด zip ของเวอร์ชันเก่าจาก [หน้า Releases](https://github.com/Kikuii386/meme-entry-extension/releases) แล้วติดตั้งทับ

```
src/
  core/        logic ล้วน ไม่แตะ DOM/chrome — indicators, safety, strategy, plan, decide, backtest, settings,
               validate + schemas (ตรวจ response), candles (sanitize แท่งเทียน)
  background/  service worker: http (timeout/retry) + คิว rate limit ต่อ host + cache, storage (schema/migration/quota),
               errlog, watchlist scan (chrome.alarms), notifications
  content/     แผงบนหน้า Dexscreener (Shadow DOM) — ตรวจ URL ของ SPA ทุก 0.8 วิ
  popup/       watchlist / backtest / ตั้งค่า / วินิจฉัย
  shared/      message types, DOM helper (ใส่ข้อความด้วย textContent เท่านั้น), ตัว render backtest
static/        manifest.json, popup.html/css, icons, _locales
scripts/       build, zip, release, live-check, icons (ไฟล์ .ts รันผ่าน scripts/run-ts.mjs)
.github/       workflow ออก GitHub Release เมื่อ push tag v*
tests/         vitest + fixtures
```

- API ทั้งหมดเรียกจาก background ผ่านคิวกลาง: Dexscreener 210ms, GeckoTerminal 6.5 วิ (HTTP 429 → พัก 60 วิ), RugCheck / Honeypot.is 1 วิ · คำขอจากหน้าที่เปิดอยู่แซงคิวสแกน watchlist
- ทุก string จาก API ใส่ลง DOM ด้วย `textContent` และลิงก์รับเฉพาะ `http(s)` (มี test ยืนยันว่าชื่อเหรียญที่เป็น HTML ไม่ถูก render)
- `host_permissions` มีแค่ 5 โดเมนตามสเปก

## v0.2 (ยังไม่ทำ)

- รวมกลุ่มกระเป๋าที่เชื่อมกันก่อนคิด holder concentration · เช็คว่าใครถือ position ของ concentrated pool
- Backtest นอก extension บน universe ที่รวมเหรียญที่ตายแล้ว + walk-forward + Deflated Sharpe / PBO
- ข้อมูลแท่งเทียนภายในของ Dexscreener (รอคำตอบ — ดู SPEC §11)
