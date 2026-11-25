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
6. เปิดหน้า pair บน dexscreener.com เช่น `https://dexscreener.com/solana/<pairAddress>` → ตารางเล็กจะขึ้นที่มุมขวาบน**ในกราฟ** (คลิกเพื่อดูรายละเอียด)

**อัปเดตเป็นเวอร์ชันใหม่** — เลือกอย่างใดอย่างหนึ่ง:
- ลบตัวเก่าใน `chrome://extensions` แล้วติดตั้งตัวใหม่ตามขั้นบน (Watchlist และการตั้งค่าจะหาย)
- แตก zip ตัวใหม่ แล้วเอาไฟล์ไปแทนที่ไฟล์ในโฟลเดอร์ `meme-entry-extension` เดิม → กด ⟳ ที่การ์ด Meme Entry → รีเฟรชหน้า Dexscreener (Watchlist และการตั้งค่ายังอยู่)

ในไฟล์ zip มี `วิธีติดตั้ง.txt` เขียนขั้นตอนเดียวกันนี้ไว้ · repo นี้เป็น private — ต้องได้รับเชิญเข้า repo ก่อนถึงจะเห็นหน้า Releases

macOS: ถ้าไม่เห็นแจ้งเตือน ให้เปิดสิทธิ์แจ้งเตือนของ Google Chrome ใน System Settings → Notifications

## Meme Entry ทำอะไร

ตารางเล็กที่มุมกราฟบนหน้า pair ของ Dexscreener (หน้าตาแบบ indicator ของ TradingView) + เส้น Entry / Stop / เป้าบนกราฟ ที่ทำ 4 อย่าง:

1. **เช็คความปลอดภัย** ของเหรียญ (liquidity, Liq/MC, ขายได้จริง, mint/freeze, LP, holder, RugCheck, Honeypot.is) — ไม่ผ่านข้อไหนขึ้น ❌ ทับทุกสัญญาณ
2. **หาจุดเข้าแบบ Pullback Ladder** จากแท่งที่ปิดแล้วล่าสุด → `Entry` / `Wait` / `No trade` / `Incomplete data` พร้อมเหตุผลสั้นๆ (`RSI 84`, `Mint open`, `Below VWAP` …)
3. **วางแผน SL / TP แบบบันได 9 ท่อน** (T1 20% ที่ 1.5R สุทธิหลังหักต้นทุน → ย้าย SL ไปทุน, T2–T8 ท่อนละ 10% ถึง 25R, trailing ด้วย ATR, moonbag 10%, time stop) และบอกว่าถ้าโดน SL ขาดทุนกี่ % (= 1R) — แสดงเป็น % และ R เท่านั้น ไม่มีขนาดไม้
4. **Watchlist ≤ 50 เหรียญ** สแกนเบื้องหลัง + แจ้งเตือน และ **backtest** กลยุทธ์บนเหรียญที่เปิดดู เทียบกับ baseline รวมถึง random entry

ไม่ต่อ wallet ไม่ส่งคำสั่งซื้อขาย ไม่โหลดโค้ดจากภายนอก — ข้อมูลทั้งหมดอยู่ใน `chrome.storage.local` ของเครื่องคุณ

> ⚠️ ไม่ใช่คำแนะนำทางการเงิน เครื่องมือนี้คัดกรองตามกฎ ไม่รับประกันกำไร

## ใช้งาน

| ที่ | ทำอะไร |
|---|---|
| ตารางมุมกราฟ (หน้า pair) | ผลตัดสิน + ราคาที่ต้องใช้ไม่เกิน 6 แถว · **คลิก** (หรือ Enter) เพื่อขยาย: แผนครบทุกขั้น, เงื่อนไขเข้า, checklist ความปลอดภัยทั้งหมด, อายุข้อมูล, ปุ่ม `Add to watchlist` · `Run backtest` · เลือก TF · Escape เพื่อย่อ |
| เส้นบนกราฟ | ตอนสถานะ `Entry`: ลูกศรที่แท่งสัญญาณ + เส้น Entry / Stop / T1–T8 ตาม `Targets drawn` · ตอน `Wait`: เส้น `Watch` · เปิดได้: จุดเข้า/ออกของ backtest (ล็อกไว้ ไม่บันทึกลง layout · เปลี่ยน symbol / TF แล้วลบเอง · ไม่แตะเส้นที่คุณวาด) |
| ป้ายมุมขวาล่าง | ขึ้นแทนตารางเมื่อหากราฟไม่เจอ กราฟเล็กเกิน หรือเลื่อนกราฟออกจอ |
| Popup → ⚙️ ตั้งค่า → บนกราฟ | `Draw on chart` เปิด/ปิด · `Targets drawn` (T1 / T1–T3 / ทั้งหมด) · ความทึบของตาราง · `Past trades on chart` |
| Popup → ⭐ Watchlist | วางหลาย CA/ลิงก์ทีเดียว, ตั้งราคาแจ้งเตือน ≥ / ≤ (เด้งครั้งเดียว), เปิด/ปิดแจ้ง setup, เลือก TF ต่อเหรียญ, สแกนตอนนี้, คัดลอกรายชื่อ CA |
| Popup → 🧪 Backtest | ผล backtest ล่าสุด |
| Popup → ⚙️ ตั้งค่า | ต้นทุนต่อขา, TF, พารามิเตอร์ทั้งหมดของ Pullback Ladder, latency ของ backtest · เกี่ยวกับ (แหล่งข้อมูล, ข้อจำกัดของเช็คความปลอดภัย) |
| Popup → 🩺 วินิจฉัย | error ล่าสุด 100 รายการ (เก็บในเครื่องเท่านั้น) · ปุ่ม **คัดลอกข้อมูลวินิจฉัย** ไว้วางให้คนช่วยดู |

## เงื่อนไขเข้าออก (ค่าเริ่มต้นปัจจุบัน v0.2.0)

ทุกค่าในหัวข้อนี้เป็นค่าเริ่มต้นสำหรับทดสอบ ปรับได้ใน Popup → ⚙️ ตั้งค่า รายละเอียดเต็มอยู่ใน [SPEC.md](SPEC.md) และเหตุผลอยู่ใน [docs/research-report.md](docs/research-report.md) · โค้ดที่ใช้จริง: `src/core/strategy.ts` (เข้า), `src/core/plan.ts` (ออก), `src/core/safety.ts` (ความปลอดภัย), `src/core/decide.ts` (ผลตัดสิน)

### 1. ก่อนดูกราฟ

| ขั้น | กฎ |
|---|---|
| เลือก pool | pool ที่เปิดดูอยู่ ถ้าไม่ระบุ ใช้ pool ที่มีการเทรด 24 ชม. มากที่สุดในกลุ่มที่ liquidity ≥ $1K (ไม่เลือกตาม liquidity สูงสุด เพราะมี pool ปลอม) |
| อายุ pool | ต่ำกว่า 2 ชม. หรือไม่ทราบอายุ → ⏳ เสมอ ไม่ให้สัญญาณ |
| Timeframe อัตโนมัติ | 2–24 ชม. → 5m · 1–7 วัน → 15m · เกิน 7 วัน → 1h |
| ข้อมูลกราฟ | ต้องมี ≥ 30 แท่ง และแท่งล่าสุดไม่เก่ากว่า max(4 × TF, 30 นาที) ไม่งั้น ⏳ |

### 2. ความปลอดภัย (ข้อไหน ❌ = ไม่เข้า ทับทุกสัญญาณ)

| ข้อ | ❌ ไม่ผ่าน | ⚠️ เตือน |
|---|---|---|
| Liquidity ของ pool | < $5K | — |
| Liquidity รวม / Market cap | < 5% | < 10% (MC > $50M ลดเป็น ⚠️) |
| ขายได้จริง | 24 ชม. ซื้อ > 30 ครั้งแต่ขาย 0 | ขาย < 5% ของจำนวนซื้อ |
| โซเชียล | — | ไม่มีลิงก์ |
| Mint / Freeze authority (Solana) | ยังเปิด | — |
| LP ล็อก/เผา (Solana, pool แบบ AMM ปกติ) | < 50% | < 90% · pool แบบ concentrated (Orca/DLMM/CLMM/DAMM) = ❔ |
| กระเป๋าใหญ่สุด ไม่นับ pool | > 5% | เหรียญอายุ > 30 วันลดเป็น ⚠️ |
| Top 10 รวม | > 30% | > 20% |
| RugCheck | ความเสี่ยงระดับ danger / rugged | ระดับ warn / มี insider |
| Honeypot.is (ETH/BSC/Base) | honeypot หรือภาษีขาย > 10% | ภาษีขาย > 5% · LP = ❔ |

❔ (ข้อมูลไม่ครบ / ตรวจไม่ได้) นับเป็นคำเตือน — เหรียญที่มี ⚠️ หรือ ❔ ได้สูงสุด 🟡 ไม่มีทางได้ ✅

บนกราฟแสดงเป็น: ❌ → `No trade` · ⏳ → `Wait` (หรือ `Incomplete data` ถ้าเป็นเพราะข้อมูลขาด) · 🟡 ที่มี ❔ → `Incomplete data` (ไม่แสดง Entry เมื่อข้อมูลไม่ครบ) · 🟡 ที่มีแค่ ⚠️ → `Entry` + `Safety  N warnings` · ✅ → `Entry` + `Safety  Passed`

### 3. จุดเข้า: Pullback ที่ EMA20/VWAP

ตัดสินจาก**แท่งที่ปิดแล้วล่าสุด** (แท่งสุดท้ายยังไม่ปิด) ต้องครบทั้ง 4 ข้อ:

1. **เทรนด์ขึ้น** — EMA9 > EMA20 และราคาปิดเหนือ EMA20
2. **ย่อแตะโซน** — low ต่ำสุดของ 3 แท่งล่าสุด ≤ max(EMA20, VWAP) + 1.5% และราคาปิด ≥ min(EMA20, VWAP)
3. **ย่อด้วย volume ต่ำ** — volume เฉลี่ย 3 แท่งก่อนหน้า < volume เฉลี่ย 20 แท่ง
4. **แท่งปิดเขียว** — close > open

Indicator: EMA 9, EMA 20, RSI 14, ATR 14, VWAP สะสมตั้งแต่แท่งแรกที่โหลด

**รอก่อน (⏳)** ถ้ามีข้อใดข้อหนึ่ง แม้เงื่อนไขเข้าจะครบ:

| สัญญาณให้รอ | เกณฑ์ |
|---|---|
| ร้อนเกิน | RSI 14 > 80 |
| ไล่ราคา | แท่งเขียวติดกัน ≥ 3 แท่ง รวม > +20% |
| ยืดเกิน | ราคาห่างเหนือ EMA20 > 15% |
| volume หาย | ราคาขึ้นแต่ volume 3 แท่งล่าสุด < 60% ของช่วงก่อนหน้า |
| แรงขายรอ | ไส้บนยาว (> 2 เท่าของตัวแท่ง และ > 3% ของราคา) ≥ 2 ใน 3 แท่งล่าสุด |
| ขาลง | ราคาอยู่ใต้ทั้ง EMA20 และ VWAP |
| ขึ้นมาแล้ว | +500% ใน 24 ชม. |
| แรงขายมากกว่า | Buy/Sell 1 ชม. < 0.8 (เมื่อมี ≥ 20 รายการ) |

### 4. จุดออก: Ladder 9 ท่อนแบบ R

ต้นทุนต่อขาเริ่มต้น **1.5%** (ค่าธรรมเนียม Pump.fun 1.25% + slippage) → ต้นทุนไปกลับ **3%** · **R** = ระยะ SL + ต้นทุนไปกลับ (= ขาดทุนจริงถ้าโดน SL) · เป้าทุกท่อนวัดเป็น**กำไรสุทธิหลังหักต้นทุน**: ราคาเป้า = ราคาเข้า × (1 + ต้นทุนไปกลับ + r × R)

| ส่วน | กฎ | ขาย |
|---|---|---|
| **SL แรก** | ต่ำกว่าระหว่าง `low ของจุดย่อ × 0.99` กับ `ราคาเข้า − 1.5 × ATR` (ถ้าคำนวณไม่ได้ ใช้ −15%) · ถ้าห่างเกิน 30% แสดงคำเตือน แต่ไม่ขยับ SL | ทั้งหมด (รวม moonbag) |
| **T1** | 1.5R → แล้วย้าย SL ของทุกท่อนที่เหลือไปที่ `ราคาเข้า × (1 + ต้นทุนไปกลับ)` ไม้นี้จะไม่ขาดทุนแล้ว | 20% |
| **T2 … T8** | 2.5R · 4R · 6R · 9R · 12R · 18R · 25R (แท่งเดียวผ่านหลายเป้าได้) | ท่อนละ 10% |
| **stop ท่อน 2–8 หลัง T1** | `max(ทุน + ต้นทุน, ราคาปิดสูงสุด − k × ATR)` · k = 3 และลดเป็น 2 เมื่อ RSI(14) > 85 · โดนแล้วขายทุกท่อนที่เหลือ **ยกเว้น moonbag** | ที่เหลือ |
| **Moonbag** | stop = −50% จากราคาปิดสูงสุด ไม่มีเพดาน | 10% |
| **Time stop** | ยังไม่ถึง T1 ภายใน 24 ชม. (แปลงเป็นจำนวนแท่งตาม TF) → ออก | ทั้งหมด |

**ตัวอย่าง:** SL ห่าง −2.9% → R = 2.9% + 3% = 5.9% → T1 = 3% + 1.5 × 5.9% = **+11.9%** → SL หลัง T1 = **+3%** (ทุน + ต้นทุน) → T2 = 3% + 2.5 × 5.9% = +17.8% → T3 = +26.6% … T8 = 3% + 25 × 5.9% = +150.5% · moonbag ถือต่อจนราคาย่อ 50% จากจุดสูงสุด

แก้ R และ % ของแต่ละท่อน + % moonbag ได้ใน Popup → ⚙️ ตั้งค่า (บันทึกได้เมื่อรวม = 100% และ R เพิ่มขึ้นทีละท่อน)

บนกราฟ: ตาราง `T1` + `Next` (เป้า 3 ท่อนถัดไป) · ส่วนที่กาง: T1–T8 + stop หลัง T1 + trail stop + moonbag stop · เส้นวาดตาม `Targets drawn` (T1 / T1–T3 / ทั้งหมด) · ตอน `Wait` วาดเส้น `Watch EMA20/VWAP` เมื่อราคาอยู่เหนือโซน

### 5. Backtest จำลองแบบนี้

- สัญญาณที่แท่งปิด → เข้าที่ราคาเปิดของแท่งถัดไป (+ latency ที่ตั้งได้)
- แท่งเดียวแตะทั้ง stop และเป้า → นับเป็นโดน stop ก่อน (กรณีแย่สุด) · stop ที่ขยับขึ้น (ทุน / trail / moonbag) มีผลตั้งแต่แท่งถัดไป
- ราคาเปิด gap ทะลุ stop → ขายที่ราคาเปิด ไม่ใช่ราคา stop
- ต้นทุนคงที่ % ต่อขา ไม่รวม slippage ตามขนาดไม้ · ถือได้ทีละไม้
- เทียบ **Ladder 9 ท่อน** vs **Ladder 3 ขั้นแบบเดิม** (⅓ ที่ 1.5R, ⅓ ที่ +30%, trail 3 ATR) vs **TP ตายตัว 1.5R/3R** vs **Random entry** 200 รอบ (seed คงที่) + Breakout · **ต่ำกว่า 30 ไม้ = สรุปไม่ได้** · วัดผลจากกำไรเฉลี่ยต่อไม้หลังหักต้นทุน ไม่ใช่ win rate
- เปิด **Past trades on chart** (ตั้งค่า → บนกราฟ, ค่าเริ่มต้นปิด) เพื่อดูจุดเข้า/ออกของ 20 เทรดล่าสุดบนกราฟ (เฉพาะเมื่อ TF ของกราฟตรงกับ backtest)

## ความเสถียร (SPEC §9)

- **ข้อมูลไม่ครบ = ไม่มีทางขึ้น Entry** — ส่วนไหนโหลดไม่ได้หรือรูปแบบผิด ตารางขึ้น `Incomplete data` + ชื่อแหล่งที่ขาด · ส่วนขยายบอกอายุข้อมูลแต่ละแหล่งและว่าแท่งเทียนมาจากกราฟหรือ GeckoTerminal
- **แท่งเทียนจากกราฟ:** ตอนอยู่หน้าเหรียญใช้แท่งของกราฟเอง (`exportData`) หลังเทียบหน่วยกับราคาจาก API (กราฟ Dexscreener เริ่มต้นเป็น Market Cap) — เทียบไม่ได้ หรือ TF ไม่เข้ากัน → ใช้ GeckoTerminal
- selector ของหน้าเว็บอยู่ไฟล์เดียว (`src/content/anchors.ts`) · Dexscreener เปลี่ยนหน้าเว็บ → UI อาจย้าย/หาย (ขึ้นป้ายแทน) แต่ผลเช็คความปลอดภัยไม่เปลี่ยน · `npm run check:anchors` เช็คก่อนออกทุกเวอร์ชัน
- ตรวจรูปแบบ response ทุก API · timeout 15 วิ · retry 5xx/network สูงสุด 3 ครั้ง · 429 พักคิวของ API นั้น
- service worker ถูก kill กลางคันก็ทำต่อได้ (state อยู่ใน storage, handler รันซ้ำได้) · storage มี schema version + migration
- ถ้ามีอะไรแปลก: popup → 🩺 วินิจฉัย → คัดลอกข้อมูลวินิจฉัย

## ข้อจำกัดที่ควรรู้

- เช็ค mint / freeze / LP กันได้ราว 1 ใน 4 ของ rug บน Solana — ~76% เป็น pump-and-dump ที่ผ่านเช็คพวกนี้
- เกณฑ์ holder ดูทีละกระเป๋า แตกหลายกระเป๋าในเครือเดียวกันหลบได้
- pool แบบ concentrated (Orca / DLMM / CLMM / DAMM) ไม่มี LP token → ❔ (`LP lock`) และเจ้าของ position ถอน liquidity ได้
- EVM และ pool แบบ concentrated ตรวจ LP ไม่ได้ (❔) → บนกราฟได้อย่างดีที่สุด `Incomplete data  LP lock` ไม่มีทางขึ้น `Entry` (แผนยังดูได้ในส่วนขยาย)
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
npm run check:anchors              # เปิดหน้า Dexscreener จริงใน Chrome (Playwright) รายงาน anchor ที่เจอ — รันก่อนทุก release
npm run check:anchors -- --extension  # + โหลด dist/ เช็คว่า page script และตารางขึ้น (build ก่อน)
npm run zip          # build + แพ็กไฟล์ติดตั้ง → artifacts/meme-entry-vX.Y.Z-install.zip (+ SHA256SUMS)
npm run watch        # build ใหม่อัตโนมัติเมื่อแก้ src/ (static/ คัดลอกครั้งเดียวตอนเริ่ม)
npm run icons        # สร้างไอคอนใน static/icons/ ใหม่
```

### ออกเวอร์ชัน

1. `npm run build && npm run check:anchors -- --extension` ต้องผ่าน แล้วเพิ่มหัวข้อ `## [x.y.z] — วันที่` ใน [CHANGELOG.md](CHANGELOG.md) แล้ว commit
2. `npm run release -- x.y.z` → bump เวอร์ชัน (package.json / lockfile / manifest), รัน `npm run check` + `npm run zip`, commit และสร้าง tag `vx.y.z` (ลองก่อนได้ด้วย `--dry-run`)
3. `git push && git push origin vx.y.z` → GitHub Actions ([.github/workflows/release.yml](.github/workflows/release.yml)) รัน typecheck + lint + test + build + zip แล้วสร้าง GitHub Release แนบ `meme-entry-vx.y.z-install.zip` (แสดงชื่อเป็น `…-ติดตั้งไฟล์นี้.zip`) กับ `SHA256SUMS` พร้อมคำอธิบายจาก CHANGELOG ของเวอร์ชันนั้น

ย้อนกลับเวอร์ชัน: ดาวน์โหลด zip ของเวอร์ชันเก่าจาก [หน้า Releases](https://github.com/Kikuii386/meme-entry-extension/releases) แล้วติดตั้งทับ

```
src/
  core/        logic ล้วน ไม่แตะ DOM/chrome — indicators, safety, strategy, plan, decide, backtest, settings,
               validate + schemas (ตรวจ response), candles (sanitize แท่งเทียน)
  background/  service worker: http (timeout/retry) + คิว rate limit ต่อ host + cache, storage (schema/migration/quota),
               errlog, watchlist scan (chrome.alarms), notifications
  content/     ตารางมุมกราฟ / ป้ายสำรอง (Shadow DOM), anchors.ts = selector ของหน้าเว็บทั้งหมด, model.ts = ข้อความในตาราง
  page/        page script (MAIN world ทุก frame): หากราฟ TradingView, exportData, วาด/ลบเส้น
  popup/       watchlist / backtest / ตั้งค่า / วินิจฉัย
  shared/      message types, DOM helper (ใส่ข้อความด้วย textContent เท่านั้น), ตัว render backtest
static/        manifest.json, popup.html/css, icons, _locales
scripts/       build, zip, release, live-check, check-anchors, icons (ไฟล์ .ts รันผ่าน scripts/run-ts.mjs)
.claude/skills/dexscreener-native-ui/  กฎหน้าตา UI บนหน้า Dexscreener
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
