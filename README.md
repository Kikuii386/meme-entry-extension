# Meme Entry — Chrome extension สำหรับ Dexscreener

แผงลอยบนหน้า pair ของ Dexscreener ที่ทำ 4 อย่าง:

1. **เช็คความปลอดภัย** ของเหรียญ (liquidity, Liq/MC, ขายได้จริง, mint/freeze, LP, holder, RugCheck, Honeypot.is) — ไม่ผ่านข้อไหนขึ้น ❌ ทับทุกสัญญาณ
2. **หาจุดเข้าแบบ Pullback Ladder** จากแท่งที่ปิดแล้วล่าสุด → ❌ / ⏳ / 🟡 / ✅ พร้อมเหตุผล
3. **วางแผน SL / TP แบบบันได** (ขั้น 1 ที่ 1.5R สุทธิหลังหักต้นทุน → ย้าย SL ไปทุน, ขั้น 2 ที่ +30%, ที่เหลือ trailing ด้วย ATR, time stop) และบอกว่าถ้าโดน SL ขาดทุนกี่ % (= 1R) — แสดงเป็น % และ R เท่านั้น ไม่มีขนาดไม้
4. **Watchlist ≤ 50 เหรียญ** สแกนเบื้องหลัง + แจ้งเตือน และ **backtest** กลยุทธ์บนเหรียญที่เปิดดู เทียบกับ baseline รวมถึง random entry

ไม่ต่อ wallet ไม่ส่งคำสั่งซื้อขาย ไม่โหลดโค้ดจากภายนอก — ข้อมูลทั้งหมดอยู่ใน `chrome.storage.local` ของเครื่องคุณ

> ⚠️ ไม่ใช่คำแนะนำทางการเงิน เครื่องมือนี้คัดกรองตามกฎ ไม่รับประกันกำไร

## ติดตั้ง (โหมดนักพัฒนา)

ต้องมี Node.js 20+

```bash
npm ci
npm run build          # ได้โฟลเดอร์ dist/
```

1. เปิด `chrome://extensions` → เปิด **Developer mode**
2. กด **Load unpacked** → เลือกโฟลเดอร์ `dist/`
3. เปิดหน้า pair เช่น `https://dexscreener.com/solana/<pairAddress>` → แผงจะขึ้นมุมขวาบน

ถ้าแก้โค้ดแล้ว build ใหม่ ให้กด ⟳ ที่การ์ด extension ใน `chrome://extensions` แล้วรีเฟรชหน้า Dexscreener

macOS: ถ้าไม่เห็นแจ้งเตือน ให้เปิดสิทธิ์แจ้งเตือนของ Google Chrome ใน System Settings → Notifications

## ใช้งาน

| ที่ | ทำอะไร |
|---|---|
| แผงบนหน้า pair | verdict, เงื่อนไขเข้า 4 ข้อ, แผน ladder, checklist ความปลอดภัย, ข้อมูลตลาด, ลิงก์ (RugCheck, GMGN, explorer, ค้นใน X) · ปุ่ม ⭐ เพิ่มเข้า watchlist · 🧪 backtest · เลือก TF · ⟳ โหลดใหม่ · — ย่อ |
| Popup → ⭐ Watchlist | วางหลาย CA/ลิงก์ทีเดียว, ตั้งราคาแจ้งเตือน ≥ / ≤ (เด้งครั้งเดียว), เปิด/ปิดแจ้ง setup, เลือก TF ต่อเหรียญ, สแกนตอนนี้, คัดลอกรายชื่อ CA |
| Popup → 🧪 Backtest | ผล backtest ล่าสุด |
| Popup → ⚙️ ตั้งค่า | ต้นทุนต่อขา, TF, พารามิเตอร์ทั้งหมดของ Pullback Ladder, latency ของ backtest |

## กฎโดยย่อ

รายละเอียดเต็มอยู่ใน [SPEC.md](SPEC.md) และเหตุผลอยู่ใน [docs/research-report.md](docs/research-report.md)

- **เลือก pool**: pool ที่เปิดดูอยู่ หรือ pool ที่มีการเทรด 24h มากสุดในกลุ่มที่ liquidity ≥ $1K (ไม่เลือกตาม liquidity สูงสุด — pool ปลอมมี)
- **อายุ pool < 2 ชม.** → ⏳ เสมอ ไม่ดึงกราฟ
- **TF อัตโนมัติ**: 2–24 ชม. → 5m · 1–7 วัน → 15m · > 7 วัน → 1h
- **เข้าเมื่อครบ 4 ข้อ**: EMA9 > EMA20 และปิดเหนือ EMA20 · low 3 แท่งล่าสุดแตะโซน EMA20/VWAP แล้วยืนได้ · ย่อด้วย volume ต่ำกว่าค่าเฉลี่ย 20 แท่ง · แท่งปิดเขียว
- **รอก่อน** ถ้า RSI > 80, เขียวติด ≥ 3 แท่งรวม > 20%, ห่าง EMA20 > 15%, ราคาขึ้นแต่ volume หาย, ไส้บนยาว, อยู่ใต้ EMA20 และ VWAP, +500% ใน 24 ชม., Buy/Sell 1h < 0.8

## ข้อจำกัดที่ควรรู้

- เช็ค mint / freeze / LP กันได้ราว 1 ใน 4 ของ rug บน Solana — ~76% เป็น pump-and-dump ที่ผ่านเช็คพวกนี้
- เกณฑ์ holder ดูทีละกระเป๋า แตกหลายกระเป๋าในเครือเดียวกันหลบได้
- pool แบบ concentrated (Orca / DLMM / CLMM / DAMM) ไม่มี LP token → แสดง ❔ และเจ้าของ position ถอน liquidity ได้
- EVM ตรวจ LP ไม่ได้ (❔) จึงไม่มีทางได้ ✅ — ได้อย่างดีที่สุด 🟡
- Backtest ใช้ได้แค่เหรียญที่เปิดดู (ยังไม่ตาย → **survivorship bias**) และ 300 แท่งจาก GeckoTerminal ไม่พอสำหรับข้อสรุปทางสถิติ · ใช้ต้นทุนคงที่ % ต่อขา ยังไม่รวม slippage ตามขนาดไม้
- GeckoTerminal แบบไม่มี key ได้ ~10 ครั้ง/นาที → watchlist เช็คกราฟวนทีละเหรียญ (ดูจำนวนนาทีต่อรอบใน popup) · แจ้งเตือนทำงานเมื่อ Chrome เปิดอยู่

## พัฒนา

```bash
npm test             # vitest (unit + fixture จาก response จริงใน tests/fixtures/)
npm run typecheck
npm run watch        # build ใหม่อัตโนมัติเมื่อแก้ src/ (static/ คัดลอกครั้งเดียวตอนเริ่ม)
npm run zip          # build แล้วแพ็ก dist/ เป็น meme-entry-extension.zip
npm run icons        # สร้างไอคอนใน static/icons/ ใหม่
```

```
src/
  core/        logic ล้วน ไม่แตะ DOM/chrome — indicators, safety, strategy, plan, decide, backtest, settings
  background/  service worker: API client + คิว rate limit ต่อ host + cache, watchlist scan (chrome.alarms), notifications
  content/     แผงบนหน้า Dexscreener (Shadow DOM) — ตรวจ URL ของ SPA ทุก 0.8 วิ
  popup/       watchlist / backtest / ตั้งค่า
  shared/      message types, DOM helper (ใส่ข้อความด้วย textContent เท่านั้น), ตัว render backtest
static/        manifest.json, popup.html/css, icons, _locales
tests/         vitest + fixtures
```

- API ทั้งหมดเรียกจาก background ผ่านคิวกลาง: Dexscreener 210ms, GeckoTerminal 6.5 วิ (HTTP 429 → พัก 60 วิ), RugCheck / Honeypot.is 1 วิ · คำขอจากหน้าที่เปิดอยู่แซงคิวสแกน watchlist
- ทุก string จาก API ใส่ลง DOM ด้วย `textContent` และลิงก์รับเฉพาะ `http(s)` (มี test ยืนยันว่าชื่อเหรียญที่เป็น HTML ไม่ถูก render)
- `host_permissions` มีแค่ 5 โดเมนตามสเปก

## v0.2 (ยังไม่ทำ)

- รวมกลุ่มกระเป๋าที่เชื่อมกันก่อนคิด holder concentration · เช็คว่าใครถือ position ของ concentrated pool
- Backtest นอก extension บน universe ที่รวมเหรียญที่ตายแล้ว + walk-forward + Deflated Sharpe / PBO
- ข้อมูลแท่งเทียนภายในของ Dexscreener (รอคำตอบ — ดู SPEC §10)
