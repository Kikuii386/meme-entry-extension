# Dexie Entry — Chrome extension สำหรับ Dexscreener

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

Extension ID: **`bacdgddjfhdlbilbhchicfgdbipgappl`** (ตรึงด้วย `key` ใน manifest — ไม่ขึ้นกับว่าแตกไฟล์ไว้โฟลเดอร์ไหน) · Every computer gets the same extension ID, so settings, Watching and trades sync through the same Google account.

**อัปเดตเป็นเวอร์ชันใหม่** — แทนที่ไฟล์ → กด Reload → กด F5 ที่ Dexscreener · **ห้ามกด Remove** (ข้อมูลที่ซิงค์จะถูกลบจากทุกเครื่อง):
1. แตก zip ตัวใหม่ แล้วเอาไฟล์ไปแทนที่ไฟล์ในโฟลเดอร์ `meme-entry-extension` เดิม
2. กด ⟳ (Reload) ที่การ์ด Dexie Entry ใน `chrome://extensions` / `edge://extensions`
3. กด F5 ที่หน้า Dexscreener

ถ้า side panel หรือการ์ดขึ้น `Old version still running` = ยังไม่ได้กด Reload (v0.8.9)

ถ้าเผลอกด Remove (v0.8.9): เครื่องสแกนเก็บสำเนาไว้และเขียนกลับให้ภายในราว 1 นาที (ส่งข้อความ `Synced data was deleted and put back`) · เครื่องอื่นกด `Put back` ได้หลัง 5 นาที

ในไฟล์ zip มี `วิธีติดตั้ง.txt` เขียนขั้นตอนเดียวกันนี้ไว้ · repo นี้เป็น private — ต้องได้รับเชิญเข้า repo ก่อนถึงจะเห็นหน้า Releases

macOS: ถ้าไม่เห็นแจ้งเตือน ให้เปิดสิทธิ์แจ้งเตือนของ Google Chrome ใน System Settings → Notifications

## Dexie Entry ทำอะไร

ตารางเล็กที่มุมกราฟบนหน้า pair ของ Dexscreener (หน้าตาแบบ indicator ของ TradingView) + เส้นและลูกศรบนกราฟ ที่ทำ 4 อย่าง:

1. **กรองเหรียญ 6 ข้อ** จากข้อมูล Dexscreener (ประเภทเหรียญ, คู่เทรด, อายุ pool, liquidity, Liq/MC, ขายได้จริง) — ไม่ผ่านข้อไหนขึ้น ❌ ทับทุกสัญญาณ
2. **หาจุดเข้า Drop 15m** จากแท่ง 15m ที่ปิดแล้วล่าสุด → `Entry` / `Wait` / `Holding` / `No trade` / `Incomplete data` พร้อมเหตุผลสั้นๆ (`Drop 15m`, `Pool < 4d`, `Quote JUP` …)
3. **บอกจุดขายตามกฎ** ของไม้ที่กด `Entered`: ขาย 1/10 ทุกแท่ง 15m ที่ปิด RSI ≥ 80 เหนือราคาเข้า (สูงสุด 10 จนทุนคืน แล้ว 9), ขายแล้ว ≥ 1 และปิด ≤ floor → ขายที่เหลือ, ปิด ≤ stop −50% → ขายที่เหลือ (ตัดสินตอนแท่งปิดทุกกฎ เตือนก่อนเมื่อราคาแตะระหว่างแท่ง), moonbag 1/10 เก็บไว้เมื่อทุนคืนแล้ว ไม่ขายด้วยกฎ — แสดงเป็นราคาและ % เท่านั้น ไม่มีขนาดไม้
4. **Watching ≤ 50 เหรียญ + ไม้ที่ถือ** สแกนเบื้องหลัง แจ้งเตือนทาง **Telegram**, ซิงค์ข้ามเครื่อง และ **backtest** บนเหรียญที่เปิดดู เทียบกับการเข้าวันละครั้งแบบไม่มีเงื่อนไข

ไม่ต่อ wallet ไม่ส่งคำสั่งซื้อขาย ไม่โหลดโค้ดจากภายนอก — ข้อมูลอยู่ใน `chrome.storage` ของ Chrome (ซิงค์ผ่านบัญชี Google ของคุณ) ส่งออกนอกเครื่องเฉพาะข้อความ Telegram ที่คุณตั้งไว้

> ⚠️ ไม่ใช่คำแนะนำทางการเงิน เครื่องมือนี้คัดกรองตามกฎ ไม่รับประกันกำไร

## ใช้งาน

| ที่ | ทำอะไร |
|---|---|
| ตารางมุมกราฟ (หน้า pair) | `Wait` / `Entry` / `Holding` / `No trade` / `Incomplete data` ไม่เกิน 6 แถว · ใต้ Safety: Wait/Entry มี `Watch` · `Entered` · `Backtest` เห็นก่อนกาง · Holding มี `Sold 1/10` / `Closed` · **คลิก** (หรือ Enter) เพื่อขยาย: ประวัติการกดของไม้, ผลกรอง 6 ข้อ, อายุข้อมูล, ปุ่ม `Sold 1/10` · `Closed` · `Edit entry` · `Undo`, `Edit` ข้างแต่ละการขาย (แก้ราคา, v0.8.5) และสวิตช์ลูกศร · Escape เพื่อย่อ |
| ป้ายมุมขวาล่าง | ขึ้นแทนตารางเมื่อหากราฟไม่เจอ กราฟเล็กเกิน หรือเลื่อนกราฟออกจอ |
| บนกราฟ | เส้นต่างกันตามสถานะ (v0.8.6): Wait = `Buy below` ประ สีส้ม · Entry = `Buy now` ทึบหนา สีเขียว ที่ราคา Buy below เส้นเดียว · Holding = `My entry` ทึบบาง สีขาว + `Stop −50%` + `Floor` (หลังขาย ≥ 1) · ลูกศรไม้ของคุณ สีขาว (Holding เสมอ) · ลูกศรลงสีส้มที่ high ของทุกแท่งที่กฎสั่ง `Sell 10%` กับไม้ที่ถือ (Holding เสมอ, ตรงกับการ์ดและ Telegram, v0.7.4) · สวิตช์: `Entry signals` / `Sell signals` (RSI ≥ 80 ทุกแท่ง สีเทา, เหรียญที่ถือไม่แสดงตั้งแต่แท่งที่เข้า) / `Closed trades` (ค่าเริ่มต้น Off ใช้กับทุกเหรียญ) · การ์ด Holding ตอน `Sell 10%` มีแถว `RSI 82` |
| Popup → `Holding` (เปิดมาเจอก่อน) | ไม้ที่ถือ: `RINGS/SOL  Sol  Sold 3/10  +18.2%` (% = ผลถ้าปิดตอนนี้ สุทธิ หักต้นทุนตามค่าตั้ง `Trading cost per buy or sell`) · คำสั่งที่รอ (`Sell 1/10` / `Sell all` / `Stop hit`) แทน `Sold n/10` (`n/9` เมื่อทุนคืน) · กดแถว = เปิดหน้า pair · `Last scan 14:15` + ปุ่ม `Scan now` (สแกนทันที ไม้ที่ถือก่อน ดึงแท่งใหม่ไม่ใช้แคช, กดซ้ำได้หลัง 30 วินาที, ระหว่างสแกนขึ้น `Scanning…`, v0.7.5) |
| Popup → `Watching` | วาง**ลิงก์หน้า pair ของ Dexscreener เท่านั้น** (หลายลิงก์ได้ ตัดซ้ำ — วาง CA จะขึ้น `Paste a Dexscreener pair link`) · **Ready to buy** = เหรียญ `Entry` + เหรียญที่ต้องลงอีกไม่เกิน 5% ถึง Buy below (`NEAR_BUY`, ถึงหรือต่ำกว่า Buy below แล้วก็นับ, ไม่รวม pool บาง / ลงเกิน 50%) เรียง Entry ก่อนแล้วตามระยะใกล้สุด · คอลัมน์ขวา = ระยะที่ต้องลงอีกถึง Buy below `−3.2%` (ต้องลงอีก 3.2%) / `+1.0%` (ต่ำกว่า Buy below แล้ว) สี ochre และ `Buy below …` · ระหว่างที่แท่งเตือนยังไม่ปิด `Reached, closes 12:15` · Entry ที่ตัวกรองยังไม่รู้ผล → `Entry, check safety` / แท่งเทียนมีปัญหา → `Entry, check candles` (ochre, ต่อจาก Entry ปกติ, v0.7.3) · ตัวกรองที่ยังไม่รู้ผลเช็คใหม่ไม่เกินทุก 6 ชม. · **Waiting** = ต้องลงอีกเกิน 5% (เช่น `−27.6%`) ตามระยะ แล้ว `3d drop > 50%` / ข้อมูลไม่ครบ / `Thin trading` ท้ายสุด → `No trade (n)` พับไว้ (v0.7.0, เครื่องหมายแบบเดิม v0.7.2) · `Unwatch` โผล่ตอนชี้ · `38 of 50` · กด `Entered` แล้วเหรียญย้ายไป Holding (ไม่นับในโควตา) · `Closed` แล้วกลับมา (ถ้าเต็ม 50 การ์ดถามก่อน: `Close and remove` / `Cancel`) |
| Popup → `Settings` | `Stop` %, Telegram (Bot token, Chat ID, `Send from this computer`, `Send test`, `Send sample alerts`, Chrome notifications), `Card opacity` · ลิงก์ `Backtest` / `Diagnostics` / `About` (หน้าย่อยมี `Back`) |

## เงื่อนไขเข้าออก (v0.3)

กฎ v0.3 อยู่ใน [docs/v0.3-spec.md](docs/v0.3-spec.md) · ส่วนที่ยังไม่ได้ย้ายมา v0.3 อยู่ใน [SPEC.md](SPEC.md) และเหตุผลอยู่ใน [docs/research-report.md](docs/research-report.md) · โค้ดที่ใช้จริง: `src/core/strategy.ts` (เข้า), `src/core/exits.ts` (ออก), `src/core/safety.ts` (ความปลอดภัย), `src/core/decide.ts` (ผลตัดสิน)

### 1. ก่อนดูกราฟ

| ขั้น | กฎ |
|---|---|
| เลือก pool | pool ที่เปิดดูอยู่ ถ้าไม่ระบุ ใช้ pool ที่มีการเทรด 24 ชม. มากที่สุดในกลุ่มที่ liquidity ≥ $1K (ไม่เลือกตาม liquidity สูงสุด เพราะมี pool ปลอม) |
| Timeframe | **15m เสมอ** (v0.3 เลิก TF อัตโนมัติและตัวเลือก TF) |
| ข้อมูลกราฟ | ต้องมีราคาย้อนหลัง 3 วัน (≥ 290 แท่ง 15m) และแท่งล่าสุดไม่เก่ากว่า 1 ชม. ไม่งั้น ⏳ / `Incomplete data` |

### 2. กรองเหรียญ 6 ข้อ (v0.3 — ข้อไหน ❌ = `No trade` ทับทุกสัญญาณ)

ใช้ข้อมูล Dexscreener อย่างเดียว ใช้ได้ทุกเชน · โค้ด: `src/core/safety.ts`, `src/core/coinType.ts`

| # | ข้อ | ❌ ไม่ผ่านเมื่อ | เหตุผลบนการ์ด |
|---|---|---|---|
| 1 | ประเภทเหรียญ | stablecoin, เหรียญหลัก (BTC/ETH/SOL/BNB …) แบบ wrapped/bridged/staked, หุ้น/ทองแบบโทเคน | `Stablecoin` / `Wrapped asset` / `Tokenized asset` |
| 2 | คู่เทรด | quote ไม่ใช่เหรียญหลักของเชน (หรือ wrapped), ไม่ใช่ USDC/USDT/USD1 และไม่ใช่ stablecoin / wrapped ตัวอื่น (ทุกเชน) · เชนที่ไม่อยู่ในรายการ = ผ่าน | `Quote <symbol>` |
| 3 | อายุ pool | < 4 วัน | `Pool < 4d` |
| 4 | Liquidity | < $5,000 หรือไม่มีข้อมูล | `Liq < $5K` |
| 5 | Liq รวมทุก pool / Market cap | < 5% และ MC ≤ $50M | `Liq/MC 3%` |
| 6 | ขายได้จริง | 24 ชม. ซื้อ > 30 ครั้ง และขาย 0 | `No sells 24h` |

ข้อมูลข้อใดขาด (ไม่มีเวลาสร้าง pool, ไม่มี quote, ไม่มี MC, ไม่มีจำนวนซื้อขาย, เชนที่ไม่รู้จักเหรียญหลัก) → ❔ `Incomplete data` ไม่แสดง Entry · **เลิกใช้แล้ว**: RugCheck, Honeypot.is, mint, freeze, LP lock, holder, socials และ "อายุ < 2 ชม. → รอ"

### 3. จุดเข้า: Drop 15m (v0.3)

คำนวณบน **แท่ง 15m ที่ปิดแล้ว** เท่านั้น · โค้ด: `src/core/strategy.ts`

| เงื่อนไข (ต้องครบทั้งสาม) | |
|---|---|
| ต่ำกว่าเมื่อ 3 วันก่อนเกิน 13% | `ราคาปิด ≤ ราคาปิดเมื่อ 288 แท่งก่อน × 0.87` |
| ต่ำกว่าเมื่อ 24 ชม. ก่อนเกิน 9% | `ราคาปิด ≤ ราคาปิดเมื่อ 96 แท่งก่อน × 0.91` |
| **entry floor:** ลงจาก 3 วันก่อนไม่เกิน 50% | `ราคาปิด ≥ ราคาปิดเมื่อ 288 แท่งก่อน × 0.50` |

- ลงเกิน 50% ใน 3 วัน → `Wait` เหตุผล `3d drop > 50%` ไม่มี Entry ไม่แจ้งเตือน (เพิ่ม 30 พ.ย.: backtest 381 สัญญาณ 77 เหรียญ — กลุ่มนี้ 44% โดน stop, median ไม้ −29%) · ถ้าแท่งหลังของวันเดียวกันกลับขึ้นเหนือ floor และยังเข้า 13% / 9% แท่งนั้นคือสัญญาณของวัน

- **แท่งสัญญาณต้องมีการเทรดจริง** (volume > 0, ไม่ใช่แท่งที่เติม) · **pool ซื้อขายบาง:** แท่งไม่มีการเทรดเกิน 25% ของ 288 แท่งล่าสุด → ไม่มี Entry ทุกที่ (การ์ด `Wait` `Thin trading`, ลูกศร, แจ้งเตือน, Watching, backtest) · เช่น 80 จาก 288 แท่ง (27.8%) → ไม่เข้า (v0.4.6)
- **เข้า = ราคาเปิดของแท่งถัดไป**
- การ์ดขึ้น `Entry` ทุกครั้งที่แท่งปิดล่าสุดเข้าเงื่อนไข · **วันละ 1 สัญญาณต่อเหรียญ** (แจ้งเตือน, ลูกศรสัญญาณ, backtest) นับตามวันปฏิทิน **Asia/Bangkok** = แท่งแรกของวันที่เข้าเงื่อนไข
- `Buy below` = `min(ราคาปิด 288 แท่งก่อน × 0.87, ราคาปิด 96 แท่งก่อน × 0.91)` อิงแท่งปิดล่าสุด (ค่าเลื่อนทุกแท่ง เป็นราคาโดยประมาณ)
- พารามิเตอร์ (0.87, 0.91, 288, 96, floor 0.50) อยู่ใน `src/core/settings.ts` ไม่เปิดให้แก้ใน UI
- **เลิกใช้แล้ว:** Pullback EMA20/VWAP และสัญญาณให้รอทั้งหมด (RSI > 80, ไล่ราคา, ยืดเกิน, volume หาย, ไส้บน, ขาลง, +500% 24h, Buy/Sell 1h)

**ตัวอย่าง:** ราคาปิดเมื่อ 3 วันก่อน 0.000860 และเมื่อ 24 ชม. ก่อน 0.000815 → Buy below = min(0.000860 × 0.87, 0.000815 × 0.91) = min(0.000748, 0.000742) = **0.000742** · แท่ง 14:00–14:15 ปิด 0.000731 (−15.0% / −10.3%) → สัญญาณที่แท่ง 14:00 (ถ้าเป็นแท่งแรกของวันนี้ที่เข้าเงื่อนไข) → เข้าที่ราคาเปิดแท่ง 14:15 · floor = 0.000860 × 0.50 = 0.000430: ถ้าแท่งปิด 0.000429 → `Wait` `3d drop > 50%`

### 4. จุดออก: ขาย 10% ที่ RSI ≥ 80 + floor + stop + moonbag

ไม้ = 10 ส่วน: **ทุนยังไม่คืน → ขายได้ทั้ง 10 ส่วน · ทุนคืนแล้ว → ขาย 9 ส่วน + 1 ส่วนสุดท้าย (moonbag) เก็บไว้** (v0.6.0) · โค้ด: `src/core/exits.ts` · **ทุกกฎตัดสินตอนแท่ง 15m ปิด** (v0.4.6)

| กฎ | เงื่อนไข (แท่งที่ปิดแล้ว) | บนการ์ด |
|---|---|---|
| **Sell 10%** | RSI(14, Wilder) **≥ 80** (RSI เหมือนกราฟ: นับเฉพาะแท่งที่มีการเทรด, v0.8.0) **และ** ราคาปิด **> ราคาเข้า** **และ** แท่งมีการเทรดจริง · ทุกแท่งที่เข้าเงื่อนไข = 1 ครั้ง · สูงสุด 10 ครั้ง (ทุนยังไม่คืน) / 9 ครั้ง (ทุนคืนแล้ว) · 10% ของจำนวนตอนซื้อ | `Sell 10%` |
| **Floor** | ขายไปแล้ว ≥ 1 ครั้ง **และ** ราคาปิด ≤ floor | `Sell All` (ส่วนที่เหลือของ 9 ส่วน) |
| **Stop** | **ราคาปิด** ≤ ราคาเข้า × 0.50 (เดิม: low แตะ) · ไส้ลงต่ำกว่าแต่ปิดเหนือ = ไม่ใช่ stop | `Stop Hit` (ส่วนที่เหลือของ 9 ส่วน) |

- **floor = ราคาเข้า + (ราคาขายครั้งแรก − ราคาเข้า) / 2** — ครึ่งหนึ่งของกำไรตอนขายครั้งแรก ไม่ต่ำกว่าราคาเข้า · ตั้งครั้งเดียวตอนขายครั้งแรก ขายครั้งต่อไปไม่ขยับ · ราคาขายครั้งแรก = ราคาตอนกด `Sold 10%` ครั้งแรก (อ่านใหม่ตอนกด แก้ทีหลังได้ floor เปลี่ยนตาม — v0.8.5; backtest ใช้ราคาที่ขายได้จริงครั้งแรก = ราคาเปิดแท่งหลังแท่ง RSI แรก)
- **ทุนคืน (v0.5.0 / v0.6.0, owner 2 ธ.ค.):** 1 ส่วนสุดท้าย (10%) เก็บไว้ **เฉพาะเมื่อทุนคืนแล้ว**
  - `capitalBack = Σ ทุกการขาย (0.1 × ราคาขาย / ราคาเข้า)` รวมทางออกที่กำลังตัดสิน — ใช้งานจริง: ราคาขาย = ราคาตอนกด `Sold 10%` · ทางออกที่กำลังตัดสินคิดที่ราคาปิดของแท่งสัญญาณ · backtest: ราคาที่ขายได้จริง (fill)
  - `Sell All` (floor) และ `Stop Hit`: capitalBack ≥ 1 → ขายที่เหลือของ 9 ส่วน เก็บ 10% สุดท้าย · ไม่ถึง → **ขายหมด** รวม 10% สุดท้าย
  - **ขายนับจาก 10 จนกว่าทุนคืน (v0.6.0, owner 2 ธ.ค., แทนกฎ "ครั้งที่ 9 → Sell All" ของ v0.5.0):** capitalBack < 1 → มี 10 ส่วนให้ขาย (`Sold n/10`) · capitalBack ≥ 1 (รวมการขายที่กำลังตัดสิน) → เหลือ 9 ส่วน (`Sold n/9`) เก็บ 10% สุดท้าย · capitalBack มีแต่เพิ่ม จึงเปลี่ยนครั้งเดียว ไม่กลับ
  - ทุกส่วน รวมส่วนที่ 10 ขายด้วยกฎ `Sell 10%` เท่านั้น (RSI ≥ 80, ปิด > ราคาเข้า, มีการเทรดจริง) · ไม่มี `Sell All` จากการขายอีกแล้ว · กด `Sold 10%` ครบ 9 แล้วทุนยังไม่คืน → ส่วนที่ 10 รอสัญญาณ `Sell 10%` ครั้งถัดไป (floor / stop ยังใช้กับส่วนนั้น → ขายหมด) · 10% สุดท้ายที่เก็บไว้ไม่มีกฎขาย ถือจนกด `Closed`
  - backtest: เมื่อไม่เก็บ 10% สุดท้าย (floor / stop) ขายที่ราคาเปิดเดียวกัน · การนับ 10 หรือ 9 ใช้ราคาที่ขายได้จริง (fill) · `How trades ended`: `Sold 10/10` (ทุนไม่คืน ขายครบด้วย Sell 10%) และ `Sold 9/9` (ทุนคืน เก็บ 10% สุดท้าย)
  - การ์ดบน Dexscreener และการ์ด Holding ใน side panel: `Capital back 64%` (ไม่มีทศนิยม) เมื่อขายแล้ว ≥ 1 ครั้ง · Telegram `Sell All` / `Stop Hit`: `Sell what's left, keep the last 10%` หรือ `Sell everything`
  - ตัวอย่าง: เข้า 1.00 ขายครั้งแรก 1.09 → floor 1.045 · แท่งปิด 1.04 → ทุนคืน 0.109 + 8 × 0.104 = 0.94 < 1 → `Sell All` **ขายหมด** · ขาย 5 ครั้งที่ 2.00 (ทุนคืน 1.00) → floor / stop ภายหลังเก็บ 10% สุดท้าย · ขาย 9 ครั้งที่ 1.05 (0.945 < 1, `Sold 9/10`) → ไม่มี Sell All รอแท่ง RSI ≥ 80 ถัดไป ปิด 1.05 → `Sell 10%` ส่วนที่ 10 → ขายครบ `Sold 10/10` · ขายที่ 1.70: ครั้งที่ 5 = 0.85 (`Sold 5/10`), ครั้งที่ 6 = 1.02 → `Sold 6/9` ขายอีก 3 ครั้งแล้วเก็บ 10% สุดท้าย · stop โดยยังไม่ได้ขาย → ทุนคืน 0.45 → ขายหมด
- **RSI เหมือนกราฟ (owner 4 ธ.ค., v0.8.0):** RSI คำนวณเฉพาะแท่งที่มีการเทรด (แท่งชุดเดียวกับที่กราฟแสดง) · แท่งที่เติมตอนไม่มีการเทรดใช้ RSI ของแท่งก่อนหน้า และไม่เป็นแท่งขาย · warm-up 14 แท่งที่มีการเทรด · ใช้ที่เดียวกันทุกที่: การ์ด, side panel, Telegram, ลูกศร, backtest
  - ตัวอย่าง: เข้า 100 · ราคาขึ้นมาถึง 184.5 · เงียบไม่มีการเทรด 12 แท่ง (3 ชม.) · แท่งถัดไปปิด 187.5 → RSI กราฟ 77 → **ไม่ขาย** (แบบเดิมนับแท่งเงียบด้วย ได้ 80.8 → เคยขาย)
  - backtest 116 pool 254 ไม้: median +1.1% เท่าเดิม, เฉลี่ย −1.6% → −1.7%, ไม้กำไร 56% → 55%, 240/254 ไม้ผลเหมือนเดิม
- เปลี่ยน 1 ธ.ค. (v0.4.6) จาก backtest 94 pool: ไม้กำไร 46.6% → 54.8%, median −1.2% → +1.7%
- **เตือนก่อนแท่งปิด:** ราคาแตะ stop / floor ระหว่างแท่ง → Telegram `Stop reached` / `Floor reached` + บรรทัดสี ochre บนการ์ดและ side panel (`Stop reached, closes 18:30`) · แท่งปิดเข้ากฎ → `Stop Hit` / `Sell All` · ไม่เข้า → ข้อความเตือนเดิมถูกแก้เป็น ⚪ `Keep holding.` · RSI 80 ระหว่างแท่ง เตือนเมื่อเปิด Settings → `Early RSI alerts` (ปิดไว้ก่อน)
- เดิมขายที่ราคาเข้า (breakeven) · เปลี่ยน 30 พ.ย. จาก backtest 362 ไม้: ไม้กำไร 43% → 50%, median −1.9% → 0.0%, mean +14.3% → +15.9%

- ไม่มีเป้าราคาตายตัว, ไม่มี R, ไม่มี trailing ATR, ไม่มี time stop, ไม่มี moonbag stop
- **Stop −50%** ตั้งได้ใน Popup → ตั้งค่า (10–90%) — ค่าอื่นคงที่
- extension ไม่รู้ว่าซื้อขายจริงหรือไม่ สถานะไม้มาจากการกดปุ่มเท่านั้น: `Sell 10%` ค้างจนกด `Sold 10%` (หลายแท่ง RSI ≥ 80 ก่อนกด = ขึ้นครั้งเดียว) · `Sell All` / `Stop Hit` ค้างจนกด `Closed` · "ขายแล้ว ≥ 1" นับจากการกด `Sold 10%`
- ลำดับเมื่อเข้าหลายกฎพร้อมกัน: Stop → Sell All → Sell 10%

**ตัวอย่าง:** เข้าที่ 0.000731 → Stop = 0.000731 × 0.5 = **0.000366** · แท่ง 17:00 ไส้ลง 0.000350 ปิด 0.000400 → `Stop reached` แล้ว `Closed above stop`, ถือต่อ · แท่ง 18:30 ปิด 0.000900 RSI 82 → `Sell 10%` · กด `Sold 10%` ที่ 0.001169 (+60%) → floor = 0.000731 + (0.001169 − 0.000731) / 2 = **0.000950** · แท่ง 18:45 ปิด RSI 84 → ขายอีก 1 ส่วน (รวม `Sold 2/10` ทุนคืน 0.32 ยังไม่ถึง 1, floor ยัง 0.000950) · แท่ง 20:45 ปิด 0.000951 → ถือต่อ · แท่ง 21:00 ปิด 0.000950 ≤ floor → ทุนคืน 0.32 + 7 × 0.130 = 1.23 ≥ 1 → `Sell All` ขาย 7 ส่วนที่เหลือ (backtest: ที่ราคาเปิดแท่ง 21:15) · moonbag 1 ส่วนถือต่อ ไม่มีกฎขาย

### 5. Backtest จำลองแบบนี้ (v0.3)

- จุดเข้า: สัญญาณ Drop 15m แท่งแรกของแต่ละวัน (Asia/Bangkok) ที่แท่งปิด → เข้าที่ราคาเปิดแท่งถัดไป (+ latency ที่ตั้งได้) · **สัญญาณแต่ละวัน = 1 ไม้แยกกัน** (ไม้ทับกันได้ เพราะ moonbag ไม่มีวันขายด้วยกฎ)
- ทางออก (v0.4.6): **ทุกทางออกตัดสินที่แท่งปิด แล้วขายที่ราคาเปิดแท่งถัดไป** — ปิด ≤ stop → Stop · ขายแล้วและปิด ≤ floor → Sell All · RSI ≥ 80 ปิด > ราคาเข้า มีการเทรด → Sell 10% (ลำดับนี้) · gap ขายที่ราคาเปิดนั้น · floor จากราคาขายครั้งแรกที่ได้จริง · moonbag และส่วนที่ยังไม่ได้ขายตอนข้อมูลหมด คิดที่ราคาปิดแท่งสุดท้าย
- แท่งไม่มีการเทรดเป็นแท่งสัญญาณไม่ได้ · pool ซื้อขายบาง (เกิน 25% ของ 288 แท่ง) ไม่มีไม้ · ตัวเทียบสุ่มก็ใช้เฉพาะแท่งที่กลยุทธ์ใช้ได้ · หน้า Backtest มีหมายเหตุ `Thin trading: N% of bars had no trades`
- ต้นทุนต่อขา ตั้งได้ใน Settings → Trading `Trading cost per buy or sell` (0–10%, ค่าเริ่มต้น **0.5%** ตั้งแต่ v0.5.0 เดิม 1.5%) · คงที่ ไม่รวม slippage ตามขนาดไม้ · หมายเหตุใต้ผลบอกค่าที่ใช้ · ผลตอนกด `Closed` (ป้ายบนกราฟ, Telegram, ประวัติ) และ % ใน Holding ใช้ค่าเดียวกัน (v0.5.1) · ไม้ที่ปิดไปแล้วเก็บผลเดิมไว้
- **ผลสรุป:** จำนวนไม้ · เฉลี่ย · ค่ากลาง · % ไม้กำไร · กำไรรวม ÷ ขาดทุนรวม · **เฉลี่ยเมื่อตัด 5 ไม้ดีสุดออก** (แสดงเมื่อมี ≥ 20 ไม้) · เฉลี่ยราคาขาย 10% เทียบราคาเข้า (v0.4.9)
- **เทียบกับ:** เข้าวันละครั้งแบบไม่มีเงื่อนไข (สุ่ม 1 แท่งต่อวัน ในวันเดียวกับที่สัญญาณเกิดได้) + ทางออกเดียวกัน 200 รอบ seed คงที่ → ค่าเฉลี่ย + สัดส่วนรอบที่ทำได้ ≥ กลยุทธ์
- **ต่ำกว่า 30 ไม้ = สรุปไม่ได้** · วัดผลจากกำไรเฉลี่ยต่อไม้ ไม่ใช่ win rate · แท็บ Backtest ใน side panel แสดงข้อจำกัด survivorship bias เสมอ
- ข้อมูล (v0.4.5): แท่ง 15m ~30 วัน **อ่านจากกราฟ Dexscreener ในแท็บที่เปิดอยู่** (กราฟต้องตั้ง 15m — extension เลื่อนกราฟย้อนไปให้โหลดแท่งแล้วคืนมุมมองเดิม) · ไม่ได้ / ได้ไม่ถึง 20 วัน → GeckoTerminal สูงสุด 3 × 1000 แท่ง · ได้ไม่เกินราว 20 ไม้ ผลจากเหรียญเดียวจึงมักยังขึ้น "น้อยเกินกว่าจะสรุป"

### 6. แจ้งเตือน (v0.3): Telegram

- **สแกนเครื่องเดียว (v0.8.3)**: เฉพาะเครื่องที่เปิด `Send from this computer` สแกนและส่ง แล้วส่งผลผ่านซิงค์ เครื่องอื่นแสดงผลนั้นโดยไม่เรียก GeckoTerminal ตามรอบ
  - ผลเก่ากว่า 8 นาที (v0.8.9) → `Last scan 13:02` เป็นสีแดง และการ์ด Holding ขึ้น `Not checked since 13:02` · ไม่มีเครื่องอื่นรับช่วงแทนเอง · `Scan now` บนเครื่องที่ไม่ได้สแกน = อ่านราคาใหม่เท่านั้น (v0.8.9)
  - ราคาและ % บนเครื่องที่ไม่ได้สแกนอ่านสดจาก Dexscreener ทุก 30 วินาทีขณะเปิด side panel (v0.8.9) · กฎที่ค้างและ `Last scan` มาจากเครื่องสแกน
  - ไม่มีเครื่องไหนเปิด → `No computer is scanning. Turn on Send from this computer` · เปิดสองเครื่อง → เตือนทั้งสองเครื่อง
  - ทุกรอบ: ราคาสดของทุกเหรียญจาก Dexscreener · แท่งเทียน GeckoTerminal อ่าน pool ละครั้งหลังแท่ง 15m ปิด (+2 นาที) ไม้ที่ถือ → Ready to buy → ที่เหลือ · ระหว่างแท่ง ถ้าราคาสดแตะ Stop / Floor / RSI 80 / Buy below → อ่าน GeckoTerminal ยืนยันหนึ่งครั้งก่อนเตือน
  - HTTP 429 → พัก แล้วทำต่อจาก pool ที่ค้าง ไม่มีแท่งปิดไหนถูกข้าม
- **ไม่พลาดคำสั่งขาย (v0.8.8, owner 28 ธ.ค.)** — กฎเข้าออกไม่เปลี่ยน:
  - การ์ดถือว่าส่งแล้วเมื่อ Telegram ตอบรับเท่านั้น · ส่งไม่ได้ → เก็บไว้ ลองใหม่ทุก 1 นาทีและทุกครั้งที่ worker เริ่ม การ์ดขายก่อน (อาจซ้ำได้นาน ๆ ครั้ง) · กด `Sold` / `Closed` แล้ว → ไม่ส่งใบที่ค้าง · การเตือนล่วงหน้าหมดอายุตอนแท่งปิด การ์ดเข้าหมดอายุใน 30 นาที · side panel สีแดง `2 sell alerts not sent` พร้อมเหตุผล
  - เครื่องหลับหรือส่งช้า → ไม้ละ 1 ใบ เฉพาะกฎที่ต้องทำตอนนี้ (Stop > Sell all > Sell 10%) ใช้ MC ตอนนี้ และ `Late: 13:02` · Sell 10% ที่ไม่เข้ากฎแล้ว → บรรทัดเดียว `Missed Sell 10% at 13:00–15:45` · ตัวอย่าง: แท่ง 13:00 ถึง 15:45 RSI ≥ 80 ทุกแท่ง เปิดเครื่อง 16:03 → ใบเดียวของแท่ง 15:45
  - อ่านแท่งเทียนไม่ได้ภายใน 5 นาทีหลังแท่งปิด → เทียบ Stop / Floor กับราคาสดที่สแกนมีอยู่ → 🟨 `Candles unavailable, check the chart` ระดับละไม่เกิน 1 ใบต่อ 15 นาที · ไม่มีทั้งแท่งและราคา 30 นาที → `Can't check WOJAK/SOL since 13:00` หนึ่งครั้ง และหนึ่งครั้งเมื่อเช็คได้อีก
  - Stop / Sell all ที่ยังไม่กด `Closed` → เตือนซ้ำทุก 15 นาที ไม่เกิน 3 ครั้ง (Settings → `Repeat Stop and Sell all alerts` เปิดไว้ก่อน)
- สแกนเบื้องหลังด้วย `chrome.alarms` (ไม่ต้องเปิดแท็บ) · **ไม้ที่ถืออยู่สแกนทุกรอบก่อน watchlist** (ทุกแท่ง 15m) · แท่งของแต่ละ pool ถูกเก็บไว้ รอบถัดไปดึงแค่แท่งใหม่ · pool ที่เก็บเป็นที่อยู่จริงจาก Dexscreener (Solana ที่พิมพ์เล็กล้วนถูกแก้ให้เอง) · ไม้ที่อ่านไม่ได้ขึ้น `Can't read this pool` ในการ์ด Holding
- ข้อความเป็น**การ์ดรูปแบบเดียว** (v0.4.8): บรรทัด 1 ตัวหนา `<tier> <Action>  <PAIR>` · quote ขึ้นต้นด้วย MC / ราคา และ % เทียบราคาเข้า · คำแนะนำ (ถ้ามี) · ท้ายเป็น `<เชน>   <วันเวลา>   #TAG` (แท่ง: `30 Nov, bar 18:15` · กดปุ่ม: `30 Nov 18:47, pressed`) · ทุกแบบอยู่ใน `docs/v0.3-spec.md` §7
- **ดูปุ๊บรู้ว่าต้องทำอะไร (v0.8.1, owner 4 ธ.ค.)** — ตัวแรกของหัวข้อ:
  - 🟥 ทำเลย ฝั่งขาย (มีเสียง + ปุ่ม): `Sell 10% now` · `Sell all now` · `Stop hit, sell now`
  - 🟩 ทำเลย เข้า (มีเสียง + ปุ่ม): `Entry now`
  - 🟨 เตือนล่วงหน้า แท่งยังไม่ปิด (มีเสียง + ปุ่ม): `RSI 80 reached` · `Floor reached` · `Stop reached` · `Entry reached`
  - ⚪ จบแล้ว ไม่ต้องทำอะไร: ข้อความ 🟨 เดิม**ถูกแก้**ตอนแท่งปิด ไม่มีข้อความใหม่ · กฎไม่เข้า → หัวข้อขีดฆ่า `Closed at RSI 76 · MC …` `No sale. Keep holding.` · กฎเข้า → `Closed at RSI 83 · confirmed` แล้วการ์ด 🟥 / 🟩 มาเป็นข้อความใหม่ · ปุ่มถูกลบ · แก้ไม่ได้ (ข้อความหาย / เก่าเกิน / เปลี่ยน chat) → ส่ง ⚪ ใหม่แบบเงียบ
  - ☑️ ที่คุณกดเอง (เงียบ ไม่มีปุ่ม): `You entered` · `You sold 1/10` · `You closed` · `You undid sold 1/10` · `You edited sold 1/10`
  - ผลของแต่ละแท่งตัดสินครั้งเดียว: ได้ `Sell 10% now` แล้วจะไม่มี "No sale" ของแท่งเดียวกัน และกลับกัน
  - Settings → Telegram `Send sample alerts`: ส่งตัวอย่างครบทุกแบบไปที่ chat ที่ตั้งไว้ (🟨 แล้ว 10 วินาทีกลายเป็น ⚪, 🟥, 🟩, ☑️) ท้ายข้อความเป็น `Sample`
  - **Entry** (เหรียญใน watchlist วันละ 1 ครั้ง): MC, 3d / 24h, Buy below, Stop · ปุ่ม `Open on Dexscreener` · ส่งเมื่อแท่งสัญญาณปิดไม่เกิน 30 นาที; เก่ากว่านั้นและแท่งปิดล่าสุดยังไม่เกิน Buy below → `Entry still open` ราคาปัจจุบัน + `Signal 00:15`, สูงกว่าแล้ว → ไม่ส่ง (v0.8.4) · เหรียญที่ถืออยู่ (pair หรือ token เดียวกัน) ไม่ส่ง (v0.8.4) · ตัวกรอง 6 ข้อถูกเช็คใหม่ก่อนส่งทุกเหรียญ (v0.8.4): ผ่าน → การ์ดปกติ · ตก → ไม่ส่ง, ย้ายไป No trade · ยังไม่รู้ → มีบรรทัด `Safety: Sells 24h unknown, check before buying` · แท่งเทียนมีปัญหา → `Candles incomplete` (ใช้กับ Entry reached ด้วย)
  - **Entry reached** (v0.7.0, owner 3 ธ.ค.): แท่ง 15m ที่ยังไม่ปิดของเหรียญใน watchlist มี low ≤ Buy below (คิด Buy below เหมือนแท่งนั้นเป็นแท่งสัญญาณ: 288 / 96 แท่งก่อนหน้า) มีการเทรด, ไม่ลงเกิน 50% ใน 3 วัน, pool ไม่บาง และวันนั้น (เวลาไทย) ยังไม่มีสัญญาณ → MC, Buy below, 3d / 24h, `Decides at the 12:15 close` · ปุ่ม `Open on Dexscreener` · ไม่เกิน 1 ครั้งต่อเหรียญต่อวัน · แท่งปิดเป็นสัญญาณ → การ์ด 🟩 `Entry now` · ปิดเหนือ Buy below → 🟨 ถูกแก้เป็น ⚪ `No entry.` (v0.8.1) · ปิดได้ที่ Settings → Telegram `Warn when price reaches Buy below` (เปิดไว้ก่อน, ซิงค์) · กฎเข้าและ backtest ไม่เปลี่ยน
  - ตัวอย่าง: 3 วันก่อน 1.00, 24 ชม.ก่อน 0.95 → Buy below 0.8645 · แท่ง 12:00 ลงไป 0.86 ตอนนี้ 0.88 → `Entry reached` · ปิด 0.87 → ⚪ `No entry.` · ปิด 0.86 → 🟩 `Entry now` (backtest / ใช้งานจริงเข้าที่ราคาเปิดแท่ง 12:15)
  - 🟥 **Sell 10% now** (ทุกแท่งที่เข้ากฎ): MC + % เทียบราคาเข้า, RSI, `5th sale of 9 (sold 4 so far)` · 🟥 **Sell all now**: `Closed below floor …` · 🟥 **Stop hit, sell now**: `Closed below … (−50%)` — เฉพาะไม้ Holding มีปุ่ม `Open on Dexscreener`
  - **เตือนก่อนแท่งปิด** (v0.4.6): `Stop reached` / `Floor reached` (เปิดเสมอ) · `RSI 80 reached` (Settings → `Early RSI alerts`) — `Bar closes 18:30. …` · แท่งปิดแล้วข้อความเดิมถูกแก้เป็น ⚪ (ดูด้านบน)
  - กดปุ่ม (ส่งแบบเงียบ ไม่มีปุ่ม): `☑️ You entered  …  MC …  Stop …` · `☑️ You sold 5/9  …  MC …` · `☑️ You closed  …  +31.4%` · `☑️ You undid sold 5/9`
  - Telegram ไม่รับ HTML → ส่งซ้ำเป็นข้อความล้วน 1 ครั้ง
- กันซ้ำด้วย key `pair + เวลาแท่ง + ชนิด` (เก็บ 14 วัน — นานกว่าแท่ง 1000 แท่ง ~10 วันที่สแกนย้อนดู) · หลัง Restore, ติดตั้งเครื่องใหม่ หรือเปิด `Send from this computer`: alert ที่แท่งปิดก่อนหน้านั้นเกิน 1 ชม. ถือว่าส่งแล้ว ไม่ส่ง (v0.4.7) · **ส่งจากเครื่องที่เปิด `Send alerts from this computer` เท่านั้น** (สวิตช์นี้ไม่ซิงค์ — เปิดไว้เครื่องเดียว) กดปุ่มที่เครื่องไหนก็ได้ เครื่องที่เปิดสวิตช์เป็นคนส่ง
- ส่งผ่าน `api.telegram.org` (retry 3 ครั้ง แล้วทุก 1 นาทีจนกว่าจะส่งได้ v0.8.8) · ส่งไม่ได้ → error log + สถานะในหน้าวินิจฉัย · **token ไม่ขึ้น log / วินิจฉัย / error report**

### 7. ซิงค์ข้ามเครื่อง (v0.3, บัญชี Google เดียวกัน)

- `chrome.storage.sync`: watchlist (1 key ต่อเหรียญ), ไม้ที่ถืออยู่ (1 key ต่อไม้), ตั้งค่า, Telegram (token / chat id), สวิตช์ลูกศร, ไม้ที่เพิ่งปิด 50 ไม้ล่าสุด (`rc:<id>` แบบย่อ), ผลสแกนล่าสุดแบบย่อ (`sh:…`, v0.8.3 — ไม่อยู่ใน backup)
- เก็บเฉพาะเครื่องนี้ (`storage.local`): `Send from this computer`, สถานะการสแกนของเครื่องที่สแกน (ราคา/สถานะ, แท่งเทียน), ประวัติไม้ที่ปิดแล้วทั้งหมด (ทุกเครื่องรวม 50 ไม้ล่าสุดเข้าประวัติของตัวเอง ตาม tradeId), error log (ลูกศรบนกราฟคำนวณใหม่ทุกครั้ง ไม่เก็บแคชตั้งแต่ v0.7.5)
- เขียน sync เฉพาะ key ที่ค่าเปลี่ยน (เพดาน 100 KB / 8 KB ต่อ key / 120 ครั้งต่อนาที) · ชนกัน = เขียนทีหลังชนะ · การ์ดที่เปิดอยู่อัปเดตเองเมื่อกดจากเครื่องอื่น · ไม่มี Import / Export
- **Press Sold on one computer per trade.** (กด Sold 10% จากสองเครื่องห่างกันไม่กี่วินาที → การกดหนึ่งครั้งหายได้)
- เหรียญหนึ่งมีไม้ที่ถือได้ไม้เดียว: กด `Entered` เหรียญเดียวกันจากสองเครื่องพร้อมกัน → รวมเป็นไม้แรก (ราคา / เวลาที่กดก่อน) และบันทึกใน Diagnostics (v0.4.7)
- อัปเดตครั้งแรก: ย้ายข้อมูลเดิมจาก local → sync อัตโนมัติ (ค่าที่อีกเครื่องซิงค์ไว้แล้วชนะ)

### 8. Backup ไป Google Sheet (v0.4.2)

- Side panel → Settings → **Backup** (อยู่เหนือ Telegram): `Backup URL` (รับเฉพาะ `https://script.google.com/macros/s/<id>/exec`) และ `Backup key` · ทั้งสองอยู่ใน `storage.sync` แสดงแบบปิดบัง **ไม่ขึ้น log / วินิจฉัย** (กฎเดียวกับ bot token)
- เขียนอัตโนมัติ**เฉพาะเครื่องที่เปิด `Send from this computer`** (เขียนเครื่องเดียว): 30 วินาทีหลังการเปลี่ยนไม้ที่ถือ / ไม้ที่ปิด / Watching / ตั้งค่า / สวิตช์ลูกศร / Chat ID หรือ Topic และวันละครั้ง · ข้อมูลไม่เปลี่ยนจากครั้งล่าสุดที่สำเร็จ = ไม่เขียน · `Back up now` กดได้ทุกเครื่อง
- **กันข้อมูลหาย (v0.7.1, หลังเหตุ 2 ธ.ค. 18:27 ที่เขียน 0 ไม้ 0 ปิด 0 watching ทับ backup ดี):** การเขียนอัตโนมัติ**หยุด**และขึ้นข้อความในสถานะ Backup เมื่อ
  - เครื่องนี้ยังไม่เคยเขียนหรือ Restore → `Press Restore or Back up now first` (ปุ่ม `Restore from backup` ขึ้นก่อน `Back up now`)
  - backup ว่าง (0 trades, 0 closed, 0 watching) → `Backup paused: nothing to back up`
  - trades + closed + watching น้อยกว่าครึ่งของ backup ล่าสุดที่เขียนสำเร็จ → `Backup paused: less data than the last backup (12 → 3). Press Back up now to replace it.` · ข้อมูลมากขึ้นไม่ถูกกันเลย
  - `Back up now` ที่ว่าง / น้อยกว่าครึ่ง → ถามก่อน `Replace the backup (12 trades, 3 closed, 25 watching) with 0 trades, 0 closed, 0 watching?` (`Cancel` / `Replace`)
  - Restore ตั้งเวลาและจำนวนของ backup ที่กู้คืนเป็นจุดอ้างอิง → เขียนอัตโนมัติต่อได้ · จำนวนล่าสุดเก็บในเครื่อง (`backupStatus`, local)
- สถานะ: `Last backup HH:MM` (สีเทา) / ข้อความหยุดชั่วคราวด้านบน (สี ochre) · สี ochre เมื่อเก่ากว่า 7 วันหรือข้อมูลเปลี่ยนหลังจากนั้น · ล้มเหลว = ข้อความ error สี clay แล้วลองใหม่รอบถัดไป (ข้อมูลในเครื่องไม่เปลี่ยน)
- `Restore from backup`: อ่าน backup → ตรวจรูปแบบ (ผิดตรงไหน = ไม่แตะข้อมูล บอกเหตุผล) → ถามยืนยัน (`12 trades, 3 closed, 25 watching, saved 30 Nov 14:20`) → **รวม** ไม่ลบของเดิม: ไม้ / ไม้ที่ปิดตาม id (มีแล้วข้าม), Watching ตามคู่ (ไม่เกิน 50), ตั้งค่า / สวิตช์ / Chat ID / Topic แทนที่ · bot token ไม่อยู่ใน backup → ขึ้น `Enter the bot token again` ถ้ายังว่าง · ไม้ที่กู้คืนไม่ส่งแจ้งเตือน Entered / Sold / Closed ซ้ำ
- สัญญากับ Apps Script ของเจ้าของ:
  - เขียน: `POST <url>` body เป็น JSON ส่งแบบ `text/plain` = `{ key, backup, tables }` · ตอบ `{ "ok": true }` หรือ `{ "ok": false, "error": "…" }`
  - `backup` = `{ schema: 1, savedAt, appVersion, trades, closed, watchlist, settings, arrowToggles, telegram: { chatId, threadId } }` — ไม่มี bot token และ `sendFromHere` · trades เก็บทุกการกด Sold (เวลา / ราคา) และ supply
  - `tables` = 3 ชีต แถวแรกเป็นหัว เวลาไทย: `Holding` (Pair, Chain, Link, Entry, Entry MC, Entered, Sold, First sale, Floor, Sales) · `Closed` (Pair, Chain, Link, Entry, Closed, Result %) · `Watching` (Pair, Chain, Link, Added)
  - อ่าน: `GET <url>?key=<key>` ตอบ `{ "ok": true, "backup": { … } }` (หรือ object backup ตรงๆ)
- host permission เพิ่ม: `script.google.com`, `script.googleusercontent.com` (Apps Script ตอบผ่าน redirect)

## ความเสถียร (SPEC §9)

- **ข้อมูลไม่ครบ = ไม่มีทางขึ้น Entry** — ส่วนไหนโหลดไม่ได้หรือรูปแบบผิด ตารางขึ้น `Incomplete data` + ชื่อแหล่งที่ขาด · ส่วนขยายบอกอายุข้อมูลแต่ละแหล่ง
- **แท่งเทียนจากกราฟเท่านั้น (v0.8.7):** การ์ดตัดสินจากแท่งของกราฟเอง (`exportData`) หลังเทียบหน่วยกับราคาจาก API (กราฟ Dexscreener เริ่มต้นเป็น Market Cap) และ**ไม่เรียก GeckoTerminal เลย** (ใช้เฉพาะสแกนเบื้องหลังและ backtest)
  - กราฟต้องเป็น 15m หรือเล็กกว่าที่หาร 15m ลงตัว, เปิด Volume, มีแท่งครบ 290 · กราฟโหลดมา 300 แท่ง จึงใช้ 15m ได้เลย ส่วน 5m ได้แค่ราว 100 แท่ง 15m
  - อ่านไม่ได้ → บอกเหตุผล: `Chart is on D` + ปุ่ม `Switch to 15m` (เปลี่ยน TF เฉพาะตอนกด) · `Turn on Volume` · `Chart has 120 bars, needs 290` · `Chart not loaded` / `Dexscreener not answering` + `Retry` · แก้ที่กราฟแล้วการ์ดเปลี่ยนตามเอง
  - ระหว่างนั้น เหรียญที่ถือยังเห็น entry, stop, floor, จำนวนที่ขาย และเหรียญที่ Watch เห็นผลสแกนล่าสุด พร้อม `Data from 13:50` · เหรียญอื่นเห็นราคา, Safety และเหตุผล ไม่มี Entry / Wait
  - `Loading…` ไม่เกิน 15 วินาที · โหลดที่นานเกิน 10 วินาทีบันทึกใน Diagnostics (ขั้นที่ช้า, เวลา, TF, จำนวนแท่ง)
- selector ของหน้าเว็บอยู่ไฟล์เดียว (`src/content/anchors.ts`) · Dexscreener เปลี่ยนหน้าเว็บ → UI อาจย้าย/หาย (ขึ้นป้ายแทน) แต่ผลเช็คความปลอดภัยไม่เปลี่ยน · `npm run check:anchors` เช็คก่อนออกทุกเวอร์ชัน
- ตรวจรูปแบบ response ทุก API · timeout 15 วิ · retry 5xx/network สูงสุด 3 ครั้ง · 429 พักคิวของ API นั้น
- service worker ถูก kill กลางคันก็ทำต่อได้ (state อยู่ใน storage, handler รันซ้ำได้) · storage มี schema version + migration
- ถ้ามีอะไรแปลก: side panel → Settings → Diagnostics → Copy

## ข้อจำกัดที่ควรรู้

- ตัวกรองใช้ข้อมูล Dexscreener อย่างเดียว ไม่ได้ตรวจสัญญา (mint, freeze, honeypot, LP lock, holder) — เช็คเองถ้าต้องการ
- ตัวเลขของกฎมาจากการทดสอบบนเหรียญที่ยังรอดถึงวันทดสอบ (**survivorship bias**) → stop กว้างและการถือนานดูดีเกินจริง
- Backtest ใช้ได้แค่เหรียญที่เปิดดู และแท่ง 15m ~30 วัน ไม่พอสำหรับข้อสรุปทางสถิติ · ใช้ต้นทุนคงที่ % ต่อขา ยังไม่รวม slippage ตามขนาดไม้
- extension ไม่รู้ว่าคุณซื้อขายจริงหรือไม่ สถานะไม้มาจากการกดปุ่มเท่านั้น
- GeckoTerminal แบบไม่มี key ได้ ~10 ครั้ง/นาที และนับรวมทุกเครื่องใน network เดียวกัน → สแกนเครื่องเดียว (v0.8.3) · แจ้งเตือนทำงานเมื่อเครื่องที่สแกนเปิด Chrome / Edge อยู่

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
  sidepanel/   side panel: holding / watching / backtest / ตั้งค่า / วินิจฉัย
  shared/      message types, DOM helper (ใส่ข้อความด้วย textContent เท่านั้น), ตัว render backtest
static/        manifest.json, sidepanel.html/css, icons, _locales (ฟอนต์คัดลอกจาก @fontsource ตอน build)
scripts/       build, zip, release, live-check, check-anchors, icons (ไฟล์ .ts รันผ่าน scripts/run-ts.mjs)
.claude/skills/dexscreener-native-ui/  กฎหน้าตา UI บนหน้า Dexscreener
.github/       workflow ออก GitHub Release เมื่อ push tag v*
tests/         vitest + fixtures
```

- API ทั้งหมดเรียกจาก background ผ่านคิวกลาง: Dexscreener 210ms (พร้อมกันได้ 4 คำขอ, v0.8.6), GeckoTerminal 6.5 วิ (HTTP 429 → พัก 60 วิ) · คำขอจากหน้าที่เปิดอยู่แซงคิวสแกน watchlist
- ทุก string จาก API ใส่ลง DOM ด้วย `textContent` และลิงก์รับเฉพาะ `http(s)` (มี test ยืนยันว่าชื่อเหรียญที่เป็น HTML ไม่ถูก render)
- `host_permissions` มีแค่ 5 โดเมนตามสเปก

## v0.2 (ยังไม่ทำ)

- รวมกลุ่มกระเป๋าที่เชื่อมกันก่อนคิด holder concentration · เช็คว่าใครถือ position ของ concentrated pool
- Backtest นอก extension บน universe ที่รวมเหรียญที่ตายแล้ว + walk-forward + Deflated Sharpe / PBO
- ข้อมูลแท่งเทียนภายในของ Dexscreener (รอคำตอบ — ดู SPEC §11)
