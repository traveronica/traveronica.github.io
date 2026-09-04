// DLページ(download/index.html, download/en/index.html)の受け入れハーネス。
//
// 何を検査するか:
//   UAごとの自動転送(iPhone→App Store / Android→Play / PC→手動ボタン)とその
//   フォールバック、href属性とインラインJS定数の一致、noscript時のフォールバック、
//   計測・クロール設定(GoatCounter/noindex)、DOM構造(4つのid)、footerリンクの
//   コントラスト比などを、日本語版・英語版それぞれの「正しい期待値」に照らして機械的に確認する。
//
// なぜリポジトリに置くか:
//   このハーネスは元々作業用の一時ディレクトリ(OS temp)にあった。しかしOS tempは
//   揮発性で、かつ他の読み手(将来の自分やレビュアー)から到達できない場所にある。
//   「ハーネスで確認済み」という主張の裏付けとして参照するなら、その裏付け自体が
//   このリポジトリの中に実在し、いつでも同じコマンドで再実行できる必要がある。
//
// 使い方:
//   cd traveronica.github.io  (リポジトリのルート)
//   node scripts/validate-download-page.js
//     → 引数省略時は download/index.html と download/en/index.html の両方を順に検査する。
//   node scripts/validate-download-page.js path/to/index.html
//     → 個別のファイルを指定して検査することもできる(その場合はファイル名から
//        ja/en を推定できないため、パスに "/en/" を含むかどうかで種別を判定する)。
//
// 終了コード: 全対象ファイルが全項目パスすれば0、1件でもFAILがあれば1。
//   走査対象が0件(パスが存在しない等)の場合もエラー扱いで止める
//   (cwdを間違えて「対象0件=見かけ上all green」になる事故を防ぐため)。

const fs = require('fs');
const path = require('path');
const vm = require('vm');

// ---------------------------------------------------------------------------
// ページ種別ごとの期待値。
//
// 日本語版と英語版は同じテンプレート由来で作られているが、以下の項目は
// 「両方が同じ状態であるべき」ものではなく、そもそも仕様として値が違う。
// そのため種別ごとに期待値を定数化し、「なぜ違うのか」をここにコメントする。
// ---------------------------------------------------------------------------
const PAGE_TYPES = {
  ja: {
    label: '日本語版',
    htmlLang: 'ja',
    // 日本語版は日本ストア固定が正しい仕様。App StoreはIP/OS判定に依らず /jp/ 固定、
    // PlayストアURLには hl=en を足さない(英語版だけがグローバル/英語表記にする)。
    appStoreExpectsJpPrefix: true,
    playExpectsHlEn: false,
    // 日本語版は日本語のページなので「日本語混入なし」は検査対象外
    // (日本語が入っているのが正しい状態のため)。
    checkNoJapaneseText: false,
    // meta description / og:* / twitter:card は英語版のみの方針。
    // 日本語版へのOGP追加は今回のスコープ外(別途裁定が必要)。
    requireOgpAndDescription: false,
    // ページ下部の言語切替リンク。日本語版にあるのは「英語版へ」のリンクなので
    // lang="en" hreflang="en"、href は /download/en/ を指す。
    switchLink: { hrefPrefix: '/download/en/', lang: 'en', hreflang: 'en', labelForCheck: '英語切替リンク' },
  },
  en: {
    label: '英語版',
    htmlLang: 'en',
    appStoreExpectsJpPrefix: false,
    playExpectsHlEn: true,
    checkNoJapaneseText: true,
    requireOgpAndDescription: true,
    // 英語版にあるのは「日本語版へ」のリンクなので lang="ja" hreflang="ja"、
    // href は /download/ を指す。
    switchLink: { hrefPrefix: '/download/', lang: 'ja', hreflang: 'ja', labelForCheck: '日本語切替リンク' },
  },
};

function detectPageType(file, src) {
  if (/[\\/]en[\\/]/.test(file)) return 'en';
  if (/<html\s+lang="en"\s*>/.test(src)) return 'en';
  return 'ja';
}

// ---------------------------------------------------------------------------
// 1ファイル分の検査。common には両ページ種別で必ず緑でなければならない項目、
// typed にはページ種別ごとの期待値で検査する項目を積む。
// applies=false の項目は「この種別では対象外」として ok/fail どちらにも数えない。
// ---------------------------------------------------------------------------
function checkFile(file) {
  const src = fs.readFileSync(file, 'utf8');
  const type = detectPageType(file, src);
  const cfg = PAGE_TYPES[type];

  const ok = [];
  const fails = [];
  const skipped = [];

  function check(name, cond, detail, applies = true) {
    if (!applies) {
      skipped.push(`${name}(この種別では対象外)`);
      return;
    }
    (cond ? ok : fails).push(name + (detail ? ` — ${detail}` : ''));
  }

  // ===== 種別ごとに期待値が異なる項目 =====

  check(`html lang="${cfg.htmlLang}"`, new RegExp(`<html\\s+lang="${cfg.htmlLang}"\\s*>`).test(src));

  // 日本語混入チェック(英語版のみ対象。切替リンクのテキストだけは許容)
  const withoutSwitchLink = src.replace(/<a[^>]*href="\/download\/?(en\/)?"[^>]*>[^<]*<\/a>/g, '<a></a>');
  const cjk = withoutSwitchLink.match(/[぀-ヿ一-鿿]/g) || [];
  check('日本語の混入なし(切替リンク除く)', cjk.length === 0,
    cjk.length ? `残存: ${[...new Set(cjk)].join('')}` : '', cfg.checkNoJapaneseText);

  // App Storeリンク: 日本語版は /jp/ 固定が正しい、英語版は /jp/ が無いのが正しい
  const iosHrefs = [...src.matchAll(/https:\/\/apps\.apple\.com\/[^"' ]+/g)].map(m => m[0]);
  check('App Storeリンクが存在', iosHrefs.length >= 2, `${iosHrefs.length}件`);
  if (cfg.appStoreExpectsJpPrefix) {
    check('App Storeリンクが /jp/ 固定', iosHrefs.every(u => /apps\.apple\.com\/jp\//.test(u)), iosHrefs.join(' | '));
  } else {
    check('App Storeリンクに /jp/ が無い', iosHrefs.every(u => !/apps\.apple\.com\/jp\//.test(u)), iosHrefs.join(' | '));
  }
  check('App StoreのアプリIDが正しい', iosHrefs.every(u => u.includes('id6788301466')), iosHrefs.join(' | '));

  // Playリンク: 英語版のみ hl=en を付与、日本語版は付与しない
  const playHrefs = [...src.matchAll(/https:\/\/play\.google\.com\/[^"' ]+/g)].map(m => m[0]);
  check('Playリンクが存在', playHrefs.length >= 2, `${playHrefs.length}件`);
  check('PlayのpackageIDが正しい', playHrefs.every(u => u.includes('id=com.koheiwaseda.travelapp')), playHrefs.join(' | '));
  // href属性中は "&" が "&amp;" にエスケープされているため(?:amp;)?で両方許容する
  if (cfg.playExpectsHlEn) {
    check('Play URLに hl=en が付与されている', playHrefs.every(u => /[?&](?:amp;)?hl=en/.test(u)), playHrefs.join(' | '));
  } else {
    check('Play URLに hl=en が付与されていない', playHrefs.every(u => !/[?&](?:amp;)?hl=en/.test(u)), playHrefs.join(' | '));
  }

  // meta description / og:* / twitter:card は英語版のみの方針
  check('meta descriptionが存在', /<meta\s+name="description"\s+content="[^"]{20,}"/.test(src), '', cfg.requireOgpAndDescription);
  check('og:titleが存在', /property="og:title"/.test(src), '', cfg.requireOgpAndDescription);
  check('og:descriptionが存在', /property="og:description"/.test(src), '', cfg.requireOgpAndDescription);
  check('og:urlが正しいパスを指す',
    new RegExp(`property="og:url"[^>]*content="[^"]*\\/download\\/${type === 'en' ? 'en\\/' : ''}"`).test(src),
    '', cfg.requireOgpAndDescription);
  check('twitter:cardが存在', /name="twitter:card"/.test(src), '', cfg.requireOgpAndDescription);

  // 言語切替リンクの lang/hreflang(方向はページ種別で逆になる)
  const switchLinkRe = new RegExp(`<a[^>]*href="${cfg.switchLink.hrefPrefix.replace(/\//g, '\\/')}"[^>]*>`);
  const switchLinkTag = (src.match(switchLinkRe) || [])[0] || '';
  check(`${cfg.switchLink.labelForCheck}に lang="${cfg.switchLink.lang}"`,
    new RegExp(`lang="${cfg.switchLink.lang}"`).test(switchLinkTag), switchLinkTag);
  check(`${cfg.switchLink.labelForCheck}に hreflang="${cfg.switchLink.hreflang}"`,
    new RegExp(`hreflang="${cfg.switchLink.hreflang}"`).test(switchLinkTag), switchLinkTag);

  // ===== 両ページ種別で共通に緑でなければならない項目 =====

  // href属性内では & を &amp; にする必要がある(生の & は不正)
  const rawAmpInAttr = /href="[^"]*[^m;]&(?!amp;)[^"]*"/.test(src);
  check('href属性内の & がエスケープ済み', !rawAmpInAttr);

  // href と JS 内の定数が一致していること(片方だけ直す事故の検出)
  const appConst = (src.match(/APP_STORE_URL\s*=\s*'([^']+)'/) || [])[1];
  const playConst = (src.match(/PLAY_STORE_URL\s*=\s*'([^']+)'/) || [])[1];
  const iosBtnHref = (src.match(/id="btn-ios"[^>]*href="([^"]+)"/) || [])[1];
  const androidBtnHref = (src.match(/id="btn-android"[^>]*href="([^"]+)"/) || [])[1];
  const unescape = s => (s || '').replace(/&amp;/g, '&');
  check('iOS: ボタンhrefとJS定数が一致', appConst && unescape(iosBtnHref) === appConst, `href=${unescape(iosBtnHref)} / js=${appConst}`);
  check('Android: ボタンhrefとJS定数が一致', playConst && unescape(androidBtnHref) === playConst, `href=${unescape(androidBtnHref)} / js=${playConst}`);

  // 計測・クロール設定を落としていないこと
  check('GoatCounterタグが存在', /data-goatcounter="https:\/\/swipetrip\.goatcounter\.com\/count"/.test(src));
  check('noindexが存在', /<meta\s+name="robots"\s+content="noindex">/.test(src));
  check('viewportが存在', /name="viewport"/.test(src));

  // JSが参照するidが全て実在
  for (const id of ['redirecting', 'manual', 'btn-ios', 'btn-android']) {
    check(`id="${id}" が実在`, new RegExp(`id="${id}"`).test(src));
  }

  // インライン<script>が構文として正しい(UA判定ロジック本体)
  const inline = [...src.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n;\n');
  let syntaxOk = true, syntaxErr = '';
  try { new vm.Script(inline); } catch (e) { syntaxOk = false; syntaxErr = e.message; }
  check('インラインJSの構文が正しい', syntaxOk, syntaxErr);

  // UA分岐の実挙動(iPhone / Android / PC の3系統)
  //
  // 計測タグ対応(2026-09-04): 第2引数 search に `?ref=yt-en` 形式のクエリ文字列を渡せる。
  // ページ側は location.search からキャンペーンラベルを読み、ストアURLに計測パラメータを
  // 付けてから転送する想定のため、サンドボックスの location に search を持たせる。
  // 第3引数 srcOverride は、インラインJS内の定数(APP_STORE_PROVIDER_TOKENなど)を
  // 差し替えた状態を試すためのもの。未指定なら実ファイルのインラインJSをそのまま使う。
  //
  // btn-ios / btn-android は href を書き換えられる想定なので、getElementByIdが返す
  // 擬似要素に href プロパティとsetAttributeを持たせ、書き換え後の値を観測できるようにする。
  function simulate(ua, search, srcOverride) {
    const calls = [];
    const els = {};
    for (const id of ['redirecting', 'manual', 'btn-ios', 'btn-android']) {
      els[id] = { cls: new Set(id === 'manual' ? ['hidden'] : []), href: '',
        classList: { add(c) { els[id].cls.add(c); }, remove(c) { els[id].cls.delete(c); } },
        setAttribute(k, v) { if (k === 'href') els[id].href = v; },
        getAttribute(k) { return k === 'href' ? els[id].href : undefined; } };
    }
    els['btn-ios'].href = appConst || '';
    els['btn-android'].href = playConst || '';
    const loc = { replace: u => calls.push(u), search: search || '', href: 'https://traveronica.github.io/download/' + (search || '') };
    const sandbox = {
      navigator: { userAgent: ua },
      document: { getElementById: id => els[id] },
      window: { location: loc },
      location: loc,
      encodeURIComponent,
      decodeURIComponent,
      URLSearchParams,
      setTimeout: fn => fn(),
    };
    sandbox.window.document = sandbox.document;
    sandbox.window.encodeURIComponent = encodeURIComponent;
    sandbox.window.URLSearchParams = URLSearchParams;
    try { vm.createContext(sandbox); new vm.Script(srcOverride || inline).runInContext(sandbox); }
    catch (e) { return { error: e.message }; }
    return { redirected: calls[0], manualShown: !els.manual.cls.has('hidden'),
      iosHref: els['btn-ios'].href, androidHref: els['btn-android'].href,
      iosClasses: [...els['btn-ios'].cls], androidClasses: [...els['btn-android'].cls] };
  }
  if (syntaxOk) {
    const iphone = simulate('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15');
    const android = simulate('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36');
    const pc = simulate('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36');
    check('iPhone: App Storeへ転送', iphone.redirected === appConst, JSON.stringify(iphone));
    check('Android: Playへ転送', android.redirected === playConst, JSON.stringify(android));
    check('PC: 転送せず手動ボタンを表示', !pc.redirected && pc.manualShown, JSON.stringify(pc));
    check('全経路で最終的に手動ボタンが表示される(転送失敗時のフォールバック)',
      iphone.manualShown && android.manualShown && pc.manualShown);

    // -----------------------------------------------------------------------
    // 計測タグ(?ref=)の伝播。2026-09-04追加。
    //
    // 目的: 動画→DLページ→ストアの流入を、動画1本ごとにストア側の獲得レポートで
    // 数えられるようにする。Play は referrer に UTM を載せると Play Console の
    // 「トラッキング対象チャネル(UTM)」に出る。事前のトークン取得は不要。
    // iOS は pt(プロバイダトークン)が無いと ct を付けても ASC 側で無効な
    // リンク扱いになりうるため、トークン未設定の間は URL を変えない(フェイルクローズ)。
    // これは本体アプリ側 app/t/[token]+api.ts の buildAppStoreUrl と同じ方針。
    //
    // ラベルの語彙は既存の `?ref=yt-en` 規約(Marketing/Movie/en/チャンネル設定.md)を流用する。
    // -----------------------------------------------------------------------
    const REF = 'yt-en';
    const EXPECTED_UTM = encodeURIComponent(
      `utm_source=swipetrip&utm_medium=dl_page&utm_campaign=${REF}`
    );

    // (1) 最重要の回帰ガード: ref が無いときは今までと1文字も変わらないこと。
    // 既存の転送・href検査は ref 無しで走っているため、ここでは「余計な
    // クエリが足されていないか」を明示的に見る。
    const noRef = simulate('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36', '');
    check('ref無し: Android転送先が従来どおり(余計なクエリを足さない)',
      noRef.redirected === playConst, JSON.stringify(noRef.redirected));
    const noRefIos = simulate('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15', '');
    check('ref無し: iPhone転送先が従来どおり',
      noRefIos.redirected === appConst, JSON.stringify(noRefIos.redirected));

    // (2) ref 有り: Play の referrer が付く(転送先・手動ボタンの両方)
    const withRef = simulate('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36', `?ref=${REF}`);
    check('ref有り: Android転送先にreferrerのUTMが付く',
      typeof withRef.redirected === 'string' && withRef.redirected === `${playConst}&referrer=${EXPECTED_UTM}`,
      JSON.stringify(withRef.redirected));
    const withRefPc = simulate('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', `?ref=${REF}`);
    check('ref有り: 手動のAndroidボタンのhrefにもreferrerが付く',
      withRefPc.androidHref === `${playConst}&referrer=${EXPECTED_UTM}`,
      JSON.stringify(withRefPc.androidHref));

    // (3) UTM同士の区切り `&` を生で書くと値が最初の1つで切れて計測が壊れる。
    // referrer の値の内側に生の `&` や `=` が残っていないことを見る
    // (encodeURIComponent されていれば %26 / %3D になっているはず)。
    const refPart = typeof withRef.redirected === 'string'
      ? (withRef.redirected.split('&referrer=')[1] || '') : '';
    check('ref有り: referrerの値が丸ごとURLエンコードされている(生の&で分断されない)',
      refPart.length > 0 && !refPart.includes('&') && !refPart.includes('='),
      `referrer=${refPart}`);

    // (4) 不正なラベルは無視する(URL/パラメータ注入の防止)。
    // 許可するのは英数字・ハイフン・アンダースコアのみ、1〜40文字。
    for (const bad of ['a&b=c', '../evil', 'x y', 'ラベル', 'a'.repeat(41), '']) {
      const r = simulate('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36',
        `?ref=${encodeURIComponent(bad)}`);
      check(`不正なref(${JSON.stringify(bad).slice(0, 20)})は計測パラメータを付けない`,
        r.redirected === playConst, JSON.stringify(r.redirected));
    }

    // (5) iOS はプロバイダトークン未設定の間、ref があってもURLを変えない。
    const iosWithRef = simulate('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15', `?ref=${REF}`);
    const ptConst = (src.match(/APP_STORE_PROVIDER_TOKEN\s*=\s*'([^']*)'/) || [])[1];
    check('APP_STORE_PROVIDER_TOKEN定数が存在する', ptConst !== undefined, `値=${JSON.stringify(ptConst)}`);
    if (ptConst === '') {
      check('iOS: プロバイダトークン未設定の間はrefがあってもURLを変えない(フェイルクローズ)',
        iosWithRef.redirected === appConst, JSON.stringify(iosWithRef.redirected));
      // (6) トークンを入れれば ct が付くこと。定数だけ差し替えて評価する
      // (この検査があるので「未設定だから何も起きない」を配線忘れの言い訳にできない)。
      const patched = inline.replace(/APP_STORE_PROVIDER_TOKEN\s*=\s*''/, "APP_STORE_PROVIDER_TOKEN = '123456'");
      const iosPatched = simulate('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
        `?ref=${REF}`, patched);
      check('iOS: トークンを入れるとpt/ct/mtが付く(配線されていることの確認)',
        iosPatched.redirected === `${appConst}?pt=123456&ct=${REF}&mt=8`,
        JSON.stringify(iosPatched.redirected));
    } else {
      check('iOS: プロバイダトークン設定済みならct が付く',
        iosWithRef.redirected === `${appConst}?pt=${encodeURIComponent(ptConst)}&ct=${REF}&mt=8`,
        JSON.stringify(iosWithRef.redirected));
    }
  } else {
    check('iPhone: App Storeへ転送', false, 'JS構文エラーのためスキップ');
    check('Android: Playへ転送', false, 'JS構文エラーのためスキップ');
    check('PC: 転送せず手動ボタンを表示', false, 'JS構文エラーのためスキップ');
    check('全経路で最終的に手動ボタンが表示される(転送失敗時のフォールバック)', false, 'JS構文エラーのためスキップ');
  }

  // JS無効時のフォールバック(noscriptで手動ボタンが出ること)。
  // 今回の修正で日本語版にも入るため、両ページ共通の必須項目にする。
  const noscript = (src.match(/<noscript>([\s\S]*?)<\/noscript>/) || [])[1] || '';
  check('noscriptブロックが存在', noscript.length > 0);
  check('noscriptが#manualを表示する', /#manual[^}]*display\s*:\s*(block|flex)/.test(noscript), noscript.replace(/\s+/g, ' ').trim().slice(0, 160));
  check('noscriptが#redirectingを隠す', /#redirecting[^}]*display\s*:\s*none/.test(noscript));

  // footer内リンクの輝度コントラスト(12px文字のWCAG AA = 4.5:1)
  const lin = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const contrast = (a, b) => { const x = lum(a), y = lum(b); const [h, l] = x > y ? [x, y] : [y, x]; return (h + 0.05) / (l + 0.05); };
  const bgHex = (src.match(/--bg:\s*#([0-9a-fA-F]{6})/) || [])[1];
  const bgRgb = bgHex ? [0, 2, 4].map(i => parseInt(bgHex.substr(i, 2), 16)) : null;
  // footer a に明示色があればそれを、無ければ footer の色を継承する
  const footerBlock = (src.match(/footer\s*\{([^}]*)\}/) || [])[1] || '';
  const footerLinkBlock = (src.match(/footer\s+a\s*\{([^}]*)\}/) || [])[1] || '';
  const pickColor = b => {
    const m = b.match(/color:\s*rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(',').map(v => parseFloat(v.trim()));
    return { rgb: p.slice(0, 3), a: p.length > 3 ? p[3] : 1 };
  };
  let linkColor = pickColor(footerLinkBlock);
  if (!linkColor || /inherit/.test(footerLinkBlock)) linkColor = pickColor(footerLinkBlock) || pickColor(footerBlock);
  if (bgRgb && linkColor) {
    const composited = linkColor.rgb.map((c, i) => Math.round(c * linkColor.a + (1 - linkColor.a) * bgRgb[i]));
    const r = contrast(composited, bgRgb);
    check('footerリンクのコントラストが4.5:1以上', r >= 4.5, `${r.toFixed(2)}:1 (rgb(${composited.join(',')}) on #${bgHex})`);
  } else {
    check('footerリンクの色を解析できた', false, `bg=${bgHex} link=${JSON.stringify(linkColor)}`);
  }

  return { type, cfg, ok, fails, skipped };
}

// ---------------------------------------------------------------------------
// 実行
// ---------------------------------------------------------------------------
const argvFiles = process.argv.slice(2);
const targets = argvFiles.length
  ? argvFiles
  : [
      path.join('download', 'index.html'),
      path.join('download', 'en', 'index.html'),
    ];

const existing = targets.filter(f => fs.existsSync(f));
if (existing.length === 0) {
  console.error('=== ERROR ===');
  console.error(`検査対象ファイルが0件です。指定/既定のパス: ${targets.join(', ')}`);
  console.error('リポジトリのルート(traveronica.github.io)から実行しているか確認してください。');
  console.error('  例: cd traveronica.github.io && node scripts/validate-download-page.js');
  process.exit(1);
}

let totalFails = 0;
for (const file of existing) {
  const { type, cfg, ok, fails, skipped } = checkFile(file);
  console.log(`\n########## ${file} (種別: ${type} / ${cfg.label}) ##########`);
  console.log('=== PASS ===');
  ok.forEach(s => console.log('  ok  ' + s));
  if (skipped.length) {
    console.log('=== SKIP(この種別では対象外) ===');
    skipped.forEach(s => console.log('  --  ' + s));
  }
  if (fails.length) {
    console.log('=== FAIL ===');
    fails.forEach(s => console.log('  NG  ' + s));
  }
  console.log(`${ok.length} passed, ${fails.length} failed, ${skipped.length} skipped(対象外)`);
  totalFails += fails.length;
}

const missing = targets.filter(f => !existing.includes(f));
if (missing.length) {
  console.log(`\n(注: 見つからずスキップしたパス: ${missing.join(', ')})`);
}

console.log(`\n=== TOTAL: ${existing.length}ファイル中 ${totalFails === 0 ? '全ファイル合格' : totalFails + '件の失敗あり'} ===`);
process.exit(totalFails ? 1 : 0);
