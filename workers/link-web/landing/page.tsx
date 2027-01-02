// /link. Rendered at build time with zero client script; tracker and fight page live inside Declarative Shadow DOMs.
import type { ReactNode } from "react";

export type CardAsset = { src: string; half: string; two: string; three: string; width: number; height: number };
export type LandingAssets = {
  logo: string;
  trackerPropsCss: string;
  trackerCss: string;
  trackerWideHtml: string;
  trackerNarrowHtml: string;
  battleCss: string;
  /** Where the live sample fight is. */
  demo: string;
  battleDesktopHtml: string;
  battleLgHtml: string;
  battleMidHtml: string;
  battleSmallHtml: string;
  battleNarrowHtml: string;
  bag: CardAsset;
  bag2: CardAsset;
  bagPhone: CardAsset;
  dps: CardAsset;
};

const DOWNLOAD = "https://mabiroutine-worker.kaihao.workers.dev/link/beta.zip";
const HERE = "mabiroutine.vercel.app/link";
const TRACKER = "https://mabiroutine.vercel.app/";
const FIGHT_LABEL = "內弗隆戰鬥紀錄：每秒傷害 7.42 萬、傷害曲線與破防區間";
const BAG_ALT = "強化催化劑在四個角色的背包與保管箱數量";

/** Renders component HTML inside a Declarative Shadow DOM with isolated styles. Without a label it is a mere picture. */
function LiveEmbed({
  css,
  html,
  label,
  className,
}: {
  css: string;
  html: string;
  label?: string;
  className?: string;
}) {
  return (
    <div
      className={className}
      role={label && "group"}
      aria-label={label}
      aria-hidden={!label || undefined}
      dangerouslySetInnerHTML={{
        __html: `<template shadowrootmode="open"><style>${css}</style>${html}</template>`,
      }}
    />
  );
}

/** Selects card density via media queries so browsers do not pick the largest inline data URI and blur when scaling down. Below 1184px the cards are narrower than drawn: a picture of twice the size stays sharp. */
function Card({ of: card, className, alt }: { of: CardAsset; className: string; alt: string }) {
  return (
    <picture>
      <source media="(min-resolution: 2.01dppx)" srcSet={card.three} />
      <source media="(min-resolution: 1.51dppx), (max-width: 1183px)" srcSet={card.two} />
      <source media="(min-resolution: 1.01dppx)" srcSet={card.half} />
      <img className={className} src={card.src} width={card.width} height={card.height} alt={alt} />
    </picture>
  );
}

function Step({ n, name, children }: { n: number; name: string; children: ReactNode }) {
  return (
    <li className={`step step-${n}`}>
      <div className="step-head">
        <span className="step-num" aria-hidden="true">
          {n}
        </span>
        <h3>{name}</h3>
      </div>
      <p>{children}</p>
    </li>
  );
}

function Trouble({ sign, children }: { sign: string; children: ReactNode }) {
  return (
    <details className="disclosure">
      <summary>{sign}</summary>
      <div className="disclosure-body">
        <p>{children}</p>
      </div>
    </details>
  );
}

export function LandingPage({ assets }: { assets: LandingAssets }) {
  return (
    <div className="page">
      <header className="topbar">
        <div className="wrap topbar-inner">
          <a className="brand" href="/link" aria-current="page">
            <img className="brand-mark" src={assets.logo} width={28} height={28} alt="" />
            <span className="brand-name">MabiRoutine Link</span>
          </a>
          <nav className="nav" aria-label="導覽">
            <a href="#install">安裝</a>
            <a href="#privacy">隱私</a>
            <a href="#trouble">疑難排解</a>
            <span className="nav-sep" aria-hidden="true" />
            <a className="nav-tracker" href={TRACKER}>
              MabiRoutine
            </a>
          </nav>
        </div>
      </header>

      <main>
        <section className="hero" aria-label="MabiRoutine Link">
          <div className="wrap hero-inner">
            <div className="hero-copy">
              <div className="hero-title-group">
                <h1>MabiRoutine Link</h1>
                <p className="lead">
                  讀取遊戲封包，自動更新 MabiRoutine 的<span className="keep">任務進度。</span>
                </p>
              </div>
              <div className="hero-cta-group">
                <div className="hero-actions">
                  <a className="download" href={DOWNLOAD}>
                    下載 Windows 版
                  </a>
                  <p className="phone">
                    請在玩遊戲的電腦上開啟 <b>{HERE}</b> 下載。
                  </p>
                </div>
                <p className="note hero-note">
                  免費封測版。支援台灣版<span className="keep">《瑪奇 Mobile》，</span>
                  <span className="keep">需安裝 Npcap。</span>
                </p>
              </div>
            </div>

            <div className="hero-stage">
              <div className="tracker-stage">
                <div className="tracker-frame">
                  <LiveEmbed
                    className="embed-wide"
                    css={assets.trackerCss}
                    html={assets.trackerWideHtml}
                    label="MabiRoutine 的每日、每週任務與商人交易，進度自動更新"
                  />
                  <LiveEmbed
                    className="embed-narrow"
                    css={assets.trackerCss}
                    html={assets.trackerNarrowHtml}
                    label="MabiRoutine 的每日、每週任務與商人交易，進度自動更新"
                  />
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="overlays" aria-label="遊戲內顯示">
          <div className="wrap overlays-grid">
            <article className="feature" id="bag">
              <div className="feature-copy">
                <h2>背包顯示</h2>
                <p>打開物品詳細視窗時，列出每個角色的背包與保管箱數量。</p>
                <p className="note">
                  預設開啟。遊戲需使用無邊框視窗或視窗模式。
                  <br className="desktop-br" />
                  符文、服裝、寵物裝備與活動道具沒有數量資料。
                </p>
              </div>
              <div className="bag-stage">
                <Card of={assets.bag} className="card-img card-bag" alt={BAG_ALT} />
                <Card
                  of={assets.bag2}
                  className="card-img card-bag"
                  alt="合金鋼錠在四個角色的背包與保管箱數量"
                />
                <Card of={assets.bagPhone} className="card-img card-bag-phone" alt={BAG_ALT} />
              </div>
            </article>

            <div className="overlays-rule" aria-hidden="true" />

            <article className="feature feature-dps" id="dps">
              <div className="feature-copy">
                <h2>DPS 顯示</h2>
                <p>
                  戰鬥時列出隊伍的<span className="keep">累積傷害、</span>
                  <span className="keep">每秒傷害與佔比。</span>
                </p>
                <p className="note">預設關閉，可從系統匣選單開啟。</p>
              </div>
              <div className="dps-stage">
                <Card of={assets.dps} className="card-img card-dps" alt="四人隊伍的傷害統計卡片" />
              </div>
            </article>
          </div>
        </section>

        <section className="battle" id="battle">
          <div className="wrap">
            <div className="section-head">
              <div className="section-head-main">
                <h2>戰鬥紀錄</h2>
                <p>查看每場戰鬥的傷害曲線、技能明細與倒下原因。</p>
              </div>
              <p className="note section-head-note">
                DPS 顯示開啟時自動記錄，存在這台電腦。
                <br className="desktop-br" />
                按「分享」才會上傳該場戰鬥，連結 90 天後失效。
              </p>
            </div>

            <div className="battle-frame">
              {/* Pictures of the sample: they give the frame its height, and show until it is drawn. */}
              <LiveEmbed className="battle-desktop" css={assets.battleCss} html={assets.battleDesktopHtml} />
              <LiveEmbed className="battle-lg" css={assets.battleCss} html={assets.battleLgHtml} />
              <LiveEmbed className="battle-mid" css={assets.battleCss} html={assets.battleMidHtml} />
              <LiveEmbed className="battle-small" css={assets.battleCss} html={assets.battleSmallHtml} />
              <LiveEmbed className="battle-narrow" css={assets.battleCss} html={assets.battleNarrowHtml} />
              <iframe
                className="battle-live"
                src={assets.demo}
                title={FIGHT_LABEL}
                sandbox="allow-scripts"
                loading="lazy"
                referrerPolicy="no-referrer"
              />
            </div>
          </div>
        </section>

        <div className="manual">
          <section className="install" id="install">
            <div className="wrap">
              <div className="install-head">
                <h2>安裝</h2>
                <a className="download download-subtle" href={DOWNLOAD}>
                  下載 Windows 版
                </a>
              </div>
              <ol className="steps">
                <Step n={1} name="安裝 Npcap">
                  從 <a href="https://npcap.com">npcap.com</a> 下載，需要管理員權限。安裝時取消勾選「Restrict Npcap driver&apos;s access to Administrators only」，否則 Link 讀不到遊戲資料。
                </Step>
                <Step n={2} name="解壓縮 Link">
                  建議放在{" "}
                  <code className="path">
                    <span className="keep">%LOCALAPPDATA%\</span>
                    <wbr />
                    <span className="keep">Programs\</span>
                    <wbr />
                    <span className="keep">MabiRoutineLink</span>
                  </code>
                  。不要放在{" "}
                  <code className="path">
                    <span className="keep">C:\</span>
                    <wbr />
                    <span className="keep">Program Files</span>
                  </code>
                  ，否則無法自動更新。
                </Step>
                <Step n={3} name="執行 MabiRoutineLink.exe">
                  程式沒有數位簽章。出現「Windows 已保護您的電腦」時，點「更多資訊」，再點「仍要執行」。執行後圖示會出現在系統匣。
                </Step>
                <Step n={4} name="登入遊戲">
                  如果遊戲已經開著，請重新登入一次。
                </Step>
                <Step n={5} name="開啟即時連結">
                  在 <a href={TRACKER}>MabiRoutine</a> 頁尾點「實驗性功能」，開啟「即時連結」。瀏覽器詢問本機網路權限時，選「允許」。
                </Step>
              </ol>
            </div>
          </section>

          <section className="reference">
            <div className="wrap ref-grid">
              <div className="privacy" id="privacy">
                <h2>資料與隱私</h2>
                <div className="privacy-local">
                  <h3>存在這台電腦</h3>
                  <p>
                    Link 只讀取這台電腦的遊戲封包，不修改遊戲。設定、背包資料與戰鬥紀錄都存在這台電腦。檢查更新時會連線到更新伺服器。
                  </p>
                </div>
                <details className="disclosure">
                  <summary>匿名使用統計</summary>
                  <div className="disclosure-body">
                    <p>封測版預設傳送，可在系統匣選單的「設定」關閉。內容包含：</p>
                    <ul>
                      <li>版本、功能使用情況、背包顯示辨識率</li>
                      <li>錯誤代碼、文字辨識語言、遊戲畫面大小、是否以系統管理員身分執行</li>
                      <li>背包資料大小、已讀到背包的角色數量</li>
                      <li>隨機識別碼，用來分辨不同的安裝</li>
                    </ul>
                    <p>不包含角色名稱、帳號、物品明細、記錄檔內容或同步金鑰。</p>
                  </div>
                </details>
              </div>

              <div className="trouble" id="trouble">
                <h2>疑難排解</h2>
                <div className="trouble-list">
                  <Trouble sign="執行後沒有視窗">
                    Link 只在系統匣顯示圖示。看不到時，點工作列右下角的「^」。
                  </Trouble>
                  <Trouble sign="停在「等待遊戲資料」">重新登入遊戲一次。</Trouble>
                  <Trouble sign="Npcap 只允許系統管理員使用">
                    重新安裝 Npcap，取消勾選步驟 1 的選項，再從選單點「重新讀取遊戲資料」。
                  </Trouble>
                  <Trouble sign="沒有出現背包卡片">
                    確認遊戲使用無邊框視窗或視窗模式。選單顯示「缺少中文文字辨識」時，到 Windows「設定 &gt; 時間與語言 &gt; 語言與地區」新增「中文（台灣）」，再點「重新啟動背包顯示」。
                  </Trouble>
                  <Trouble sign="網頁停在「連線中」">
                    瀏覽器沒有本機網路權限。將「即時連結」關閉再開啟，選「允許」。
                  </Trouble>
                </div>
              </div>
            </div>
          </section>
        </div>
      </main>

      <footer className="footer">
        <div className="wrap footer-inner">
          <span className="footer-note">玩家自製，與《瑪奇 Mobile》官方無關。</span>
          <a className="footer-link" href={TRACKER}>
            MabiRoutine
          </a>
        </div>
      </footer>
    </div>
  );
}
