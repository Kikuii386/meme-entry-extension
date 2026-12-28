# Changelog

รูปแบบตาม [Keep a Changelog](https://keepachangelog.com/) · เวอร์ชันตาม [SemVer](https://semver.org/)
ออกเวอร์ชันด้วย `npm run release -- x.y.z` แล้ว push tag — GitHub Actions สร้าง Release พร้อมไฟล์ติดตั้ง (ดู README → ออกเวอร์ชัน)

## [0.8.3] — 2026-12-28

### เปลี่ยน — สแกนเครื่องเดียว (owner 28 ธ.ค.; กฎเข้า–ออกและ backtest ไม่เปลี่ยน)
- 5 เครื่องใน network เดียวแย่งโควต้า GeckoTerminal (~10 ครั้ง/นาทีต่อ IP) จน 429 ตลอด → เฉพาะเครื่องที่เปิด `Send from this computer` สแกน แล้วส่งผลให้เครื่องอื่นผ่านซิงค์
- เครื่องอื่นไม่เรียก GeckoTerminal ตามรอบ Holding / Watching แสดงผลที่ซิงค์มา · Chrome notification ของกฎจึงมาจากเครื่องที่สแกนเท่านั้น
- ผลเก่ากว่า 6 นาที: `Last scan` เป็นสีแดง การ์ด Holding ขึ้น `Not checked since 13:02` · `Scan now` สแกนในเครื่องนั้นหนึ่งรอบ
- ไม่มีเครื่องไหนเปิดสวิตช์ / เปิดสองเครื่อง → ข้อความเตือนใต้แท็บใน side panel

### เร็วขึ้น — เรียก GeckoTerminal น้อยลง
- แท่งเทียนอ่าน pool ละครั้งหลังแท่ง 15m ปิด · ระหว่างแท่งใช้ราคาสดจาก Dexscreener เทียบระดับ แล้วอ่านยืนยันหนึ่งครั้งก่อนเตือน
- จำลอง 8 ไม้ + 17 เหรียญ 15 นาที: 100 → 25 requests ต่อเครื่อง (5 เครื่อง: 500 → 25)
- 429: พักแล้วทำต่อจาก pool ที่ค้าง ไม้ที่ถือก่อน ไม่มีแท่งปิดถูกข้าม

### เพิ่ม — Diagnostics
- scanner / viewer, อายุของผลที่แชร์, เวลารอบล่าสุด, requests ใน 15 นาทีแยกตาม host, จำนวน 429 วันนี้

## [0.8.2] — 2026-12-24

### แก้ — ที่อยู่ pool ตัวพิมพ์เล็ก (owner 24 ธ.ค.; สำคัญ: ไม้ที่ถือไม่มี alert ออก)
- Solana ที่เก็บเป็นตัวพิมพ์เล็กล้วน (three/SOL, TripleT/SOL) → GeckoTerminal ตอบ 404 ทุกรอบ ไม้ไม่มี holdState ไม่มี Floor / Stop / Sell alert
- ตอนกด `Entered` และ Watch: เก็บ `pairAddress` จาก Dexscreener เสมอ ไม่ใช่ที่อยู่ตามที่พิมพ์ใน URL
- Migration: ไม้และเหรียญใน Watching ที่ไม่ใช่ EVM และที่อยู่พิมพ์เล็กล้วน → ค้นใน Dexscreener แล้วแทนที่อยู่ (id, ปุ่มที่กด, ประวัติคงเดิม) · EVM ไม่แตะ
- GeckoTerminal 404 → ค้นหาครั้งเดียวแล้วอ่านใหม่
- ไม้ที่ยังอ่านไม่ได้: การ์ด Holding ขึ้น `Can't read this pool` (เดิมแค่ `–`)

### เร็วขึ้น — สแกนไม่ควรใช้ 10–15 นาที
- เก็บแท่งของแต่ละ pool (`storage.local`) รอบถัดไปขอ 30 แท่งล่าสุดแล้วรวม; ดึง 1000 แท่งเต็มเมื่อไม่มีที่เก็บ / เก่ากว่า 1 วัน / แท่งไม่ต่อกัน · ผลวิเคราะห์เท่ากับดึงเต็ม
- ลำดับต่อรอบ: ไม้ที่ถือก่อน → Ready to buy ทุกรอบ → ตัวที่ไม่ได้อ่านนานที่สุด (ทุกตัวถูกอ่านไม่เกิน 15 นาทีเมื่องบพอ) แทนการวนตามตำแหน่ง
- Diagnostics: `last cycle` = เวลารอบล่าสุดและจำนวน request แยกตาม candles (เต็ม) / pairs / tokens
- กฎเข้า–ออกไม่เปลี่ยน

## [0.8.1] — 2026-12-04

### เปลี่ยน — Telegram ดูปุ๊บรู้ว่าต้องทำอะไร (owner 4 ธ.ค.; กฎไม่เปลี่ยน)
- ตัวแรกของหัวข้อ:
  - 🟥 ทำเลย ฝั่งขาย (มีเสียง + ปุ่ม): `Sell 10% now` · `Sell all now` · `Stop hit, sell now`
  - 🟩 ทำเลย เข้า (มีเสียง + ปุ่ม): `Entry now`
  - 🟨 เตือนล่วงหน้า (มีเสียง + ปุ่ม): `RSI 80 reached` · `Floor reached` · `Stop reached` · `Entry reached`
  - ⚪ จบแล้ว ไม่ต้องทำอะไร (ไม่ส่งข้อความใหม่)
  - ☑️ ที่คุณกดเอง (เงียบ ไม่มีปุ่ม): `You entered` · `You sold 1/10` · `You closed` · ใหม่ `You undid sold 1/10`
- เนื้อหา, quote และท้ายข้อความเหมือนเดิม

### เปลี่ยน — แท่งที่เตือนแล้ว = ข้อความเดียว
- ตอนแท่งปิด ข้อความ 🟨 เดิมถูกแก้ ไม่ส่งข้อความที่สอง:
  - กฎไม่เข้า → `⚪ ~~RSI 80 reached~~ ALON/SOL` · `Closed at RSI 76 · MC $1.55M +134%` · `No sale. Keep holding.` (stop / floor: `Keep holding.` · จุดเข้า: `No entry.`) · ปุ่มถูกลบ
  - กฎเข้า → `⚪ RSI 80 reached` · `Closed at RSI 83 · confirmed` แล้วการ์ด 🟥 / 🟩 มาเป็นข้อความใหม่มีเสียง
  - แก้ไม่ได้ (ข้อความหาย, เก่าเกิน, เปลี่ยน chat) → ส่ง ⚪ เป็นข้อความใหม่แบบเงียบ
- แทนข้อความเงียบเดิม `Closed above stop … Keep holding`, `RSI closed at 77 … No sale`, `No entry`
- ⚪ ไม่ขึ้น Chrome notification

### แก้ — ผลของแท่งตัดสินครั้งเดียว (ALON แท่ง 17:45, 4 ธ.ค.)
- เดิมได้ทั้ง `Sell 10%` และ `No sale` ของแท่งเดียวกัน: แท่งนั้นถูกคำนวณใหม่หลังอัปเดต v0.8.0 แล้ว RSI ต่ำกว่า 80
- ตอนนี้ผลของแท่งถูกเก็บไว้กับ key: ส่ง `Sell 10% now` แล้วจะไม่มี "No sale" ตามมา และกลับกัน

### เพิ่ม — Settings → Telegram `Send sample alerts`
- ส่งตัวอย่างไป chat / topic ที่ตั้งไว้: 🟨 → 10 วินาทีแก้เป็น ⚪ → 🟥 `Sell 10% now` → 🟩 `Entry now` → ☑️ `You sold 1/10`
- ท้ายข้อความเป็น `Sample` แทนเวลาแท่ง · ใช้ได้ทุกเครื่องที่มี token (ไม่ต้องเปิด `Send from this computer`)

## [0.8.0] — 2026-12-04

### เปลี่ยนกฎ — RSI เหมือนกราฟ (owner 4 ธ.ค.)
- RSI(14) ของกฎ `Sell 10%` คำนวณเฉพาะแท่งที่มีการเทรด (volume > 0) — แท่งชุดเดียวกับที่กราฟ TradingView แสดง — แล้ววางกลับที่เวลาแท่งเดิม
- แท่งที่เติมตอนไม่มีการเทรด ใช้ RSI ของแท่งที่มีการเทรดก่อนหน้า และไม่เป็นแท่งขาย (เหมือนเดิม) · warm-up = 14 แท่งที่มีการเทรด
- เดิมคำนวณรวมแท่งที่เติม: แท่งเงียบหลายแท่งดัน RSI ของแท่งถัดไปสูงเกินจริง ลูกศรและแจ้งเตือนจึงขึ้นที่แท่งที่กราฟแสดง RSI ต่ำกว่า 80
- ใช้ฟังก์ชันเดียวทุกที่: การ์ดบน Dexscreener (`now 25`, `RSI 82`), side panel, Telegram (`Sell 10%`, `RSI 80 reached`, `RSI closed at …`), ลูกศรบนกราฟทั้งสีเทาและสีส้ม, backtest
- จุดยืนยัน: แท่ง 15m ที่ปิดแล้ว · RSI (แบบกราฟ) ≥ 80, ราคาปิด > ราคาเข้า, มีการเทรด → `Sell 10%` · backtest ขายที่ราคาเปิดแท่งถัดไป · floor / stop ไม่เปลี่ยน
- ตัวอย่าง: เข้า 100 · ราคาขึ้นถึง 184.5 · เงียบ 12 แท่ง (3 ชม.) · แท่งถัดไปปิด 187.5 → RSI กราฟ 77 → ไม่ขาย (เดิมได้ 80.8 → ขาย)
- ผลเทียบ (116 pool 30 วัน, 254 ไม้, thin 25%, ต้นทุน 0.5%/ขา): median +1.1% เท่าเดิม · เฉลี่ย −1.6% → −1.7% · ไม้กำไร 56% → 55% · 240/254 ไม้ผลเหมือนเดิม · แท่งเติมเคยดัน RSI ข้าม 80 ใน 707 แท่งที่ RSI กราฟไม่ถึง
- จุดเข้าไม่เปลี่ยน (ไม่ใช้ RSI)

## [0.7.5] — 2026-12-04

### แก้ — ลูกศร RSI ≥ 80 ค้างที่แท่งที่ RSI ของกราฟไม่เคยถึง 80 (owner 4 ธ.ค.; กฎไม่เปลี่ยน)
- ลูกศร RSI ≥ 80 และลูกศร Entry signals คำนวณใหม่จากแท่ง 15m ของกราฟที่โหลดอยู่ทุกครั้งที่วาด · เลิกแคชถาวร (เดิมลูกศรที่เคยคำนวณจากข้อมูลอื่น เช่น GeckoTerminal ก่อนกราฟโหลด หรือกฎเก่า ค้างอยู่ตลอด)
- ไม่วาดลูกศรจากแท่ง GeckoTerminal เลย · กราฟยังไม่มีแท่ง = ไม่มีลูกศร
- แคชลูกศรเดิมใน storage ถูกลบตอนอัปเดต
- การคำนวณ RSI ไม่เปลี่ยน (แท่งที่เติมตอนไม่มีการเทรดยังอยู่)

### เปลี่ยน — สีลูกศร
- ลูกศรที่คุณกดเอง (Entered ▲, Sold ▼): สีขาว `--text` (เดิมเทาเดียวกับลูกศร RSI)
- เหมือนเดิม: สัญญาณเข้า ▲ เขียว · ขายตามกฎของไม้ที่ถือ ▼ ส้ม · RSI ≥ 80 ▼ (สวิตช์ Sell) เทา · Closed ▼ เขียว / แดงพร้อม %

### เพิ่ม — ปุ่ม `Scan now` ที่ footer ของ side panel (ข้าง `Last scan 13:15`)
- กดแล้วสแกนทันที: ไม้ที่ถือก่อน แล้ว Watching · ดึงแท่งใหม่ไม่ใช้แคชรอบนั้น
- ระหว่างสแกนขึ้น `Scanning…` แทนเวลา · เสร็จแล้วขึ้นเวลา Last scan ใหม่
- กดซ้ำได้หลัง 30 วินาที (โควต้า GeckoTerminal)
- ถ้ามีรอบที่วิ่งค้างนานเกิน 3 เท่าของรอบสแกน (ตั้ง 2 นาที → เกิน 6 นาที) ถือว่าค้าง: บันทึก `scan stuck since 13:00` ใน Diagnostics แล้วเริ่มรอบใหม่ · รอบที่ยังไม่นานขนาดนั้นปล่อยให้จบเอง
- กดแล้วสร้าง alarm สแกนอัตโนมัติใหม่ถ้าหายไป

## [0.7.4] — 2026-12-04

### เปลี่ยน — ลูกศรขายบนกราฟ 3 แบบ (owner 4 ธ.ค.; กฎไม่เปลี่ยน, แจ้งเตือนไม่เปลี่ยน)
- ไม่ได้ถือ: ทุกแท่ง RSI ≥ 80 ที่มีการเทรด สีเทา (`--muted`, เดิมสีส้ม) · มีสวิตช์ Settings → Chart `Sell signals` (ปิดไว้ก่อนเหมือนเดิม) — แบบเดียวที่มีสวิตช์
- ใหม่ — ถืออยู่ ขายตามกฎ: ลูกศรลงสีส้ม (`--wait`) ที่ high ของทุกแท่งที่กฎของไม้นั้นสั่ง `Sell 10%` (ฟังก์ชันเดียวกับการ์ดและ Telegram: RSI ≥ 80, มีการเทรด, ปิด > entry, หลังกด Entered, ก่อน Stop Hit / Sell All, หยุดเมื่อขายครบ /9 หรือ /10) · แสดงเสมอ คำนวณใหม่ทุกครั้งที่วาด
- ที่กด Sold: ลูกศรเดิม แสดงเสมอ
- เหรียญที่ถือ: ตั้งแต่แท่งที่กด Entered ไม่มีลูกศรสีเทา (มีแค่ขายตามกฎ + ที่กด) · ก่อนหน้านั้นสีเทาถ้าเปิดสวิตช์
- ตัวอย่าง: เข้า MC $700K, แท่ง 14:15 ปิด $910K RSI 83 → ลูกศรส้มที่ high แท่ง 14:15 และการ์ด `Sell 10%  Sold 0/10  14:15` ตามด้วย `RSI  83` · แท่ง 15:00 RSI 81 แต่ปิด $690K (ต่ำกว่า entry) → ไม่มีลูกศรส้ม
- การ์ดบน Dexscreener ตอน `Sell 10%`: แถว `RSI 82` (RSI 15m ของแท่งนั้น ไม่มีทศนิยม)

## [0.7.3] — 2026-12-03

### แก้ — ตัวกรองของเหรียญใน Watching ถูกเช็คใหม่ (owner 3 ธ.ค., CASHCAT: Watching ขึ้น `Incomplete data` แต่การ์ดบน Dexscreener และ Telegram เป็น Entry)
- เดิมเช็คตัวกรองครั้งเดียวตอน Add ถ้าตอนนั้นข้อไหนไม่รู้ผล ก็ค้างไม่รู้ผลตลอดไป
- เหรียญที่ตัวกรองยังไม่รู้ผล (ไม่ผ่านไม่ตก) ถูกเช็คใหม่ก่อนส่ง `Entry` / `Entry reached` และในรอบสแกนไม่เกินทุก 6 ชม. ต่อเหรียญ (เหรียญเดิมที่ค้างอยู่ถูกเช็คในรอบแรกหลังอัปเดต)
- เช็คใหม่แล้วผ่านครบ → `Entry` ปกติทุกที่ · ตก → ย้ายไป No trade ไม่ส่งแจ้งเตือน
- ยังไม่รู้ผล → การ์ด Telegram มีบรรทัด `Safety: Sells 24h unknown, check before buying` (ชื่อข้อที่ไม่รู้ผล) · side panel ขึ้นใน Ready to buy เป็น `Entry, check safety` (ochre) แทน `Incomplete data` ใน Waiting
- แท่งเทียนมีปัญหา: ส่งเหมือนเดิม แต่ใช้แถวและบรรทัดแบบเดียวกัน `Entry, check candles` / `Candles incomplete`
- ตารางมุมกราฟบน Dexscreener ไม่เปลี่ยน (เช็คตัวกรองใหม่ทุกครั้งที่เปิดหน้าอยู่แล้ว)

## [0.7.2] — 2026-12-03

### แก้ — ระยะถึง Buy below ใน Watching กลับเป็นความหมายเดิม (v0.7.0 กลับเครื่องหมายผิด)
- ตัวเลขคือระยะที่ราคายังต้องลงถึง Buy below = Buy below / ราคาล่าสุด − 1 เหมือน v0.6.0: `−27.6%` = ต้องลงอีก 27.6% · `0` หรือ `+` = ถึงหรือต่ำกว่า Buy below แล้ว
- `Ready to buy` = เหรียญ Entry + เหรียญที่ต้องลงอีกไม่เกิน 5% (รวมที่ถึง / ต่ำกว่า Buy below แล้ว) เรียงตามระยะใกล้สุด · `Waiting` = ต้องลงอีกเกิน 5%
- ตัวอย่าง: Buy below $951K, MC $1M → `−4.9%` อยู่ Ready to buy · Buy below $949K → `−5.1%` อยู่ Waiting · Buy below $1.01M → `+1.0%` อยู่ Ready to buy
- กฎเข้า, การแจ้งเตือน และ backtest ไม่เปลี่ยน

## [0.7.1] — 2026-12-03

### แก้ — backup อัตโนมัติไม่เขียนทับ backup ดีด้วยข้อมูลที่น้อยกว่า (owner เสียข้อมูล 2 ธ.ค. 18:27)
- เขียนอัตโนมัติหยุดและขึ้นในสถานะ Backup เมื่อ: เครื่องนี้ยังไม่เคยเขียนหรือ Restore (`Press Restore or Back up now first`) · backup ว่าง 0 / 0 / 0 (`Backup paused: nothing to back up`) · trades + closed + watching น้อยกว่าครึ่งของครั้งล่าสุด (`Backup paused: less data than the last backup (12 → 3). Press Back up now to replace it.`) · มากขึ้นไม่กันเลย
- `Back up now` ที่ว่างหรือน้อยกว่าครึ่ง → ถามก่อน `Replace the backup (12 trades, 3 closed, 25 watching) with 0 trades, 0 closed, 0 watching?`
- Restore ตั้งเวลาและจำนวนอ้างอิง → เขียนอัตโนมัติต่อได้หลัง Restore
- เครื่องที่ตั้ง URL และ key แล้วแต่ยังไม่เคย backup: ปุ่ม `Restore from backup` ขึ้นก่อน
- เครื่องที่เคยเขียนก่อน v0.7.1 ยังไม่มีจำนวนอ้างอิง: กันเฉพาะ backup ว่างจนกว่าจะเขียนสำเร็จครั้งแรก

## [0.7.0] — 2026-12-03

### เพิ่ม — เตือนจุดเข้าก่อนแท่งปิด (owner, 3 ธ.ค.; กฎเข้าและ backtest ไม่เปลี่ยน)
- แท่ง 15m ที่ยังไม่ปิดของเหรียญใน Watching ถูกคิดเหมือนเป็นแท่งสัญญาณ (Buy below จาก 288 / 96 แท่งก่อนหน้า): low ≤ Buy below, มีการเทรด, ไม่ลงเกิน 50% ใน 3 วัน, pool ไม่บาง, วันนั้นยังไม่มีสัญญาณ → Telegram `Entry reached` (MC, Buy below, 3d / 24h, `Decides at the 12:15 close`, ปุ่ม Dexscreener) ไม่เกิน 1 ครั้งต่อเหรียญต่อวัน
- แท่งนั้นปิดเป็นสัญญาณ → การ์ด `Entry` ตามปกติ · ปิดเหนือ Buy below → `No entry` `Closed above Buy below` แบบเงียบ (เฉพาะแท่งที่เตือนไปแล้ว)
- Settings → Telegram สวิตช์ `Warn when price reaches Buy below` (ซิงค์, เปิดไว้ก่อน)
- ตัวอย่าง: 3 วันก่อน 1.00, 24 ชม.ก่อน 0.95 → Buy below 0.8645 · แท่ง 12:00 ลงไป 0.86 → `Entry reached` · ปิด 0.87 → `No entry` · ปิด 0.86 → `Entry` เข้าที่ราคาเปิดแท่ง 12:15

### เปลี่ยน — Watching
- `Ready to buy` = เหรียญ Entry + เหรียญที่ราคาสูงกว่า Buy below ไม่เกิน 5% (ต่ำกว่าก็นับ, ไม่รวม pool บาง / ลงเกิน 50%) เรียง Entry ก่อนแล้วตามระยะใกล้สุด · คอลัมน์ขวาสี ochre `+3.2%` / `−1.1%` และ `Buy below …` · ระหว่างแท่งเตือนยังไม่ปิด `Reached, closes 12:15`
- ระยะถึง Buy below เปลี่ยนเครื่องหมาย: `+` = ราคาอยู่เหนือ Buy below (เดิม `−20.0%` = ต้องลงอีก 20%, ตอนนี้แสดง `+25.0%` = อยู่เหนือ 25%) ใช้แบบเดียวกันทั้ง Ready to buy และ Waiting
- Waiting = ไกลกว่า 5% แล้ว `3d drop > 50%` / ข้อมูลไม่ครบ / `Thin trading` เหมือนเดิม

## [0.6.0] — 2026-12-02

### เปลี่ยนกฎ — ขายนับจาก 10 จนกว่าทุนคืน (owner, 2 ธ.ค., แทนกฎ "ครั้งที่ 9 → Sell All" ของ v0.5.0)
- ทุนยังไม่คืน (capitalBack < 1) → มี 10 ส่วนให้ขาย · ทุนคืน (≥ 1 รวมการขายที่กำลังตัดสิน) → 9 ส่วน เก็บ 10% สุดท้าย · capitalBack มีแต่เพิ่ม เปลี่ยนครั้งเดียว
- ทุกส่วน รวมส่วนที่ 10 ขายด้วยกฎ `Sell 10%` (RSI ≥ 80, ปิด > ราคาเข้า, มีการเทรดจริง) · ลบ `Sell All` จากการขายครั้งที่ 9 และจากการกดครบ 9 ทุนไม่คืน
- Floor / Stop เหมือนเดิม: ทุนคืน → เก็บ 10% สุดท้าย ไม่งั้นขายหมด · 10% สุดท้ายที่เก็บไว้ไม่มีกฎขาย ถือจนกด `Closed`
- ไม้ที่กด Sold ครบ 9 แล้วทุนไม่คืน: ส่วนที่ 10 รอสัญญาณ `Sell 10%` ครั้งถัดไป (ไม่มี Sell All ค้าง) · กด `Sold 10%` ครั้งที่ 10 ได้
- การ์ดบน Dexscreener, Holding ใน side panel, Telegram, ตาราง backup: `Sold n/10` เมื่อทุนยังไม่คืน, `Sold n/9` เมื่อทุนคืน · Telegram `Sell 10%`: `6th sale of 9 (sold 5 so far)` / `1st sale of 10 (sold 0 so far)`
- หน้า Backtest `How trades ended`: `Sold 10/10` และ `Sold 9/9` แยกกัน
- ตัวอย่าง: ขาย 9 ครั้งที่ 1.05 (ทุนคืน 0.945) → รอแท่ง RSI ≥ 80 ถัดไป → ขายส่วนที่ 10 · ขายที่ 1.70: ครั้งที่ 6 ได้ 1.02 → นับ /9 เก็บ 10% สุดท้าย
- backtest บน fixture 6 pool (ต้นทุน 0.5%): ผลเท่าเดิมทุกไม้ (32 ไม้, ไม้กำไร 63%, median +2.7%, mean +1.6%) — ไม่มีไม้ไหนขายครบ 9 โดยทุนไม่คืน

## [0.5.2] — 2026-12-02

### เปลี่ยน — ป้าย
- หน้า Backtest `How trades ended`: `Back to floor` → `Sold at floor` · ไม่เปลี่ยนกฎหรือตัวเลข

## [0.5.1] — 2026-12-02

### แก้ — ผลตอนปิดใช้ต้นทุนเดียวกับ backtest
- ผลตอนกด `Closed` (ป้ายบนกราฟ, Telegram `Closed`, ประวัติ) และ % ผลถ้าปิดตอนนี้ใน `Holding` หักต้นทุนต่อขาตามค่าตั้ง `Trading cost per buy or sell` (เดิม 1.5% คงที่)
- ไม้ที่ปิดไปแล้วเก็บผลที่บันทึกไว้ ไม่คำนวณใหม่
- ตัวอย่าง: เข้า 1.00 ขาย 10% ที่ 1.50 และ 2.00 ปิดที่ 0.80 ต้นทุน 0.5% → (0.15 + 0.20 + 0.64) × 0.995 / 1.005 − 1 = −2.0% (ที่ 1.5% เดิม = −3.9%)

## [0.5.0] — 2026-12-02

### เปลี่ยนกฎ — 10% สุดท้ายเก็บไว้เฉพาะเมื่อทุนคืน (owner, 2 ธ.ค.)
- `capitalBack = Σ ทุกการขาย (0.1 × ราคาขาย / ราคาเข้า)` รวมทางออกที่กำลังตัดสิน (คิดที่ราคาปิดแท่งสัญญาณ) · ใช้งานจริง: ราคาตอนกด `Sold 10%` · backtest: ราคาที่ขายได้จริง
- `Sell All` (floor) / `Stop Hit`: ทุนคืน ≥ 1 → ขายที่เหลือของ 9 ส่วน เก็บ 10% สุดท้าย · ไม่ถึง → ขายหมด
- การขายครั้งที่ 9: ทุนคืน (รวมครั้งนี้) ≥ 1 → `Sell 10%` ตามปกติ · ไม่ถึง → `Sell All` (ส่วนที่ 9 + 10% สุดท้าย)
- กด Sold ครบ 9 แล้วทุนไม่คืน → `Sell All` ทันที (10% สุดท้าย) · ทุนคืนแล้ว 10% สุดท้ายไม่ขายด้วยกฎใดเลย (เหมือนเดิม)
- backtest ใช้กฎเดียวกัน: 10% สุดท้ายขายที่ราคาเปิดเดียวกันเมื่อทุนไม่คืน · `How trades ended` นับการขายครั้งที่ 9 แบบขายหมดเป็น `Sold 9/9`
- การ์ดบน Dexscreener และ Holding ใน side panel: `Capital back 64%` เมื่อขายแล้ว ≥ 1 ครั้ง · Telegram `Sell All` / `Stop Hit`: `Sell what's left, keep the last 10%` หรือ `Sell everything`
- ตัวอย่าง: ขายครั้งแรก +9% แล้วกลับลงมาที่ floor → ทุนคืน 0.94 → ขายหมด · ขาย 5 ครั้งที่ 2 เท่า → ทุนคืนแล้ว เก็บ 10% สุดท้าย

### เปลี่ยน — ต้นทุนต่อขาเป็นค่าตั้ง
- Settings → Trading `Trading cost per buy or sell` (0–10%, step 0.1) ค่าเริ่มต้น **0.5%** (เดิม 1.5%) · backtest ใช้ค่านี้ หมายเหตุใต้ผลบอกค่าที่ใช้
- เครื่องที่ยังเก็บค่าเริ่มต้นเดิม 1.5 ถูกเปลี่ยนเป็น 0.5 ครั้งเดียว (flag ใน sync) · ค่าอื่นที่ตั้งไว้คงเดิม

## [0.4.9] — 2026-12-01

### เปลี่ยน — หน้า Backtest
- `Average without best 5` แสดงเมื่อมีอย่างน้อย 20 ไม้ (`EX5_MIN_TRADES`) — 10 ไม้ตัดไปครึ่งหนึ่งทำให้ดูแย่เสมอ · ต่ำกว่านั้นไม่แสดงแถว (การ์ดบนกราฟก็เช่นกัน) · ค่าที่คำนวณไม่เปลี่ยน
- แถวใหม่ `Average sale vs entry` ต่อจาก `Average per trade`: เฉลี่ย (ราคาขาย / ราคาเข้า − 1) ของทุกการขาย 10% ในรอบนั้น (ไม่รวม Floor, Stop, ข้อมูลหมด) ทศนิยม 1 · ไม่มีการขาย = `–`

## [0.4.8] — 2026-12-01

### เปลี่ยน — Telegram รูปแบบเดียวทุกข้อความ
- บรรทัด 1 ตัวหนา `<Action>  <PAIR>` (ไม่มีเชน รวมถึง Entry) · quote ขึ้นต้นด้วย `MC <b>$1.60M</b>   +142%` (% เทียบราคาเข้า ไม่มีทศนิยม) แล้วตามด้วยบรรทัดของกฎ · คำแนะนำ (ถ้ามี) · ท้าย `<เชน>   <วันเวลา>   #TAG` (แท่ง `30 Nov, bar 18:15` · กดปุ่ม `30 Nov 18:47, pressed`)
- MC ใช้เลขนัยสำคัญ 3 หลัก (`$1.60M`, `$663K`) · Stop Hit: `Closed below stop $331K (−50%)` · Closed above stop / floor: `Keep holding` · RSI ปิดต่ำกว่า 80: `No sale` · Entered / Sold / Closed ใช้รูปแบบเดียวกัน (เงียบ ไม่มีปุ่ม) · Closed: `Result <b>+31.4%</b>` · Send test แสดง topic
- escape, ข้อความล้วนสำรอง, key กันซ้ำ, topic, เสียง / ปุ่ม เหมือนเดิม

### เอาออก
- แจ้งเตือนราคาแบบตั้งเอง (Watching above / below) ทั้งโค้ดสแกน ฟิลด์ใน WatchItem และ `wl:update` · ค่าเก่าที่เก็บไว้ถูกตัดทิ้งตอนอ่าน · ไม่มีเป้าราคาที่ไหนเลย

### แก้
- รอ 120 วินาที (เดิม 60) หลังแท่งหมดเวลาก่อนนับแท่งล่าสุดที่ไม่มีการเทรดใหม่ว่าปิดแล้ว

## [0.4.7] — 2026-12-01

### เปลี่ยน — ตามคำตอบเจ้าของหลัง audit
- หลัง Restore, ติดตั้งเครื่องใหม่ หรือเปิด `Send from this computer`: ส่งเฉพาะ alert ที่แท่งปิดไม่เกิน 1 ชม. ก่อนหน้านั้น ที่เก่ากว่าบันทึกว่าส่งแล้วโดยไม่ส่ง
- 1 ไม้ที่ถือต่อ pair: กด `Entered` pair เดียวกันจากสองเครื่องพร้อมกัน → รวมเข้าไม้ที่กดก่อน (เพิ่มการกด Sold ของอีกไม้) แล้วบันทึกใน Diagnostics
- กด Undo แล้วกด Sold ใหม่ → ได้ข้อความยืนยันแบบเงียบอีกครั้ง (key มีเวลากด)
- README: "Press Sold on one computer per trade."

### แก้ — จาก audit หลัง v0.4.6 (replay ข้อมูลจริง 30 วัน 6 pool เทียบ live กับ backtest)
- แท่งที่เป็น Sell All ไม่ส่ง Sell 10% ซ้ำในแท่งเดียวกัน (live ส่งทั้งสอง; backtest และการ์ดให้ Sell All อย่างเดียว)
- ราคาปิดเท่ากับ floor / stop พอดี และ RSI 80 พอดี นับเข้ากฎแม้ทศนิยมคอมพิวเตอร์ปัดเพี้ยน (ตัวอย่างใน README: floor 0.000950 ปิด 0.000950 เดิมไม่ขึ้น Sell All)
- ขายครบ 9/9 แล้วไม่มี Stop Hit / Sell All / เตือน stop-floor อีก (เหลือแค่ moonbag ซึ่งไม่มีกฎขาย)
- live ไม่นับแท่ง RSI ≥ 80 ใน 100 แท่งแรกของข้อมูลที่ถูกตัดหน้าต่าง (1000 แท่งล่าสุดจาก GeckoTerminal / ส่วนที่กราฟโหลด) — เดิมแท่งเก่ากลายเป็น Sell 10% ใหม่ได้หลายวันต่อมา (WIF: 12 วัน)
- เก็บ key กันซ้ำ 14 วัน (เดิม 7) — นานกว่า 1000 แท่ง ~10.4 วันที่สแกนไม้ Holding ย้อนดู; เดิม alert อายุ 7–10 วันถูกส่งซ้ำ
- แท่งล่าสุดที่ปิดแล้วนับเป็นแท่งปิดแม้ยังไม่มีการเทรดใหม่ (pool ที่มีช่วงเงียบ) — เดิม Entry / ขาย มาช้า 30–90 นาที

## [0.4.6] — 2026-12-01

### เปลี่ยน — กฎออกตามที่เจ้าของหมายถึง + แจ้งเตือน 2 จังหวะ + pool ซื้อขายบาง
Backtest 1 ธ.ค. (94 pool, เติมแท่งไม่มีการเทรดแบบเดียวกับ extension): ไม้กำไร 46.6% → 54.8%, median −1.2% → +1.7%
- **pool ซื้อขายบาง:** แท่งไม่มีการเทรดเกิน 25% ของ 288 แท่ง 15m ล่าสุด → ไม่มี Entry ทุกที่ (การ์ด `Wait` `Thin trading`, ลูกศร, แจ้งเตือน, Watching ท้าย Waiting `Thin trading`, backtest + หมายเหตุ `Thin trading: N% of bars had no trades`) · แทนกฎเดิม "ขาดช่วง > 25% → Incomplete data"
- **แท่งสัญญาณต้องมีการเทรดจริง** (volume > 0, ไม่ใช่แท่งเติม) ทั้ง Drop entry และ RSI sale · RSI ยังคำนวณบนซีรีส์ที่เติมแล้ว
- **ทุกทางออกตัดสินตอนแท่ง 15m ปิด:** Sell 10% = RSI **≥ 80** (เดิม > 80) **และ** ราคาปิด > ราคาเข้า · Floor เหมือนเดิม · **Stop = ราคาปิด ≤ stop** (เดิม low แตะ)
- **Backtest:** ทุกทางออกเข้าที่ราคาเปิดแท่งถัดไป (เดิม stop เข้าที่ราคา stop ระหว่างแท่ง) · floor จากราคาขายครั้งแรกที่ได้จริง · ตัวเทียบสุ่มใช้เฉพาะแท่งที่กลยุทธ์ใช้ได้
- **แจ้งเตือน 2 จังหวะ** สำหรับไม้ Holding (สแกนทุกรอบ priority high จากแท่งที่ยังไม่ปิด): `Stop reached` / `Floor reached` (เปิดเสมอ) · `RSI 80 reached` (Settings → Telegram `Early RSI alerts`, ปิดไว้ก่อน, sync) → แท่งปิดเข้ากฎ = `Stop Hit` / `Sell All` / `Sell 10%` · ไม่เข้า = `Closed above stop … keep holding` / `Closed above floor …` / `RSI closed at 77  no sale` แบบเงียบ · กันซ้ำต่อแท่งต่อชนิด
- Stop Hit: `Closed below $331K (−50%)` (เดิม `Touched`) พร้อมเวลาแท่ง
- side panel Holding และการ์ดบน Dexscreener: บรรทัด ochre `Stop reached, closes 18:30` ระหว่างที่แท่งยังไม่ปิด
- อัปเดตคำอธิบายใน `src/core/exits.ts`, spec §2/§3/§7, README, หน้า About

## [0.4.5] — 2026-12-01

### เปลี่ยน — Backtest อ่านแท่ง 15m ~30 วันจากกราฟ Dexscreener (เร็ว ไม่ใช้โควตา GeckoTerminal)
- page script มีคำสั่งใหม่ `history`: เฉพาะกราฟ 15m · เลื่อนช่วงที่มองเห็นย้อนไป 31 วัน อ่าน `exportData` ทุก 300 ms จนแท่งแรกถึง / จำนวนแท่งหยุดเพิ่ม 1.5 s / ครบ 8 s แล้ว**คืนช่วงที่มองเห็นเดิมเสมอ** · ไม่เปลี่ยน interval, symbol, เส้นวาด, indicator
- background ถามแท็บ Dexscreener ของ pair นั้น (รอ 10 s) · ใช้แท่งจากกราฟเมื่อครอบคลุม ≥ 20 วัน (ตรวจหน่วยแบบเดียวกับการ์ด ใช้แท่งที่ปิดแล้วเท่านั้น)
- ไม่ได้ → GeckoTerminal ย้อนหน้าละ 1000 แท่ง (`before_timestamp`) สูงสุด 3 หน้า หยุดที่หน้าไม่เต็ม / วันสร้าง pool · ตัดแท่งซ้ำ · cache แยก · 429 หลังได้แท่งพอแล้วใช้เท่าที่ได้
- backtest เก็บได้ถึง 3200 แท่ง (เดิมตัดที่ 2000) · ผลบันทึก `source: chart | geckoterminal`
- side panel: ปุ่มระหว่างรัน `Reading the chart` → (fallback) `Loading candles 1 of 3`… → `Running backtest` · การ์ด pair `… days of 15m candles, from the chart` / `from GeckoTerminal` · กราฟไม่ใช่ 15m → หมายเหตุ `Set the chart to 15m for a faster test` · pool อายุ < 3 วัน → `Pool is younger than 3 days, nothing to test yet`
- การ์ด, สแกน Watching, แจ้งเตือน ใช้ 1000 แท่งเหมือนเดิม

## [0.4.4] — 2026-11-30

### แก้ — หน้า Backtest หา tab Dexscreener ไม่เจอใน Microsoft Edge
- side panel ของ Edge ไม่มี "current window" → ลองหา tab ตามลำดับ: active + currentWindow → active + lastFocusedWindow → หน้าต่างปกติที่ focus ล่าสุด (`windows.getLastFocused`) แล้ว active tab ของหน้าต่างนั้น · เจอ tab dexscreener.com เมื่อไหร่หยุด · tab ที่ไม่มี url ข้าม
- อัปเดตคู่เหรียญเมื่อสลับหน้าต่างด้วย (`windows.onFocusChanged`) นอกจาก `tabs.onActivated` / `onUpdated`
- Diagnostics: บรรทัด `browser: Chrome | Edge | other` จาก UA
- Settings → Backup: ใน Edge มีหมายเหตุ `Edge syncs with the Microsoft account, not Google`

## [0.4.3] — 2026-11-30

### เปลี่ยน — แจ้งเตือน Telegram เป็นการ์ด (เจ้าของเลือกแบบ quote card + ปุ่ม)
- `parse_mode: HTML`: หัวตัวหนา, ตัวเลขใน `<blockquote>`, ท้ายเป็นวันที่ + เวลาเปิดแท่ง (`30 Nov, bar 18:30`, เวลาไทย) และ hashtag (`#FIONA`) · escape `& < >` ทุกค่า
- Entry: MC, 3d / 24h, Buy below, Stop · Sell 10%: MC + % เทียบราคาเข้า, RSI, `5th sale of 9 (sold 4 so far)` · Sell All: `Closed below floor …` · Stop Hit: `Touched … (−50%)` · ทั้งสี่แบบมีปุ่ม `Open on Dexscreener`
- กด Entered / Sold / Closed: บรรทัดเดียว ส่งแบบเงียบ (`disable_notification`) ไม่มีปุ่ม · Sold แสดงราคาตอนกด
- Telegram ไม่รับ HTML (`can't parse entities`) → ส่งซ้ำ 1 ครั้งเป็นข้อความล้วน · กันซ้ำ, retry, topic เหมือนเดิม · Chrome notifications ใช้ข้อความล้วนของการ์ดเดียวกัน
- ข้อความทดสอบ: `Test  Dexie Entry` / `Alerts are sent from this computer`

## [0.4.2] — 2026-11-30

### เพิ่ม — Backup ไป Google Sheet ของเจ้าของ (Apps Script web app)
- Settings → **Backup** (เหนือ Telegram): `Backup URL` (เฉพาะ `https://script.google.com/macros/s/<id>/exec`), `Backup key` (ช่องรหัส แสดงท้าย 4 ตัว) ใน `storage.sync` · URL เต็มและ key ไม่ขึ้น log / วินิจฉัย
- สถานะ `Last backup HH:MM` / `Not backed up yet` · ochre เมื่อเก่ากว่า 7 วันหรือข้อมูลเปลี่ยนหลัง backup · error สี clay · ปุ่ม `Back up now`, `Restore from backup`
- เขียนอัตโนมัติเฉพาะเครื่องที่เปิด `Send from this computer`: 30 วินาทีหลังการเปลี่ยนไม้ / ไม้ที่ปิด / Watching / ตั้งค่า / สวิตช์ลูกศร / Chat ID–Topic และวันละครั้ง · hash เท่าเดิม = ข้าม · POST `{ key, backup, tables }` แบบ text/plain (ไม่มี bot token, ไม่มี sendFromHere) · ตาราง Holding / Closed / Watching เวลาไทย
- Restore: GET `?key=` → ตรวจ schema เข้ม (ผิด = ไม่แตะข้อมูล บอกเหตุผล) → ยืนยันพร้อมจำนวน → รวมตาม id / คู่ (Watching ≤ 50) · ตั้งค่า / สวิตช์ / Chat ID / Topic แทนที่ · `Enter the bot token again` เมื่อ token ว่าง · ไม่ส่งแจ้งเตือนซ้ำสำหรับไม้ที่กู้คืน
- Diagnostics: Backup set / not set, ครั้งล่าสุดที่สำเร็จ, error ล่าสุด
- host permission: `https://script.google.com/*`, `https://script.googleusercontent.com/*` (เจ้าของขอ)

### เปลี่ยน
- ชื่อสั้น: `extName` = `Dexie Entry` (en / th)
- New icon: Moss tile, three cream rounded bars stepping down, a tilted gold coin (`docs/design/icon/icon.svg` for 48 / 128 px, `icon-small.svg` for 16 / 32 px; `npm run icons` draws them)

## [0.4.1] — 2026-11-30

v0.4.0 ออกไปโดยยังไม่มี entry floor — ให้ติดตั้ง v0.4.1 แทน (อัปเดตจาก 0.4.0 ข้อมูลอยู่ครบ ID เดิม)

### เปลี่ยน — จุดเข้า: entry floor (owner, 30 พ.ย.)
- ไม่เข้าเมื่อราคาปิดต่ำกว่าเมื่อ 3 วันก่อนเกิน 50%: Drop 15m ต้องมี `ราคาปิด ≥ ราคาปิด 288 แท่งก่อน × 0.50` ด้วย (`ENTRY.floor3d`, `DropCheck.tooDeep`) · ลงพอดี 50% ยังเข้าได้
- backtest 381 สัญญาณ 77 เหรียญ: กลุ่มที่ลงเกิน 50% ใน 3 วัน → 44% โดน stop, median ไม้ −29%
- การ์ด: `Wait` เหตุผล `3d drop > 50%` (ไม่มี Entry, ลูกศร Entry, แถว / เส้น Buy below) · side panel Watching: ท้าย Waiting คอลัมน์ขวา `3d drop > 50%` · สัญญาณรายวัน, ลูกศร, Telegram และ backtest ตามกฎใหม่ (แท่งที่ลึกเกินไม่กินสัญญาณของวัน)

## [0.4.0] — 2026-11-28

### เปลี่ยน — กฎขาย: floor แทน breakeven (owner, 30 พ.ย.)
- หลังขายครั้งแรก ขายที่เหลือเมื่อแท่ง 15m ปิด ≤ **floor = ราคาเข้า + (ราคาขายครั้งแรก − ราคาเข้า) / 2** (ครึ่งหนึ่งของกำไรตอนขายครั้งแรก ไม่ต่ำกว่าราคาเข้า) แทนการกลับมาที่ราคาเข้า · ตั้งครั้งเดียว ไม่ขยับ · ใช้งานจริง = ราคาตอนกด `Sold 10%` ครั้งแรก, backtest = ราคาปิดของแท่ง RSI > 80 แท่งแรก
- ตัวอย่าง: เข้า 1.00 ขายครั้งแรก 1.60 → floor 1.30 · ปิด 1.31 ถือต่อ · ปิด 1.30 → `Sell All`
- backtest 362 ไม้: ไม้กำไร 43% → 50%, median −1.9% → 0.0%, mean +14.3% → +15.9% · Sell 10% ที่ RSI > 80, สูงสุด 9 ครั้ง, moonbag, stop −50% เหมือนเดิม
- การ์ด / เส้นบนกราฟ: `Floor` แทน `Breakeven` · Telegram: `Sell All  …  Bar 21:00  floor 0.000950` · side panel Backtest: `Back to floor`

หน้าตาใหม่ทั้งหมดอยู่ใน [docs/side-panel-spec.md](docs/side-panel-spec.md) · แบบ: `docs/design/side-panel/`

> [!IMPORTANT]
> **Extension ID เปลี่ยนครั้งเดียวในเวอร์ชันนี้** (ตรึงเป็น `bacdgddjfhdlbilbhchicfgdbipgappl` ด้วย `key` ใน manifest) — Chrome มองเป็น extension ตัวใหม่ ข้อมูลเดิมไม่ตามมา หลังอัปเดตต้องใส่ใหม่: การตั้งค่า, Telegram (Bot token, Chat ID, Send from this computer), Watching และไม้ที่ถืออยู่ (กด `Entered` ใหม่) · ตั้งแต่นี้ทุกเครื่องได้ ID เดียวกัน ข้อมูลจึงซิงค์ผ่านบัญชี Google เดียวกันได้

### เปลี่ยน — side panel แทน popup
- กดไอคอนบน toolbar → เปิด side panel ของ Chrome (permission `sidePanel`) · ลบ popup (`src/popup`, `popup.html`, `popup.css`) · panel เปิดค้างได้ระหว่างสลับแท็บ
- 4 แท็บ: `Holding n` · `Watching n` · `Backtest` · `Settings` · หัว: `Telegram on / off`, ปุ่มสลับธีม · ท้าย: `Last scan HH:MM`, `Stop n%`
- ข้อมูลอัปเดตเองเมื่อ storage เปลี่ยน โดยไม่สร้างหน้าใหม่: ตำแหน่ง scroll, ข้อความ / focus ในช่องวางลิงก์, กลุ่มที่เปิดใน Watching และหน้าย่อยยังอยู่
- Holding: การ์ดต่อไม้ (ป้ายคำสั่ง `Sell 10%` / `Sell All` / `Stop Hit`, % ถ้าปิดตอนนี้, Entry, Stop, แถบขายแล้ว 9 ช่อง) · หัวหน้า `n up` / `n down`
- Watching: ช่องวางลิงก์บรรทัดเดียว (ปุ่ม Clear, Add) · 3 กลุ่มพับได้ `Ready to buy` / `Waiting` / `No trade` (เปิดทีละกลุ่ม จำไว้) · `Unwatch` ขึ้นเมื่อ hover / focus · เหรียญที่ข้อมูลไม่ครบหรือยังไม่เช็คอยู่ท้าย Waiting
- No trade แสดงเหตุผลสั้น (`Pool < 4d`, `Liq < $5K` …) — `safeNote` เก็บเหตุผลภาษาอังกฤษแทนชื่อข้อภาษาไทย (เหรียญเดิมเปลี่ยนเมื่อสแกนรอบถัดไป)
- Backtest เป็นแท็บ ตามแท็บที่เปิดอยู่ · แถวผล + baseline วันละครั้ง · `How trades ended` (Back to entry / Sold 9/9 / Stop / Still open) · ผลล่าสุดแสดงเมื่อเป็นคู่เดียวกับแท็บที่เปิด
- Settings: Trading (Stop loss, Show values as) · Chart (สวิตช์ลูกศร) · Appearance (Theme) · Telegram (ล่างสุด, `Topic n`) · Diagnostics / About · ไม่แสดง Card opacity แล้ว (ค่าเดิมยังเก็บไว้)

### เพิ่ม
- `key` ใน manifest: extension ID เดียวกันทุกเครื่อง ไม่ขึ้นกับ path ของโฟลเดอร์ (private key ไม่อยู่ใน repo — Load unpacked ไม่ต้องใช้)
- ธีม Terra สว่าง / มืด · ตั้งค่า `theme` = System / Light / Dark (ค่าเริ่มต้น System ตามเครื่อง) · ไม่กะพริบตอนเปิด
- ฟอนต์ Fraunces + DM Sans รวมในตัว extension (OFL) ไม่โหลดจาก Google · devDependencies `@fontsource/fraunces`, `@fontsource/dm-sans`
- Motion ตาม spec §6 (fade หน้า, accordion, สวิตช์, แถบ backtest) · `prefers-reduced-motion` → ไม่มี animation

## [0.3.0] — 2026-11-28

กฎใหม่ทั้งหมดอยู่ใน [docs/v0.3-spec.md](docs/v0.3-spec.md)

### เปลี่ยน — กรองเหรียญ 6 ข้อ (spec §1)
- แทน checklist เดิมทั้งหมด: ประเภทเหรียญ (stablecoin / wrapped / tokenized — `src/core/coinType.ts`), คู่เทรด, อายุ pool ≥ 4 วัน, liquidity ≥ $5K, Liq/MC ≥ 5% (MC ≤ $50M), ขายได้จริง · ใช้ข้อมูล Dexscreener อย่างเดียว ทุกเชน
- ลบ RugCheck, Honeypot.is, mint, freeze, LP lock, holder, socials, "pool < 2 ชม. → Wait" และ host permission `api.rugcheck.xyz` / `api.honeypot.is`
- เพิ่ม Tron ในรายการเชนที่ดึงแท่งเทียนจาก GeckoTerminal
- คู่เทรด: stablecoin / wrapped ทุกตัวผ่านทุกเชน (เช่น `USD₮`, WETH บน BSC) · เพิ่ม robinhood (ETH/WETH) · เชนที่ไม่อยู่ในรายการ = ผ่าน (เดิม ❔)
- ปุ่ม `Watch` · `Entered` · `Backtest` ใต้ Safety ขึ้นทุกสถานะยกเว้น Holding (รวม No trade / Incomplete data)

### เปลี่ยน — จุดเข้า Drop 15m (spec §2)
- แท่ง 15m ปิด ≤ ราคาปิด 288 แท่งก่อน × 0.87 **และ** ≤ ราคาปิด 96 แท่งก่อน × 0.91 → เข้าที่ราคาเปิดแท่งถัดไป
- การ์ดขึ้น `Entry` ทุกแท่งที่เข้าเงื่อนไข · แจ้งเตือน / backtest นับ **วันละ 1 สัญญาณ** ตามวัน Asia/Bangkok (แท่งแรกของวันที่เข้าเงื่อนไข) พร้อมเวลาแท่ง
- `Buy below` = min(ราคาปิด 288 แท่งก่อน × 0.87, 96 แท่งก่อน × 0.91) · การ์ด Wait: `24h`, `Buy below`, `3d / 24h`
- 15m เสมอ: ลบ TF อัตโนมัติ, ตัวเลือก TF (การ์ด, popup, watchlist) · GeckoTerminal ดึง 1000 แท่ง (เดิม 300) เพื่อให้มีราคาย้อนหลัง 3 วัน + วันนี้ · กราฟที่หยาบกว่า 15m → ใช้ GeckoTerminal และแสดง `Chart TF 1h`
- ลบ Pullback EMA20/VWAP, สัญญาณให้รอทั้งหมด (RSI > 80, ไล่ราคา, ยืดเกิน, volume หาย, ไส้บน, ขาลง, +500% 24h, Buy/Sell 1h) และเส้น `Watch EMA20/VWAP`

### เปลี่ยน — ทางออก 9 × 1/10 (spec §3)
- ไม้ = 10 ส่วน: ขาย 1/10 ทุกแท่ง 15m ที่ปิด RSI(14) > 80 (สูงสุด 9 ครั้ง) · ขายแล้ว ≥ 1 และแท่งปิด ≤ ราคาเข้า → `Sell all` · low แตะ stop → `Stop hit` · moonbag 1/10 ไม่ขายด้วยกฎใด
- Stop ค่าเริ่มต้น −50% ตั้งได้ 10–90% (ตั้งค่าอื่นของทางออกเดิมทั้งหมดถูกลบ)
- สถานะไม้ live มาจากการกดปุ่มเท่านั้น: `Sell 1/10` ค้างจนกด `Sold 1/10`, `Sell all` / `Stop hit` ค้างจนกด `Closed` (`src/core/exits.ts`)
- การ์ด Entry: `Stop  … −50%`, `Sell 1/10  RSI > 80  now NN` · เส้นบนกราฟ Entry / `Stop −50%`
- Backtest: สัญญาณแต่ละวัน = 1 ไม้แยกกัน · ขายตามกฎที่ราคาเปิดแท่งถัดไป, stop เช็คจาก low ก่อน, moonbag คิดที่ราคาปิดแท่งสุดท้าย
- ลบ ladder 9 ท่อนแบบ R (T1–T8), trailing ATR, time stop, moonbag stop, `plan.ts`, ตัวแก้ ladder, `Targets drawn`, baseline Ladder 3 / TP 1.5R/3R / Breakout

### เพิ่ม — การ์ด 4 สถานะ + ปุ่มในการ์ด (spec §5)
- สถานะ `Holding` (ไม้ที่กด `Entered`): `Sold n/9`, ราคาเข้า, Stop, `Breakeven` (เมื่อขายแล้ว ≥ 1), `Next sell  RSI > 80  now NN` · เมื่อเข้ากฎ แถวแรกเปลี่ยนเป็น `Sell 1/10` / `Sell all` / `Stop hit` พร้อมเวลาแท่ง
- Wait / Entry: `Watch`/`Unwatch`, `Entered`, `Backtest` อยู่แถวใต้ Safety เห็นก่อนกางการ์ด · Holding ยังเป็นปุ่มลัด 1 ปุ่มแถวเดียวกัน (`Sold 1/10` หรือ `Closed`) กดแล้วการ์ดไม่กาง
- `Entered` / `Edit entry` เปิดช่องราคาในการ์ด (ใส่ราคาปัจจุบันไว้ให้) → `Confirm` · `Undo` ย้อนการกดล่าสุด 1 ขั้น · `Closed` ย้ายไม้เข้าประวัติ ผลสุทธิแบบ backtest (ส่วนที่กดขายที่ราคาตอนกด, ที่เหลือรวม moonbag ที่ราคาตอนปิด, ต้นทุน 1.5%/ขา)
- ส่วนขยาย: ประวัติการกดของไม้นี้, ผลกรอง 6 ข้อ, อายุข้อมูล + แหล่งแท่ง, ปุ่มตามสถานะ
- ไม้ที่ถืออยู่ยังดึงกราฟแม้ตัวกรองไม่ผ่าน (stop ยังต้องเฝ้า) · เก็บไม้ทีละ key `trade:<id>` (`src/background/trades.ts`, `src/shared/trades.ts`)

### เปลี่ยน — เส้นบนกราฟ + สวิตช์ลูกศร (spec §6)
- เส้น: `Buy below` (Wait, เส้นประสี wait) · Entry + `Stop −50%` (Entry, Holding) · `Breakeven` (Holding หลังขาย ≥ 1) · ไม้ของผู้ใช้: ลูกศรขึ้นที่เวลากด Entered, ลูกศรลงที่เวลากด Sold, ป้ายผลเฉพาะตอน Closed — วาดจากเวลาที่บันทึกไว้ ไม่คำนวณ
- สวิตช์ในส่วนขยายของการ์ด `Entry signals` / `Sell signals` / `Closed trades` (Off ทั้งหมด, เก็บใน `chrome.storage.sync`, ใช้กับทุกเหรียญ): ลูกศรขึ้นที่แท่งสัญญาณของแต่ละวัน · ลูกศรลงทุกแท่ง 15m ที่ปิด RSI > 80 (ข้าม 100 แท่งแรก) · กราฟหยาบกว่า 15m ไม่วาดลูกศรสัญญาณ
- ลูกศรอยู่กับที่: แท่งปิดเท่านั้น, ผูกกับเวลาเปิดแท่งของกราฟเอง, แคชต่อ pair + หน่วยกราฟ + เวลาแท่ง + ชนิด (`storage.local`, ลบเกิน 30 วัน), วาดแบบ diff — ลบทั้งหมดที่เราวาดเฉพาะตอนเปลี่ยน symbol / หน่วยกราฟ
- ไม่แตะเส้นของผู้ใช้: ลบ/แก้เฉพาะ id ที่เราสร้าง (ไม่มี removeAllShapes) · เส้นของเราที่หายไปเพราะ Remove drawings ถูกวาดกลับในรอบถัดไป · เปลี่ยน TF ไม่ลบเส้นของเราอีกแล้ว
- ลบ: `Past trades on chart` (backtest บนกราฟ), เส้น T1–T8, ลูกศรสัญญาณของสถานะ Entry แบบเดิม

### เพิ่ม — Telegram (spec §7)
- ตั้งค่า: Bot token (แสดงแบบปิด `••••••••3f2a`), Chat ID, `Send alerts from this computer` (เก็บในเครื่อง ไม่ซิงค์), `Send test`, Chrome notifications (ค่าเริ่มต้นปิด)
- ข้อความตามตาราง §7: Entry (watchlist วันละ 1), Sell 1/10 ทุกแท่ง RSI > 80, Sell all, Stop hit (เฉพาะไม้ Holding), Entered / Sold n/9 / Closed (จากการกดปุ่ม — ตรวจจากการเปลี่ยนแปลงใน storage จึงส่งได้แม้กดจากเครื่องอื่น) · มีเวลาแท่ง HH:MM เวลาไทยทุกข้อความ
- กันซ้ำด้วย key `pair|เวลาแท่ง|ชนิด` เก็บ 7 วัน · retry 3 ครั้ง · ส่งไม่ได้ → error log + สถานะในหน้าวินิจฉัย · token ไม่ขึ้น log / วินิจฉัย
- ไม้ Holding สแกนทุกรอบก่อน watchlist (ใช้งบ GeckoTerminal ของรอบนั้นก่อน) · alarm ทำงานเมื่อมีไม้ถืออยู่แม้ watchlist ว่าง
- host permission ใหม่ `https://api.telegram.org/*` (ตามสเปค)
- ราคาในการ์ดและข้อความแสดง 3 หลักสำคัญตามตัวอย่างในสเปค (0.000731, 0.000366)

### เปลี่ยน — ซิงค์ข้ามเครื่อง (spec §8)
- `chrome.storage.sync`: watchlist (1 key ต่อเหรียญ `w:<id>`), ไม้ที่ถือ (`trade:<id>`), ตั้งค่า, Telegram, สวิตช์ลูกศร, buffer ไม้ที่เพิ่งปิด `rc:<id>` สูงสุด 50 (เก่าสุดหลุด) — ทุกเครื่องรวมเข้าประวัติ local ของตัวเองตาม tradeId · ไม่มี Import / Export
- คงไว้ใน `storage.local`: `Send alerts from this computer`, สถานะการสแกน, ประวัติเต็ม, แคชลูกศร, error log, key กันซ้ำของแจ้งเตือน
- เขียน sync เฉพาะ key ที่ค่าเปลี่ยน · เต็ม/ถี่เกิน → error ชัดเจน + log · การ์ดที่เปิดอยู่ตามการกดจากเครื่องอื่น (`storage.onChanged`)
- Migration schema 2 → 3: ย้ายตั้งค่า, watchlist, ไม้ที่ถือ จาก local → sync (ค่าที่อยู่ใน sync แล้วชนะ) · ไม้ที่ย้ายไม่ถูกส่งเป็นแจ้งเตือน "Entered" ซ้ำ

### เปลี่ยน — Popup แบบ minimal (spec §8.5)
- กว้าง 320 px สูงไม่เกิน 480 px (รายการเลื่อนเอง) · โทเคนสี/ฟอนต์เดียวกับการ์ด · ไม่มี emoji / ไอคอน / การ์ดซ้อน / ปุ่มทึบ / เงา · ปุ่ม = ตัวหนังสือ
- 3 แท็บ: `Holding` (เปิดมาเจอก่อน: ไม้ที่ถือ, คำสั่งที่รอ, ผลถ้าปิดตอนนี้, `Last scan`) · `Watching` (รับเฉพาะลิงก์หน้า pair, เรียง Entry → Wait ตามระยะถึง Buy below → `No trade (n)` พับไว้, `Unwatch` ตอนชี้, `n of 50`) · `Settings` (Stop, Telegram, Card opacity + ลิงก์ Backtest / Diagnostics / About)
- วงจรไม้: `Entered` ย้ายเหรียญจาก Watching ไป Holding (ไม่นับในโควตา 50) · `Closed` เหรียญกลับไป Watching — ถ้าเต็ม 50 การ์ดถามก่อน (`Close and remove` / `Cancel`)
- ลบแท็บ Backtest / วินิจฉัยเดิม (ย้ายเป็นหน้าย่อย), ตัวเลือก TF, ราคาแจ้งเตือน ≥ / ≤ ในรายการ, ระยะสแกน, ต้นทุนต่อขา / latency / Draw on chart ในหน้าตั้งค่า (ค่าเดิมยังใช้ตามค่าเริ่มต้น)

### เปลี่ยน — Backtest กฎใหม่ (spec §9)
- จุดเข้า Drop 15m วันละ 1 + ทางออก §3 · ต้นทุน 1.5%/ขา · เทียบกับ **เข้าวันละครั้งแบบไม่มีเงื่อนไข** (สุ่ม 1 แท่งต่อวัน 200 รอบ seed คงที่, ทางออกเดียวกัน)
- ผลสรุป: จำนวนไม้, เฉลี่ย, ค่ากลาง, % ไม้กำไร, กำไรรวม ÷ ขาดทุนรวม, **เฉลี่ยเมื่อตัด 5 ไม้ดีสุดออก** · ≥ 30 ไม้จึงสรุป · หน้า Backtest ใน popup แสดงข้อจำกัด survivorship

### เอกสาร
- README "เงื่อนไขเข้าออก" เป็น v0.3 ทั้งหมด · SPEC.md ชี้ไปที่ `docs/v0.3-spec.md` สำหรับ §4–§6 และ UI ใน §8 · สกิล UI อัปเดตตัวอย่างการ์ด Wait / Entry / Holding / No trade, ปุ่มลัด, สวิตช์ลูกศร และกฎไม่แตะเส้นของผู้ใช้

## [0.2.0] — 2026-11-25

### เปลี่ยน — กลยุทธ์: Ladder 9 ท่อนแบบ R
- ทางออกใหม่: **20% ที่ 1.5R**, ท่อนละ 10% ที่ 2.5R / 4R / 6R / 9R / 12R / 18R / 25R และ **moonbag 10%** (R = ระยะ SL + ต้นทุนไปกลับ, เป้าวัดเป็นกำไรสุทธิหลังหักต้นทุน)
- หลัง T1: SL = ทุน + ต้นทุนไปกลับ · ท่อน 2–8 ที่เหลือใช้ `max(ทุน + ต้นทุน, ราคาปิดสูงสุด − k × ATR)` k = 3 (2 เมื่อ RSI > 85) · โดนแล้วขายทุกท่อนยกเว้น moonbag · moonbag stop −50% จากราคาปิดสูงสุด · time stop 24 ชม. เดิม
- ตั้งค่า R / % ได้ทีละท่อน (บันทึกได้เมื่อรวม = 100%)
- Backtest เทียบ ladder 9 ท่อน vs ladder 3 ขั้นเดิม vs TP 1.5R/3R vs random · สรุปได้เมื่อ ≥ 30 ไม้ (เดิม 10)

### เพิ่ม — บนกราฟ
- ตอน `Wait` วาดเส้น `Watch EMA20` / `Watch VWAP` (เส้นประสี wait) เมื่อราคาอยู่เหนือโซน
- **Past trades on chart** (ค่าเริ่มต้นปิด): จุดเข้า/ออกของ backtest 20 เทรดล่าสุด ป้ายผลสุทธิ
- ตาราง: `Next` = เป้า 3 ท่อนถัดไป · ส่วนที่กาง: T1–T8 + trail stop + moonbag stop

### แก้
- การ์ดไม่ขยับ/เปลี่ยนขนาดตอนกาง/หุบอีกต่อไป (กว้างคงที่ 280 px, คอลัมน์ตายตัว, สงวนที่แถบเลื่อน, ไม่มี transition)

### เปลี่ยน — UI บนหน้า Dexscreener (M10, สกิล `dexscreener-native-ui`)
- **ลบแผงลอย** → ตารางเล็กในมุมขวาบนของกราฟ (ซ้ายแกนราคา ใต้แถบเครื่องมือ) หน้าตาแบบ indicator ของ TradingView: 4 สถานะ `Entry` / `Wait` / `No trade` / `Incomplete data`, ไม่เกิน 6 แถว, คลิกเพื่อขยายดูแผนครบ + checklist + อายุข้อมูล
- **วาดบนกราฟผ่าน TradingView API** ตอน `Entry`: ลูกศรที่แท่งสัญญาณ, เส้น Entry / Stop / T1–T8 — ล็อก ไม่บันทึก ลบเองเมื่อเปลี่ยน symbol / TF ไม่แตะเส้นของผู้ใช้
- **ป้ายสำรอง** บรรทัดเดียวมุมขวาล่าง เมื่อหากราฟไม่เจอ / กราฟเล็ก / เลื่อนออกจอ
- **แท่งเทียนจากกราฟ** (`exportData`) ตอนอยู่หน้าเหรียญ — เทียบหน่วยกับราคา API ก่อน (กราฟเริ่มต้นเป็น Market Cap), TF ไม่เข้ากันหรือเทียบไม่ได้ → GeckoTerminal
- `Incomplete data` แทน 🟡 ที่มีข้อมูลขาด — ไม่แสดง Entry เมื่อข้อมูลไม่ครบ
- ตั้งค่าใหม่: `Draw on chart`, `Targets drawn`, ความทึบตาราง · คำเตือนและข้อจำกัดย้ายไป popup → ตั้งค่า → เกี่ยวกับ
- selector ทั้งหมดอยู่ใน `src/content/anchors.ts` + `npm run check:anchors` (Playwright, dev dependency `playwright-core` 1.65.0)
- ต้องใช้ Chrome 120+ (page script ใน MAIN world ของ iframe กราฟ)

## [0.1.1] — 2026-11-25

แจกให้ทีมติดตั้งง่ายขึ้น — ไม่มีการเปลี่ยนแปลงใน extension เอง

### เปลี่ยน
- ไฟล์ติดตั้ง `meme-entry-vX.Y.Z-ติดตั้งไฟล์นี้.zip` (ไฟล์จริงชื่อ `…-install.zip` เพราะ GitHub ไม่รับชื่อไฟล์ภาษาไทย): แตกไฟล์แล้วได้โฟลเดอร์ `meme-entry-extension` ที่ Load unpacked ได้ทันที พร้อม `วิธีติดตั้ง.txt` ภาษาไทย (ติดตั้ง + วิธีอัปเดต)
- push tag `v*` → GitHub Actions ตรวจ (typecheck, lint, test, build) แล้วสร้าง GitHub Release แนบไฟล์ติดตั้ง + `SHA256SUMS` และใส่ CHANGELOG ของเวอร์ชันนั้นในคำอธิบาย
- README หัวข้อแรกเป็น "ติดตั้ง" ลิงก์ไปหน้า Releases ล่าสุด พร้อมคำเตือนว่าอย่ากดปุ่ม Source code
- เลิกเก็บ zip ไว้ใน repo (`releases/`) — ดาวน์โหลดเวอร์ชันเก่าได้จากหน้า Releases แทน

## [0.1.0] — 2026-11-25

เวอร์ชันแรกที่ใช้จริง (M1–M9 ใน SPEC)

### ฟีเจอร์
- แผงลอยบนหน้า pair ของ Dexscreener: verdict ❌ / ⏳ / 🟡 / ✅ พร้อมเหตุผล, checklist ความปลอดภัย, ข้อมูลตลาด, ลิงก์เช็คต่อ
- Checklist ความปลอดภัย: liquidity ≥ $5K, Liq/MC, ขายได้จริง, mint / freeze, LP ล็อก, holder, RugCheck (Solana), Honeypot.is (ETH/BSC/Base)
- Pullback Ladder: เงื่อนไขเข้า 4 ข้อบนแท่งที่ปิดแล้ว + สัญญาณให้รอ · TF อัตโนมัติตามอายุ pool (< 2 ชม. ไม่เทรด)
- แผน SL / TP แบบบันได: ขั้น 1 ที่ 1.5R สุทธิหลังหักต้นทุน → ย้าย SL ไปทุน + ต้นทุน, ขั้น 2 ที่ +30%, trailing 3×ATR, time stop 24 ชม. · แสดงเป็น % และ R เท่านั้น (ไม่มีขนาดไม้)
- Watchlist ≤ 50 เหรียญ: เพิ่มหลายเหรียญทีเดียว, สแกนเบื้องหลังด้วย chrome.alarms, แจ้งเตือนราคา (ครั้งเดียว) และ setup ใหม่ (กันซ้ำต่อแท่ง)
- Backtest บนเหรียญที่เปิดดู เทียบ TP คงที่, Breakout และ Random entry 200 รอบ (seed คงที่) · ต้นทุนคงที่ % ต่อขา
- test ล็อกกฎที่ตกลงกัน (`tests/rules.test.ts`)

### ความเสถียร (SPEC §9)
- Fail-safe: ข้อมูลส่วนไหนโหลดไม่ได้หรือผิดรูปแบบ → ❔ ไม่มีทางได้ ✅ · แผงแสดง "❔ ข้อมูลที่ขาด" และอายุข้อมูลแต่ละแหล่ง
- ไม่ทราบอายุ pool → ⏳ (เดิม TF อัตโนมัติจะเลือก 1h และข้ามกฎ 2 ชม.) · RugCheck ได้แค่ summary → Mint/Freeze/Holder เป็น ❔ (เดิมไม่แสดงเลย) · Honeypot.is จำลองไม่สำเร็จ → ❔ (เดิมนับเป็นผ่าน)
- ตรวจโครงสร้าง response ทุก API ด้วย validator ที่เขียนเอง (ไม่มี dependency เพิ่ม)
- Network: timeout 15 วิ, retry 5xx/network/timeout สูงสุด 3 ครั้งแบบ backoff + jitter, 429 พักคิวของ API นั้น (เคารพ `Retry-After`), cache TTL: pair 30 วิ / แท่งเทียนตาม TF / RugCheck 15 นาที
- MV3: state ทั้งหมดอยู่ใน storage, bulk add ทำต่อได้หลัง worker ถูก kill, handler รันซ้ำได้, notification id มาจาก key ของแจ้งเตือน
- Content script: อ่านแค่ URL, Shadow DOM, Navigation API + poll URL, กันแผงซ้ำ, หยุดตัวเองเมื่อ extension ถูก reload
- Storage: schema version 2 + migration จากข้อมูลเดิม (ลบ field ขนาดไม้, ซ่อมรายการเสีย/ซ้ำ), จัดการพื้นที่เต็ม
- Numeric: sanitize แท่งเทียน (ค่าผิด, ราคา ≤ 0, เวลาซ้ำ, เติมช่วงที่ขาด), กัน NaN ในแผนและ backtest, แสดงราคาเล็กมากแบบ exponent
- Error log ในเครื่อง 100 รายการ + แท็บ 🩺 วินิจฉัย + ปุ่มคัดลอก (ไม่ส่งออกนอกเครื่อง)
- Tooling: ESLint (ห้าม floating promise / eval / innerHTML / เรียกเครือข่ายนอก http.ts), TypeScript เข้มขึ้น, `npm run check`, `npm run check:live`, `npm run release`
