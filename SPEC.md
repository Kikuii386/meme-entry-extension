# Meme Entry Extension — SPEC

Chrome extension (Manifest V3) ที่ทำงานบนหน้า Dexscreener: เช็คความปลอดภัยของเหรียญ, หาจุดเข้าแบบ **Pullback Ladder**, วางแผน SL/TP, ดู watchlist และแจ้งเตือน พร้อม backtest เพื่อพิสูจน์ว่ากลยุทธ์ทำเงินได้จริงหลังหักต้นทุน

> **v0.3 (27 พ.ย. 2026):** [docs/v0.3-spec.md](docs/v0.3-spec.md) แทนที่ §4 (checklist → กรอง 6 ข้อ), §5 (Pullback Ladder → Drop 15m + ขาย 1/10 ที่ RSI > 80), §6 (แจ้งเตือน → Telegram) และเนื้อหาตาราง/เส้นใน §8 — ส่วนอื่น (สถาปัตยกรรม, stability §9, release) ยังใช้ตามเดิม ถ้าสองไฟล์ขัดกัน ให้ยึด v0.3-spec
>
> เอกสารนี้สรุปจากบทสนทนาใน Claude (20–24 พ.ย. 2026) — Claude ใน IDE: อ่านไฟล์นี้ทั้งหมดก่อนเริ่ม แล้วทำตาม "ลำดับงาน" ด้านล่าง

---

## 0. ไฟล์อ้างอิงใน repo

| ไฟล์ | คืออะไร |
|---|---|
| `reference/meme-entry-scanner.html` | เว็บแอปต้นแบบที่ **ทดสอบแล้ว** กับ API จริง — logic ใน `<script id="logic">` (pure functions: `emaArr`, `rsiArr`, `vwapArr`, `pivotLows`, `safetyChecks`, `analyzeChart`, `decide`, `holderStats`, `lpLocked`, `isConcentrated`, `marketFlags`) และ `<script id="ui">` (`loadPair`, `loadRug`, `loadHP`, `gtFetch` rate limiter, watchlist) ให้ port มาเป็น TypeScript ได้เลย |
| `docs/research-report.md` | รายงานวิจัยเทียบ 11 เงื่อนไขเข้าเทรด + ตัวกรองความปลอดภัย (ภาษาไทย) — เหตุผลเบื้องหลังกฎในเอกสารนี้ |

**ห้าม** copy โค้ดจาก extension ของน้อง (`EA Volume Breakout for DEX Screener`, `~/Documents/ea-signals-extension-v0.1.5`) จนกว่าเจ้าของจะอนุญาต — ใช้เป็นไอเดียได้ (ladder exits, วาด marker บนกราฟ, backtest engine)

---

## 1. ขอบเขต

**ทำ (v0.1)**
- ตารางมุมกราฟบนหน้า pair ของ Dexscreener (`https://dexscreener.com/<chain>/<pairAddress>`) แสดงผลตัดสิน (❌ / ⏳ / 🟡 / ✅ → `No trade` / `Wait` / `Incomplete data` / `Entry`) + เหตุผล + แผน SL/TP และวาดเส้นบนกราฟ (§8)
- Checklist ความปลอดภัย (ข้อ 4) — ถ้าไม่ผ่าน ขึ้น ❌ ทับทุกสัญญาณ
- กลยุทธ์ Pullback Ladder (ข้อ 5)
- Watchlist สูงสุด 50 เหรียญ สแกนเบื้องหลัง + Chrome notifications (ข้อ 6)
- Backtest บนเหรียญที่เปิดดู + เทียบกับ baseline (ข้อ 7)
- UI ภาษาไทย

**ไม่ทำ**
- ไม่ต่อ wallet, ไม่ส่งคำสั่งซื้อขาย, ไม่อ่านหน้าเว็บอื่นนอกจาก dexscreener.com
- ไม่โหลดโค้ดจากภายนอก (no remote code, no eval)

---

## 2. สถาปัตยกรรม

- **TypeScript + esbuild** (bundle เป็น `dist/`), เทสด้วย **vitest**
- `manifest.json` (MV3)
  - `permissions`: `storage`, `notifications`, `alarms`
  - `host_permissions` (เท่านี้เท่านั้น):
    - `https://dexscreener.com/*`
    - `https://api.dexscreener.com/*`
    - `https://api.geckoterminal.com/*`
    - `https://api.rugcheck.xyz/*`
    - `https://api.honeypot.is/*`
- **background service worker**: เรียก API ทั้งหมด (คิว rate limit กลางที่เดียว), cache, watchlist scan ด้วย `chrome.alarms` (ขั้นต่ำ 1 นาที), notifications
- **content script** (dexscreener.com, isolated world): อ่าน chain/pair จาก URL (หน้าเป็น SPA — ต้องดักการเปลี่ยน URL), วางตารางมุมกราฟ (Shadow DOM เพื่อกัน CSS ชน), ส่ง message ไป background
- **page script** (`src/page`, MAIN world, ทุก frame ของ dexscreener.com): หากราฟ TradingView, อ่านแท่งเทียนด้วย `exportData`, วาดเส้นด้วย `createShape` — คุยกับ content script ผ่าน `window.postMessage` (เช็ค channel + origin)
- selector / ชื่อ global ของ Dexscreener และ TradingView ทั้งหมดอยู่ไฟล์เดียว: `src/content/anchors.ts`
- **popup**: watchlist (เพิ่มหลาย CA ทีเดียว), ตั้งค่า (ค่าต้นทุนต่อขา, TF, ช่วงสแกน), ผล backtest — ไม่มีขนาดไม้/เงินต่อไม้ ทุกตัวเลขแสดงเป็น % และ R เท่านั้น
- เก็บ state ใน `chrome.storage.local`

---

## 3. แหล่งข้อมูล (ทดสอบ CORS แล้ว — เรียกได้ทั้งจาก origin ปกติและ `null`)

| API | Endpoint | Rate limit | หมายเหตุ |
|---|---|---|---|
| Dexscreener | `GET /latest/dex/tokens/{tokenAddress}` | 300/นาที | คืน `pairs[]` หลาย pool |
| Dexscreener | `GET /latest/dex/pairs/{chain}/{pair1,pair2,…}` | 300/นาที | ≤ 30 คู่ต่อครั้ง ใช้ batch ราคา watchlist |
| GeckoTerminal | `GET /api/v2/networks/{net}/pools/{pool}/ohlcv/{minute\|hour}?aggregate=N&limit=300&currency=usd` | **~10/นาที แบบไม่มี key** (เอกสารเก่าบอก 30) | `ohlcv_list` = `[ts, o, h, l, c, v]` **ใหม่สุดก่อน** — ต้อง sort; ไม่มีแท่งช่วงที่ไม่มีเทรด |
| RugCheck | `GET /v1/tokens/{mint}/report` (fallback `/report/summary`) | ไม่ทราบ — เว้น ≥ 1 วิ | Solana เท่านั้น |
| Honeypot.is | `GET /v2/IsHoneypot?address=…&chainID=1\|56\|8453` | ไม่ทราบ | ETH / BSC / Base |

**คิว GeckoTerminal**: เว้นห่าง 6.5 วินาทีต่อครั้ง, ถ้าได้ HTTP 429 พัก 60 วินาที (ดู `gtFetch` ในไฟล์ reference)

**chain → GeckoTerminal network**: `solana→solana, ethereum→eth, bsc→bsc, base→base, arbitrum→arbitrum, polygon→polygon_pos, avalanche→avax, ton→ton, sui→sui-network`

**ฟิลด์ที่ใช้ (ยืนยันกับข้อมูลจริงแล้ว)**
- Dexscreener pair: `chainId, dexId, labels[], pairAddress, baseToken{address,symbol,name}, priceUsd, txns.{m5,h1,h6,h24}.{buys,sells}, volume.*, priceChange.*, liquidity.usd, fdv, marketCap, pairCreatedAt (ms), info.{socials,websites,imageUrl}`
- RugCheck report: `mintAuthority, freezeAuthority` (null = ปิดแล้ว), `rugged`, `risks[{name,level:'danger'|'warn'}]`, `topHolders[{address,owner,pct (เป็น %), insider}]`, `markets[{pubkey, marketType, lp.lpLockedPct}]`, `knownAccounts{addr:{name,type:'AMM'…}}`
- Honeypot.is: `honeypotResult.isHoneypot`, `simulationResult.{buyTax,sellTax}`, `contractCode.openSource`

---

## 4. กรองเหรียญ (v0.3)

> **แทนที่ด้วย [docs/v0.3-spec.md](docs/v0.3-spec.md) §1** — กรอง 6 ข้อจากข้อมูล Dexscreener เท่านั้น (ประเภทเหรียญ, คู่เทรด, อายุ pool ≥ 4 วัน, liquidity ≥ $5K, Liq/MC, ขายได้จริง) · RugCheck / Honeypot.is / mint / freeze / LP / holder / socials ถูกลบออกแล้ว พร้อม host permission ของสองเว็บนั้น

### เลือก pool
- ใช้ pool ที่ **มีการเทรด 24h มากที่สุด** (buys+sells) ในกลุ่มที่ `liquidity.usd ≥ 1000` — **ห้ามเลือกตาม liquidity สูงสุด** (เจอ pool ปลอม liquidity $15M ที่ไม่มีเทรด)
- ถ้าผู้ใช้อยู่บนหน้า pair ใด ให้ใช้ pair นั้น
- Liquidity รวม (ใช้คำนวณ Liq/MC) = รวมเฉพาะ pool ของเหรียญเดียวกันที่ txns 24h ≥ max(20, 1% ของ pool หลัก)

---

## 5. จุดเข้า Drop 15m + ทางออก

> **จุดเข้าแทนที่ด้วย [docs/v0.3-spec.md](docs/v0.3-spec.md) §2** — Drop 15m: แท่ง 15m ปิด ≤ 3 วันก่อน × 0.87 และ ≤ 24 ชม. ก่อน × 0.91 และ ≥ 3 วันก่อน × 0.50 (entry floor, 30 พ.ย.), แท่งสัญญาณมีการเทรดจริงและ pool ไม่บาง (แท่งไม่มีการเทรด ≤ 25% ของ 288 แท่ง, v0.4.6), เข้าที่ราคาเปิดแท่งถัดไป, วันละ 1 สัญญาณ (Asia/Bangkok) · ไม่มี TF อัตโนมัติ (15m เสมอ) · เลิก Pullback และสัญญาณให้รอทั้งหมด

### ทางออก

> **แทนที่ด้วย [docs/v0.3-spec.md](docs/v0.3-spec.md) §3** — ไม้ = 10 ส่วน, ทุกกฎตัดสินที่แท่ง 15m ปิด (v0.4.6): ขาย 1/10 ทุกแท่งที่ปิด RSI(14) ≥ 80 เหนือราคาเข้าและมีการเทรด (RSI เหมือนกราฟ: คำนวณเฉพาะแท่งที่มีการเทรด — v0.8.0) (สูงสุด 10 จนทุนคืน แล้ว 9 — v0.6.0) · ขายแล้ว ≥ 1 และแท่งปิด ≤ floor (ราคาเข้า + ครึ่งหนึ่งของกำไรตอนขายครั้งแรก) → ขายที่เหลือของ 9 ส่วน · แท่งปิด ≤ ราคาเข้า × (1 − stop) → ขายที่เหลือของ 9 ส่วน (stop ค่าเริ่มต้น 50%, ตั้งได้ 10–90) · backtest ขายที่ราคาเปิดแท่งถัดไปทุกกรณี · 1/10 สุดท้ายเก็บไว้เฉพาะเมื่อทุนคืน (Σ 0.1 × ราคาขาย / ราคาเข้า ≥ 1, v0.5.0) ไม่งั้น Sell All / Stop Hit ขายหมด · ทุนไม่คืนขายด้วย Sell 10% ได้ครบ 10 ส่วน (v0.6.0) · แจ้งเตือน 2 จังหวะ (แตะระหว่างแท่ง → เตือน, ปิด → ยืนยัน) · ลบ ladder R, trailing ATR, time stop, moonbag stop

---

## 6. Watchlist & แจ้งเตือน

> **แจ้งเตือนแทนที่ด้วย [docs/v0.3-spec.md](docs/v0.3-spec.md) §7** — Telegram (ข้อความตามตาราง §7, กันซ้ำ `pair + barTime + kind` 7 วัน, ส่งจากเครื่องที่เปิด `Send alerts from this computer` เท่านั้น), ไม้ Holding สแกนทุกรอบก่อน watchlist, Chrome notifications เป็นสวิตช์ (ปิดไว้ก่อน)

- เพิ่มได้จากปุ่ม `Add to watchlist` ในตารางมุมกราฟ (ส่วนขยาย) หรือวางหลาย CA/ลิงก์ใน popup (คั่นด้วยบรรทัด/เว้นวรรค/จุลภาค, ตัดซ้ำ) — สูงสุด 50
- ตอนเพิ่ม: รัน checklist ความปลอดภัย, เก็บผลสรุป; ตัวที่ ❌ ไม่สแกนกราฟ · ทุกเหรียญ (รวมตัวที่เคยผ่าน, v0.8.4) เช็คใหม่ก่อนส่ง `Entry` / `Entry reached` และในรอบสแกนไม่เกินทุก 6 ชม. ต่อเหรียญ · เช็คใหม่แล้วตก → No trade ไม่ส่งแจ้งเตือน · เหรียญที่ถืออยู่ (pair เดียวกัน หรือ token เดียวกันใน pool อื่น) ไม่อยู่ใน watchlist และไม่มีแจ้งเตือนเข้า (v0.8.4)
- **v0.8.3 สแกนเครื่องเดียว** (แทนการวนด้านล่าง): ดู `docs/v0.3-spec.md` §7 "สแกนเครื่องเดียว"
- **v0.8.8 ไม่พลาดคำสั่งขาย** (outbox, ไม้ละ 1 ใบ, ไม่มีแท่งเทียน, เตือนซ้ำ): ดู `docs/v0.3-spec.md` §7
- ทุกรอบ (1/2/5 นาที): ราคาทุกตัวผ่าน Dexscreener batch; สัญญาณกราฟวนทีละตัวผ่านคิว GeckoTerminal (รอบละ `floor(interval/6.5s) − 1` ตัว) แสดงให้ผู้ใช้เห็นว่าแต่ละตัวถูกเช็คทุกกี่นาที
- (v0.8.2) แท่งของแต่ละ pool เก็บใน `storage.local` (`gtc:…`) — รอบถัดไปขอแค่ 30 แท่งล่าสุดแล้วรวมตามเวลาแท่ง (ได้ผลเท่ากับดึง 1000 แท่ง); ดึงเต็ม 1000 แท่งเมื่อไม่มีที่เก็บ / เก่ากว่า 1 วัน / แท่งที่เก็บไม่ต่อกับแท่งใหม่ · ลำดับ: ไม้ที่ถือก่อนทุกรอบ → Ready to buy ทุกรอบ → ตัวที่ไม่ได้อ่านนานที่สุด (ไม่เกิน 15 นาทีเมื่องบพอ) · ที่อยู่ pool ที่เก็บต้องเป็น `pairAddress` จาก Dexscreener (Solana ตัวพิมพ์เล็กล้วน GeckoTerminal ตอบ 404) — Entered / Watch ใช้ที่อยู่จริง, migration แก้ของเดิม, 404 → ค้นหาครั้งเดียวแล้วลองใหม่ · Diagnostics: `last cycle` = เวลารอบล่าสุด + จำนวน request ตามชนิด
- แจ้งเตือน: เกิด setup ใหม่ (กันซ้ำด้วย `setupName@candleTime`) · ราคาถึงเป้า (above / below) **เอาออกแล้วใน v0.4.8** — ไม่มีเป้าราคาที่ไหนเลย
- ปุ่ม "คัดลอกรายชื่อ CA" สำรองรายชื่อ

---

## 7. Backtest

> **กฎใหม่อยู่ใน [docs/v0.3-spec.md](docs/v0.3-spec.md) §9** — กฎ §2 + §3, ต้นทุน 1.5%/ขา, เทียบกับเข้าวันละครั้งแบบไม่มีเงื่อนไข (สุ่ม 1 แท่งต่อวัน) + ทางออกเดียวกัน, สรุป: จำนวนไม้ / เฉลี่ย / ค่ากลาง / % ไม้กำไร / กำไรรวม ÷ ขาดทุนรวม / เฉลี่ยเมื่อตัด 5 ไม้ดีสุด, ≥ 30 ไม้จึงสรุป, แสดงข้อจำกัด survivorship · ด้านล่างคือเนื้อหาเดิมของ v0.2

เป้าหมาย: ตอบว่า Pullback Ladder **กำไรเฉลี่ยต่อไม้หลังหักต้นทุนเป็นบวกไหม** — ไม่ใช่อัตราชนะ

- Fill ที่ **open ของแท่งถัดไป** (+ ตัวเลือก latency); stop/target fill ที่ราคาจริงของแท่งที่แตะ — ถ้าเปิด gap ทะลุ stop ให้ fill ที่ open (ไม่ใช่ราคา stop)
- ต้นทุน **ต่อขา** ปรับได้ (Settings → Trading, 0–10%), ค่าเริ่มต้น **0.5%** ตั้งแต่ v0.5.0 (เดิม **1.5%**) (Pump.fun fee 1.25%/ขา + slippage) เป็นต้นทุนคงที่ทุกไม้ — ไม่คิด slippage ตามขนาดไม้ และแสดงหมายเหตุใน UI ว่ายังไม่รวม
- ผลลัพธ์: จำนวนไม้, กำไรเฉลี่ยต่อไม้ (% และ R), win rate, profit factor, max drawdown, median vs mean
- เทียบบนข้อมูลชุดเดียวกัน: **Ladder 9 ท่อน** (หลัก) vs **Ladder 3 ขั้นแบบเดิม** vs **TP ตายตัว 1.5R/3R** vs **Random entry** (ตัวกรองเดียวกัน, ทางออก ladder 9 ท่อน, seed คงที่) — ถ้าไม่ชนะ random = ไม่มี edge · Breakout (close > high 20 แท่ง + volume ≥ 2.5× avg) ยังแสดงด้วย
- **สรุปผลได้เมื่อ ≥ 30 ไม้** (ต่ำกว่านั้นขึ้น "น้อยเกินกว่าจะสรุป")
- **ข้อจำกัดที่ต้องแสดงใน UI**: เทสได้เฉพาะเหรียญที่เปิดดู (ส่วนใหญ่ยังไม่ตาย) → ผลดีเกินจริง (survivorship bias); ข้อมูล 300 แท่งจาก GeckoTerminal ไม่พอสำหรับข้อสรุป
- v0.2: backtest แยกนอก extension (script) บน universe ที่รวมเหรียญที่ตายแล้ว + walk-forward + Deflated Sharpe / PBO

---

## 8. UI บนหน้า Dexscreener

> **ตาราง เส้น ลูกศร และปุ่มแทนที่ด้วย [docs/v0.3-spec.md](docs/v0.3-spec.md) §5–§6** (การ์ด Wait / Entry / Holding / No trade + ปุ่มลัด, เส้น Buy below / Entry / Stop / Floor, ลูกศรสัญญาณแบบสวิตช์ที่อยู่กับที่) · popup แบบ minimal §8.5 · ซิงค์ §8 — ตารางด้านล่างคือของ v0.2

รายละเอียดเต็มอยู่ในสกิล `.claude/skills/dexscreener-native-ui/SKILL.md` — ต้องดูเหมือน indicator ของ TradingView ไม่ใช่แผงแอป **ไม่มีแผงลอยแล้ว**

| ส่วน | เมื่อไร | เนื้อหา |
|---|---|---|
| **ตารางมุมกราฟ** (หลัก) | เจอ iframe กราฟ ≥ 300×200 px และอยู่ในจอ | มุมขวาบนในกราฟ ซ้ายของแกนราคา ใต้แถบเครื่องมือ · ตาม `ResizeObserver` + scroll/resize |
| **เส้นบนกราฟ** | เจอ TradingView API และสถานะเป็น Entry และรู้หน่วยของกราฟ | ลูกศรที่แท่งสัญญาณ, เส้น Entry (ประ), Stop (ทึบ), T1/T2 (จุด) ที่อยู่เหนือราคา — lock, ไม่บันทึก, ไม่ undo · ลบก่อนวาดใหม่และเมื่อเปลี่ยน symbol / TF · ไม่แตะเส้นของผู้ใช้ · `createShape` timeout 3 วิ · พังแล้วเขียน `Chart lines unavailable` ในส่วนขยาย |
| **ป้ายสำรอง** | หา iframe ไม่เจอใน ~10 วิ, กราฟเล็กไป, หรือเลื่อนกราฟออกจอ | บรรทัดเดียว มุมขวาล่าง: verdict + setup/เหตุผล + TF / Stop · log `chart-not-found` ครั้งเดียว |

- สี/ฟอนต์ตามธีมมืดของ TradingView (`--up #089981`, `--down #F23645`, `--wait #F7A600`, …) · 12/18 px · ตัวเลข tabular · มุม 2 px · ไม่มีเงา / gradient / emoji / ตัวพิมพ์ใหญ่ล้วน / ประโยคอธิบาย · ความทึบพื้นปรับได้ 0.4–1
- ข้อความในตาราง (ภาษาอังกฤษแบบเทรดเดอร์ — test ล็อกไว้):
  - **Entry** (6 แถว): `Entry  Pullback 15m` · `Entry price` · `Stop … −3.4%` · `T1 … +11.9%` · `Next  +18%  +27%  +40%` (T2–T4) · `Safety  Passed / N warnings`
  - **Wait** (≤ 4): `Wait  <เหตุผล ≤ 3 คำ>` (เช่น `RSI 84`, `+48% vs EMA20`, `Vol fading`, `Below VWAP`, `Pool < 2h`, `No pullback`) · `Watch  <ราคา>  EMA20/VWAP` · `Stop if entered  … −x%` · `Safety`
  - **No trade** (2): `No trade  <ข้อแรกที่ไม่ผ่าน>` (เช่น `Mint open`, `LP 32%`, `Top holder 9%`) · `Safety  N checks failed`
  - **Incomplete data**: `Incomplete data  <แหล่งที่ขาด>` (`RugCheck`, `LP lock`, `Candles`, `Pool age`…) — **ไม่แสดง Entry เมื่อข้อมูลไม่ครบ** (เดิม = 🟡 ที่มี ❔)
  - ลำดับ: No trade → (อายุ pool ไม่ทราบ → Incomplete) → Pool < 2h → แท่งเทียนขาด → ไม่มีเทรด → Wait → ข้อมูลขาด → Entry → Wait (ยังไม่มี setup)
- คลิกตาราง (หรือ Enter) → ขยายในที่: แผนครบ (Entry, Stop, 1R รวมต้นทุน, **T1–T8** พร้อม R และ % ที่ขาย, Stop หลัง T1, `Trail stop  3 ATR` (หรือ 2 ATR เมื่อ RSI ร้อน), `Moonbag 10% stop  High −50%`, Time stop, `Stop distance  Over 30%`), เงื่อนไขเข้า 4 ข้อ + RSI, checklist ความปลอดภัยทั้งหมด, อายุข้อมูล + แหล่งแท่งเทียน, ปุ่มตัวหนังสือ `Add to watchlist` / `Run backtest` / TF · คลิกอีกครั้งหรือ Escape เพื่อย่อ
- target = ทางออกจริงของ ladder 9 ท่อน (T1–T8) · เส้นบนกราฟวาดตาม `Targets drawn` (T1 / T1–T3 / ทั้งหมด) เฉพาะเป้าที่อยู่เหนือราคา
- **ไม่มี layout shift ตอนกาง/หุบ**: การ์ดกว้างคงที่ 280 px ทั้งตอนหุบและกาง, ขอบบนและขวาอยู่ที่เดิม กางยืดลงล่างอย่างเดียว (จากป้ายสำรอง: ยึดขอบขวาและล่างเดิม กางขึ้นบน) · `table-layout: fixed` คอลัมน์ label / value / % กว้างตายตัว ข้อความยาวตัดด้วย … พร้อม title · `scrollbar-gutter: stable` · แถวปุ่มเป็น grid ไม่ wrap · ไม่มี transition ของขนาดหรือตำแหน่ง
- **Wait**: วาดเส้น `Watch EMA20` / `Watch VWAP` (horizontal ray เส้นประสี wait) ที่ราคา Watch — เฉพาะเมื่อราคาอยู่เหนือโซน ลบเมื่อสถานะเปลี่ยน
- **Past trades on chart** (ค่าเริ่มต้นปิด): จุดเข้า (arrow up สีเทา) / ออก (arrow down เขียวถ้ากำไรสุทธิ แดงถ้าขาดทุน ป้ายเฉพาะผลสุทธิ เช่น `+12%`) ของ backtest 20 เทรดล่าสุด เฉพาะเมื่อ TF ของกราฟตรงกับ backtest · backtest รันเองเบื้องหลัง 1 ครั้งต่อเหรียญ+TF โดยไม่ทับผลล่าสุดใน popup
- ราคาใช้ `fmtPrice` ไม่มี `$` · % มีเครื่องหมายเสมอ ใช้ minus จริง (U+2212)
- **escape ทุก string จาก API** (ชื่อเหรียญมี HTML ได้) — UI สร้าง DOM ด้วย textContent เท่านั้น
- คำเตือน "ไม่ใช่คำแนะนำทางการเงิน" และข้อจำกัดของเช็คความปลอดภัยอยู่ใน popup (ตั้งค่า → เกี่ยวกับ) ไม่อยู่บนกราฟ
- ตั้งค่าใน popup: `Draw on chart` เปิด/ปิด · `Targets drawn` (T1 / T1–T3 / ทั้งหมด) · ความทึบตาราง · `Past trades on chart`

### แท่งเทียนจากกราฟ (ตอนอยู่หน้าเหรียญ)
- อ่านด้วย `exportData({ includeTime, includeSeries })` → ส่ง background → ผ่าน schema → **เทียบหน่วยกับราคาจาก API**: กราฟ Dexscreener เริ่มต้นเป็น Market Cap และสลับ USD / quote ได้ — เลือกหน่วยที่ราคาปิดล่าสุดห่างจาก API ≤ 20% (price-usd, price-native, mcap-usd, mcap-native) ถ้าไม่เข้าหน่วยไหน หรือเข้าหลายหน่วยที่ต่างกัน → ไม่ใช้
- TF ของกราฟตรงกับ TF ของกลยุทธ์ → ใช้ตรงๆ · กราฟละเอียดกว่าและหารลงตัว → รวมแท่ง (UTC) · หยาบกว่า / หารไม่ลงตัว / ไม่มี Volume / หลังรวม (นับแท่งที่ไม่มีเทรดด้วย) เหลือ < 290 แท่ง / หน่วยไม่ตรง → **การ์ดไม่ตัดสิน บอกเหตุผล** (v0.8.7, docs/v0.3-spec.md §5) ไม่เรียก GeckoTerminal
- เส้นที่วาดคูณด้วย factor ของหน่วยกราฟ เพื่อให้ตรงกับแกนที่ผู้ใช้เห็น · รู้หน่วยไม่ได้ → ไม่วาด
- ความปลอดภัยใช้ข้อมูล API เท่านั้น — Dexscreener เปลี่ยนหน้าเว็บได้แค่ทำให้ UI ย้ายหรือหาย ส่วนแท่งเทียนจากหน้าเว็บผ่านการเช็คหน่วยกับ API ก่อนเสมอ

---

## 9. Stability requirements

ก่อนออกเวอร์ชันใช้จริง **ความเสถียรสำคัญกว่าฟีเจอร์** — ทุกข้อด้านล่างต้องมี test ยืนยัน

### Fail-safe
- ข้อมูลส่วนไหนโหลดไม่ได้หรือผิดรูปแบบ → รายการนั้นเป็น **❔** และ **ห้ามได้ ✅ ทุกกรณี** (❔ ลด verdict เหลือ 🟡 อย่างดีที่สุด)
- ตารางมุมกราฟขึ้น **`Incomplete data` + แหล่งที่ขาด** และส่วนขยายแสดง `Missing` ทุกแหล่ง (RugCheck, Honeypot.is, แท่งเทียน, อายุ pool, Market Cap, txns ฯลฯ)
- กรณีเฉพาะ:
  - ไม่ทราบอายุ pool (ไม่มี `pairCreatedAt`) → ถือว่าอาจ < 2 ชม. → ⏳ และไม่ดึงกราฟแบบ TF อัตโนมัติ
  - RugCheck ได้แค่ summary → Mint / Freeze / Holder เป็น ❔
  - Honeypot.is จำลองไม่สำเร็จ / ไม่มีผลภาษี → ❔
  - แท่งเทียนขาดช่วง > 25% → ❔ (🟡 อย่างดีที่สุด)
  - ไม่มี `txns` (Dexscreener ส่งเสมอ ถ้าหายแปลว่าข้อมูลเสีย) → ❔ · `priceChange` ที่ขาดบางช่วงถือว่าปกติ (Dexscreener ไม่ส่งช่วงที่ไม่มีเทรด)
- Watchlist ใช้กฎเดียวกัน: สถานะ/แจ้งเตือน setup ขึ้น ✅ ได้เฉพาะเมื่อความปลอดภัยผ่านครบและข้อมูลกราฟครบ ไม่งั้นเป็น 🟡 — ตั้งแต่ v0.7.3 แสดงเป็น Entry ที่ต้องเช็คก่อน: side panel `Entry, check safety` / `Entry, check candles` (ochre ใน Ready to buy) และการ์ด Telegram มีบรรทัด `Safety: Sells 24h unknown, check before buying` / `Candles incomplete`

### ตรวจ response
- ตรวจโครงสร้าง response ของทุก API ด้วย validator ที่เขียนเอง (`src/core/validate.ts`, ไม่เพิ่ม dependency) — schema อยู่ที่ `src/core/schemas.ts` ตรวจเฉพาะ field ที่โค้ดใช้
- ไม่ตรง = error (`SchemaError` ระบุ API และ path) → ส่วนนั้นเป็น ❔ — ยกเว้น pair ใน list ของ Dexscreener ที่เสียทีละตัว: ตัดตัวนั้นทิ้งและบันทึก log
- RugCheck `/report` ต้องมี `mintAuthority` / `freezeAuthority` (null = ปิดแล้ว; string หรือ object = ยังเปิด) — object ว่างจึงไม่มีทางอ่านเป็น "ปิดแล้ว"

### Network
- timeout **15 วิ** ต่อครั้ง
- retry เฉพาะ 5xx / network error / timeout / 429 แบบเว้นระยะเพิ่มขึ้น + jitter (~1, 2, 4 วิ × 0.5–1.5) **สูงสุด 3 ครั้ง** · 4xx อื่นและ response ผิดรูปแบบไม่ retry
- **429** → พักคิวของ API นั้น (Dexscreener / RugCheck / Honeypot.is 30 วิ, GeckoTerminal 60 วิ หรือตาม `Retry-After` ถ้านานกว่า สูงสุด 5 นาที) แล้วค่อยลองใหม่
- cache มี TTL: pair **30 วิ**, แท่งเทียน **ตาม TF** (⅕ แท่ง, 30 วิ – 5 นาที), RugCheck / Honeypot.is **15 นาที** · error ไม่ถูก cache
- แสดง **อายุข้อมูล** ของแต่ละแหล่งในส่วนขยายของตาราง

### MV3 service worker
- ไม่เก็บ state สำคัญในหน่วยความจำ — ทุกอย่างอยู่ใน `chrome.storage.local` (cache และคิวในหน่วยความจำมีได้ เพราะหายแล้วแค่เรียก API ใหม่)
- ตั้งเวลาด้วย `chrome.alarms` เท่านั้น · listener ลงทะเบียนแบบ synchronous ที่ top level
- ทุกครั้งที่ worker เริ่ม: migrate storage → เคลียร์ flag "กำลังทำงาน" ที่ค้างจาก worker ที่ถูก kill → ทำงานที่ค้างต่อ (bulk add เก็บรายการที่เหลือไว้ใน storage)
- handler ทุกตัว **รันซ้ำได้โดยไม่เพี้ยน** (idempotent): เพิ่มเหรียญกันซ้ำด้วย pool id / token, แจ้ง setup กันซ้ำด้วย `setup@candleTime` (บันทึกก่อนแจ้ง), แจ้งราคาเคลียร์ค่าใน write เดียวกับที่สร้างแจ้งเตือน, notification id มาจาก key ของแจ้งเตือน (ซ้ำ = แทนที่)

### Content script / page script
- แตะหน้าเว็บผ่าน `src/content/anchors.ts` ที่เดียว: ทุก anchor มีหลายวิธีเรียงลำดับ ใช้วิธีแรกที่เจอ ถ้าไม่เจอเลย → ป้ายสำรอง · `npm run check:anchors` เปิดหน้า pair จริง (Playwright + Chrome) รายงานว่าเจอ anchor ไหน — **รันก่อนทุก release**
- ตารางอยู่ใน Shadow DOM (closed) ที่ `:host { all: initial }`
- page script หากราฟใหม่ทุกครั้งก่อนใช้ (object เปลี่ยนเมื่อเปลี่ยน symbol / TF) · iframe ของกราฟถูก `document.open()` ได้ → ใส่ listener ซ้ำทุกครั้งที่ดู (ทุก 5 วิ, ซ้ำ = no-op) · รับ message เฉพาะ origin `https://dexscreener.com` และ channel ของเรา
- ตรวจจับการเปลี่ยนหน้าใน SPA: Navigation API + event ของกราฟเอง (symbol / interval) · แท็บที่เห็นอยู่ดูซ้ำทุก 5 วิเป็น fallback, แท็บที่ซ่อนไม่มี timer (v0.8.8, v0.3-spec §5) · เปลี่ยน symbol / TF บนกราฟ → ลบเส้นของเรา + วิเคราะห์ใหม่
- **กันฉีดซ้ำ**: script ชุดที่สองไม่ทำงานถ้าชุดแรกยังอยู่; ตอน mount ลบตารางอื่น (และแผงลอยรุ่นเก่า) ทิ้ง; ถ้า extension ถูก reload (context หาย) script เก่าหยุด ลบตารางและเส้นของตัวเอง

### Storage
- มี `schemaVersion` + migration ทีละขั้น (pure function `planMigration` + `runMigrations`) — รันซ้ำได้, ข้อมูลจากเวอร์ชันใหม่กว่าไม่แตะ, ทุกค่าที่อ่านจาก storage ผ่าน normalize
- พื้นที่เต็ม (quota) → ตัด log เหลือ 20 รายการ + ลบผล backtest ที่เก็บไว้ แล้วลองใหม่ 1 ครั้ง · ยังเต็ม → error ภาษาไทยที่บอกวิธีแก้

### Numeric
- กัน NaN / Infinity / หารศูนย์ / ราคาเล็กมาก (เช่น 1e-12) / แท่งเทียนขาดช่วง
- แท่งเทียนผ่าน `sanitizeCandles` ก่อนคำนวณเสมอ: ตัดแท่งที่ค่าไม่ใช่ตัวเลข / ราคา ≤ 0 / volume ติดลบ, แก้ high/low, ตัดเวลาซ้ำ, **เติมช่วงที่ขาดด้วยแท่งราคาเดิม volume 0** (GeckoTerminal ไม่ส่งแท่งที่ไม่มีเทรด), เก็บไม่เกิน 600 แท่ง
- แสดงราคาเล็กกว่า 1e-10 แบบ exponent (ไม่ปัดเป็น 0)

### Error log ในเครื่อง
- เก็บ error ล่าสุด **100** รายการ (ซ้ำติดกันภายใน 10 นาทีนับรวม) ใน `chrome.storage.local`
- popup มีแท็บ **🩺 วินิจฉัย** แสดง error + ปุ่ม **"คัดลอกข้อมูลวินิจฉัย"** (เวอร์ชัน, schema, settings, จำนวนเหรียญต่อเชน, สถานะคิว, error — ไม่มีรายชื่อ CA / wallet)
- **ห้ามส่งข้อมูลออกนอกเครื่อง** — คัดลอกไปวางเองเท่านั้น (lint บังคับให้มีแค่ `src/background/http.ts` ที่เรียกเครือข่ายได้)

### Tests
- fixture จาก response จริงหลายแบบ: pumpswap, Orca, DLMM, CLMM, CPMM, EVM (Base), เหรียญเสี่ยง rug (mint ยังเปิด, LP ไม่ล็อก), RugCheck summary, not found / 404 · กรณี response ผิดรูปแบบ, 429, timeout ทดสอบด้วย fetch จำลอง
- `npm run check:anchors` เปิดหน้า Dexscreener จริง (Chrome มีหน้าต่าง — Cloudflare กัน headless) รายงาน anchor ที่เจอ (exit 1 = ขาด, 2 = โหลดไม่ได้) · `-- --extension` โหลด `dist/` เช็คว่า page script + ตารางขึ้น
- `npm run check:live` เรียก API จริงทีละตัว เช็คว่ารูปแบบยังตรง schema (exit 1 = รูปแบบเปลี่ยน, 2 = ติดต่อไม่ได้) — รันเองเป็นครั้งคราว ไม่อยู่ใน `npm test`
- TypeScript strict (+ `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`) + ESLint (typescript-eslint, ห้าม floating promise, ห้าม `eval` / `innerHTML`, ห้ามเรียกเครือข่ายนอก http.ts)
- `npm run check` = lint + typecheck + test + build

### Release
- commit `package-lock.json` · dependency ให้น้อยที่สุด: **ไม่มี runtime dependency**, dev dependency pin เวอร์ชันตรงตัว
- ทุก release: bump version (package.json / lockfile / manifest ต้องตรงกัน) + `CHANGELOG.md` + git tag `vX.Y.Z` — ใช้ `npm run release -- X.Y.Z`
- push tag `v*` → GitHub Actions รัน typecheck + lint + test + build + zip แล้วสร้าง **GitHub Release** แนบ `meme-entry-vX.Y.Z-install.zip` (ชื่อที่แสดงในหน้า Release: `meme-entry-vX.Y.Z-ติดตั้งไฟล์นี้.zip` — GitHub ไม่ยอมให้ชื่อไฟล์ asset มีภาษาไทย) + `SHA256SUMS` และใช้ CHANGELOG ของเวอร์ชันนั้นเป็นคำอธิบาย — tag ต้องตรงกับ package.json ไม่งั้น workflow ล้ม
- zip สำหรับทีม (`npm run zip`): ไฟล์ทั้งหมดอยู่ในโฟลเดอร์ `meme-entry-extension/` + `วิธีติดตั้ง.txt` (ไทย, UTF-8 BOM) → แตกไฟล์แล้ว Load unpacked โฟลเดอร์นั้นได้ทันที · ชื่อไฟล์ใน zip ตั้ง flag UTF-8 ให้ Windows / macOS อ่านชื่อไทยถูก
- zip ไม่เก็บใน repo (`releases/`, `artifacts/` อยู่ใน .gitignore) — ย้อนกลับเวอร์ชันได้จากหน้า GitHub Releases
- README หัวข้อแรกคือ "ติดตั้ง" ลิงก์ไป `releases/latest` และเตือนว่าอย่ากดปุ่ม Source code

---

## 10. ลำดับงาน

1. **M1** โครง repo: TS + esbuild + vitest, manifest, โหลดแบบ unpacked ได้
2. **M2** port logic จาก `reference/` เป็น `src/core/*.ts` + unit test (ใช้ fixture จาก response จริง)
3. **M3** background: API client + คิว rate limit + cache
4. **M4** content script: แผงบนหน้า pair (safety + verdict + แผน)
5. **M5** Pullback Ladder exits + แสดงแผน
6. **M6** popup: watchlist + bulk add + alarms + notifications
7. **M7** backtest + ตารางเทียบ baseline
8. **M8** เก็บงาน: settings, i18n, README, ทดสอบกับเหรียญจริงหลายประเภท (pumpswap, Orca, DLMM, EVM)
9. **M9 Stability** (ก่อนออกเวอร์ชันใช้จริง): ทำตามข้อ 9 "Stability requirements" ทั้งหมด แล้วออก release แรกด้วย `npm run release`
10. **M10 Native UI** (v0.2.0): ลบแผงลอย → ตารางมุมกราฟ + เส้นผ่าน TradingView API + ป้ายสำรอง ตามสกิล `dexscreener-native-ui`, แท่งเทียนจาก `exportData` ตอนอยู่หน้าเหรียญ, test ตามข้อ 7 ของสกิล, `npm run check:anchors`
11. **M11** (v0.2.0): ไม่มี layout shift ตอนกาง/หุบ, Ladder 9 ท่อนแบบ R (ladder 3 ขั้นเป็น baseline), เส้น Watch ตอน Wait, เทรดในอดีตบนกราฟ

ทุก milestone: commit แยก, รัน `npm run check` (lint + typecheck + test + build) ผ่านก่อน commit

---

## 11. คำถามที่ยังค้าง

- ~~แท่งเทียนภายในของ Dexscreener หรือ GeckoTerminal อย่างเดียว~~ → M10: ใช้ `exportData` ของกราฟตอนอยู่หน้าเหรียญ (เช็คหน่วยกับ API ก่อน) และ GeckoTerminal สำหรับ watchlist / backtest (v0.8.7: การ์ดไม่มี fallback)
- แท่งของ Dexscreener บางแท่ง high < close (เห็นใน legend ของกราฟเองด้วย) — `sanitizeCandles` แก้ high/low ให้ ATR จึงอาจต่างจาก GeckoTerminal เล็กน้อย
- ขอใช้โค้ด/ไอเดียจาก extension ของน้องได้แค่ไหน → ถามน้องก่อน
