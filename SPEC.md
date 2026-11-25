# Meme Entry Extension — SPEC

Chrome extension (Manifest V3) ที่ทำงานบนหน้า Dexscreener: เช็คความปลอดภัยของเหรียญ, หาจุดเข้าแบบ **Pullback Ladder**, วางแผน SL/TP, ดู watchlist และแจ้งเตือน พร้อม backtest เพื่อพิสูจน์ว่ากลยุทธ์ทำเงินได้จริงหลังหักต้นทุน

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

## 4. Checklist ความปลอดภัย

### เลือก pool
- ใช้ pool ที่ **มีการเทรด 24h มากที่สุด** (buys+sells) ในกลุ่มที่ `liquidity.usd ≥ 1000` — **ห้ามเลือกตาม liquidity สูงสุด** (เจอ pool ปลอม liquidity $15M ที่ไม่มีเทรด)
- ถ้าผู้ใช้อยู่บนหน้า pair ใด ให้ใช้ pair นั้น
- Liquidity รวม (ใช้คำนวณ Liq/MC) = รวมเฉพาะ pool ของเหรียญเดียวกันที่ txns 24h ≥ max(20, 1% ของ pool หลัก)

### เกณฑ์ (❌ = ไม่ผ่าน → verdict ❌ ทันที, ⚠️ = เตือน → ลดเป็น 🟡)

| ข้อ | ❌ | ⚠️ | หมายเหตุ |
|---|---|---|---|
| Liquidity pool | < $5K | — | |
| Liquidity รวม / MC | < 5% | < 10% | MC > $50M → ลดเป็น ⚠️ (เหรียญใหญ่ ratio ต่ำเป็นปกติ) |
| ขายได้จริง | 24h buys > 30 และ sells = 0 | sells < 5% ของ buys | |
| โซเชียล | — | ไม่มีลิงก์ | |
| Mint authority (SOL) | ยังเปิด | | |
| Freeze authority (SOL) | ยังเปิด | | |
| LP lock/burn (SOL) | < 50% | < 90% | **ข้ามข้อนี้** (แสดง ❔) ถ้า pool เป็น concentrated: `labels` มี wp/DLMM/CLMM/DAMM หรือ `marketType` มี orca/dlmm/clmm/whirl/damm หรือ `dexId==='orca'` — pool แบบนี้ไม่มี LP token |
| กระเป๋าใหญ่สุด (ไม่นับ pool) | > 5% | | ตัดกระเป๋าที่ address/owner ตรงกับ string ใดๆ ใน `markets[]` หรือ `knownAccounts` type/name ตรง amm/pool/lp/curve/pump/raydium/meteora/orca; เหรียญอายุ > 30 วัน → ลดเป็น ⚠️ (มักเป็นกระเป๋า exchange) |
| Top 10 รวม | > 30% | > 20% | กฎเดียวกับข้อบน |
| Insider (RugCheck) | | มี | |
| RugCheck risks | level = danger | level = warn | |
| Rugged | true | | |
| Honeypot (EVM) | isHoneypot | | |
| Sell tax (EVM) | > 10% | > 5% | |
| LP (EVM) | | แสดง ❔ — ตรวจไม่ได้ | |
| **อายุ pool** | — | **< 2 ชม. → verdict ⏳ เสมอ** | rug ส่วนใหญ่เกิดใน ~93 นาทีแรก |

### ข้อจำกัดที่ต้องแสดงให้ผู้ใช้รู้
- เช็ค mint/freeze/LP กันได้แค่ ~1/4 ของ rug บน Solana; ~76% เป็น pump-and-dump ที่ผ่านเช็คพวกนี้
- จำกัด holder ต่อกระเป๋า → แตกเหรียญไว้หลายกระเป๋าในเครือเดียวกันหลบได้ (v0.2: รวมกลุ่มกระเป๋าที่เชื่อมกัน)
- Concentrated pool ถอน liquidity ได้ (กรณี LIBRA) — v0.2: เช็คว่าใครถือ position

---

## 5. กลยุทธ์ Pullback Ladder

ตัดสินจาก **แท่งที่ปิดแล้วล่าสุด** (`i = n-2`) — แท่งสุดท้ายยังไม่ปิด

### Timeframe อัตโนมัติ (ตามอายุ pool)
`< 2h → ไม่เทรด` · `2–24h → 5m` · `1–7 วัน → 15m` · `> 7 วัน → 1h` (ผู้ใช้เลือกเองได้)

### Indicator
EMA 9, EMA 20 (seed ด้วย SMA), RSI 14 (Wilder), ATR 14, VWAP (สะสมตั้งแต่แท่งแรกที่โหลด), volume เฉลี่ย 20 แท่ง — ต้องมี ≥ 30 แท่ง และแท่งล่าสุดต้องไม่เก่ากว่า max(4×TF, 30 นาที) ไม่อย่างนั้น ⏳ "ไม่มีการเทรดช่วงหลัง"

### เงื่อนไขเข้า (ต้องครบ)
1. `EMA9 > EMA20` และ `close > EMA20`
2. low ต่ำสุดของ 3 แท่งล่าสุด ≤ `max(EMA20, VWAP) × 1.015` และ `close ≥ min(EMA20, VWAP)`
3. volume เฉลี่ย 3 แท่งก่อนหน้า < volume เฉลี่ย 20 แท่ง (ย่อด้วย volume ต่ำ)
4. แท่งปิดเขียว (`close > open`)

### เงื่อนไขให้รอ (มีข้อใดข้อหนึ่ง → ⏳)
RSI > 80 · เขียว ≥ 3 แท่งติดรวม > 20% · close > EMA20 เกิน 15% · ราคาขึ้นแต่ volume 3 แท่งล่าสุด < 60% ของช่วงก่อน · ไส้บนยาว ≥ 2 ใน 3 แท่ง (ไส้ > 2× body และ > 3% ของราคา) · ต่ำกว่าทั้ง EMA20 และ VWAP · +500% ใน 24h · Buy/Sell 1h < 0.8 (เมื่อ txns ≥ 20)

### ทางออก: Ladder 9 ท่อนแบบ R (v0.2)
**R** = ระยะ SL + ต้นทุนไปกลับ (= ขาดทุนจริงถ้าโดน SL) · เป้าแต่ละท่อนวัดเป็น **กำไรสุทธิหลังหักต้นทุน**: ราคาเป้า = `entry × (1 + ต้นทุนไปกลับ + r × R)`

| ส่วน | กฎ (ค่าเริ่มต้น) |
|---|---|
| SL แรก | `min(low ของจุดย่อ × 0.99, entry − 1.5 × ATR)` คุมทั้งไม้ (รวม moonbag) จนกว่าจะถึง T1 — ถ้า SL ห่าง > 30% แสดงคำเตือน (`Stop distance  Over 30%`) ไม่ขยับ SL |
| T1 | ขาย **20%** ที่ **1.5R** แล้ว SL ของทุกท่อนที่เหลือ = `entry × (1 + ต้นทุนไปกลับ)` (ทุน + ต้นทุน) |
| T2…T8 | ขายท่อนละ **10%** ที่ **2.5R, 4R, 6R, 9R, 12R, 18R, 25R** (แท่งเดียวผ่านหลายเป้าได้) |
| stop ของท่อน 2–8 หลัง T1 | `max(ทุน + ต้นทุน, highestClose − k × ATR)` · **k = 3**, ลดเป็น **2 เมื่อ RSI(14) > 85** · โดน stop → ขาย**ทุกท่อนที่เหลือ ยกเว้น moonbag** |
| Moonbag | **10%** ที่เหลือ · stop = **−50% จากราคาปิดสูงสุด** (เริ่มหลัง T1) |
| Time stop | ยังไม่ถึง T1 ภายใน 24 ชม. (นับเป็นจำนวนแท่งตาม TF) → ออกทั้งหมด |

- ต้นทุนไปกลับบวกครั้งเดียว (เหมือน v0.1) — เป้าสูงๆ จึงได้สุทธิต่ำกว่า r × R เล็กน้อย (ต้นทุนของขาออกคิดบนราคาที่สูงขึ้น)
- settings แก้ R และ % ของแต่ละท่อน + % moonbag ได้ — **บันทึกได้เมื่อผลรวม = 100% และ R เพิ่มขึ้นทีละท่อน** · ค่าที่เก็บไว้ผิดกฎ → ใช้ค่าเริ่มต้น
- ladder 3 ขั้นแบบเดิม (⅓ ที่ 1.5R สุทธิ → SL ทุน, ⅓ ที่ +30%, ที่เหลือ trail 3 ATR) เก็บไว้เป็น baseline ใน backtest ด้วยค่าเดิมแบบตายตัว
- stop ที่ขยับขึ้น (ทุน / trail / moonbag) มีผลตั้งแต่แท่งถัดไป · แท่งเดียวแตะทั้ง stop และเป้า → นับ stop ก่อน

ค่าทั้งหมดเป็น **ค่าเริ่มต้นเพื่อทดสอบ** — ปรับได้ใน settings

---

## 6. Watchlist & แจ้งเตือน

- เพิ่มได้จากปุ่ม `Add to watchlist` ในตารางมุมกราฟ (ส่วนขยาย) หรือวางหลาย CA/ลิงก์ใน popup (คั่นด้วยบรรทัด/เว้นวรรค/จุลภาค, ตัดซ้ำ) — สูงสุด 50
- ตอนเพิ่ม: รัน checklist ความปลอดภัย, เก็บผลสรุป; ตัวที่ ❌ ไม่สแกนกราฟ
- ทุกรอบ (1/2/5 นาที): ราคาทุกตัวผ่าน Dexscreener batch; สัญญาณกราฟวนทีละตัวผ่านคิว GeckoTerminal (รอบละ `floor(interval/6.5s) − 1` ตัว) แสดงให้ผู้ใช้เห็นว่าแต่ละตัวถูกเช็คทุกกี่นาที
- แจ้งเตือน: ราคาถึงเป้า (ครั้งเดียวแล้วล้าง), เกิด setup ใหม่ (กันซ้ำด้วย `setupName@candleTime`)
- ปุ่ม "คัดลอกรายชื่อ CA" สำรองรายชื่อ

---

## 7. Backtest

เป้าหมาย: ตอบว่า Pullback Ladder **กำไรเฉลี่ยต่อไม้หลังหักต้นทุนเป็นบวกไหม** — ไม่ใช่อัตราชนะ

- Fill ที่ **open ของแท่งถัดไป** (+ ตัวเลือก latency); stop/target fill ที่ราคาจริงของแท่งที่แตะ — ถ้าเปิด gap ทะลุ stop ให้ fill ที่ open (ไม่ใช่ราคา stop)
- ต้นทุน **ต่อขา** ปรับได้, ค่าเริ่มต้น **1.5%** (Pump.fun fee 1.25%/ขา + slippage) เป็นต้นทุนคงที่ทุกไม้ — ไม่คิด slippage ตามขนาดไม้ และแสดงหมายเหตุใน UI ว่ายังไม่รวม
- ผลลัพธ์: จำนวนไม้, กำไรเฉลี่ยต่อไม้ (% และ R), win rate, profit factor, max drawdown, median vs mean
- เทียบบนข้อมูลชุดเดียวกัน: **Ladder 9 ท่อน** (หลัก) vs **Ladder 3 ขั้นแบบเดิม** vs **TP ตายตัว 1.5R/3R** vs **Random entry** (ตัวกรองเดียวกัน, ทางออก ladder 9 ท่อน, seed คงที่) — ถ้าไม่ชนะ random = ไม่มี edge · Breakout (close > high 20 แท่ง + volume ≥ 2.5× avg) ยังแสดงด้วย
- **สรุปผลได้เมื่อ ≥ 30 ไม้** (ต่ำกว่านั้นขึ้น "น้อยเกินกว่าจะสรุป")
- **ข้อจำกัดที่ต้องแสดงใน UI**: เทสได้เฉพาะเหรียญที่เปิดดู (ส่วนใหญ่ยังไม่ตาย) → ผลดีเกินจริง (survivorship bias); ข้อมูล 300 แท่งจาก GeckoTerminal ไม่พอสำหรับข้อสรุป
- v0.2: backtest แยกนอก extension (script) บน universe ที่รวมเหรียญที่ตายแล้ว + walk-forward + Deflated Sharpe / PBO

---

## 8. UI บนหน้า Dexscreener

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
- TF ของกราฟตรงกับ TF ของกลยุทธ์ → ใช้ตรงๆ · กราฟละเอียดกว่าและหารลงตัว → รวมแท่ง (UTC) · หยาบกว่า / หลังรวมเหลือ < 60 แท่ง → **ใช้ GeckoTerminal** (เหตุผลแสดงใน `Chart candles`)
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
- Watchlist ใช้กฎเดียวกัน: สถานะ/แจ้งเตือน setup ขึ้น ✅ ได้เฉพาะเมื่อความปลอดภัยผ่านครบและข้อมูลกราฟครบ ไม่งั้นเป็น 🟡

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
- page script หากราฟใหม่ทุกครั้งก่อนใช้ (object เปลี่ยนเมื่อเปลี่ยน symbol / TF) · iframe ของกราฟถูก `document.open()` ได้ → ใส่ listener ซ้ำทุก 1 วิ (ซ้ำ = no-op) · รับ message เฉพาะ origin `https://dexscreener.com` และ channel ของเรา
- ตรวจจับการเปลี่ยนหน้าใน SPA: Navigation API + poll URL ทุก 0.8 วิเป็น fallback · เปลี่ยน symbol / TF บนกราฟ → ลบเส้นของเรา + วิเคราะห์ใหม่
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

- ~~แท่งเทียนภายในของ Dexscreener หรือ GeckoTerminal อย่างเดียว~~ → M10: ใช้ `exportData` ของกราฟตอนอยู่หน้าเหรียญ (เช็คหน่วยกับ API ก่อน) และ GeckoTerminal สำหรับ watchlist / fallback
- แท่งของ Dexscreener บางแท่ง high < close (เห็นใน legend ของกราฟเองด้วย) — `sanitizeCandles` แก้ high/low ให้ ATR จึงอาจต่างจาก GeckoTerminal เล็กน้อย
- ขอใช้โค้ด/ไอเดียจาก extension ของน้องได้แค่ไหน → ถามน้องก่อน
