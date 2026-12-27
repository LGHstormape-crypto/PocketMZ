/*:
 * @target MZ
 * @plugindesc PocketMZ in-game menu (Select + X): frame rate, speed, FPS, volume, render scale, smooth scaling, runtime switch, key mapping, save backups, cheats.
 * @author PocketMZ (GPL-3.0-only)
 *
 * @help
 * Runs on RPG Maker MZ and MV (checks Utils.RPGMAKER_NAME itself). Loaded after all other plugins.
 * Select + X opens an HTML layer over the canvas; the game is paused while it is open and gets no keys.
 * Select + Start quits the game. Settings are saved in pocketmz.json of the thin copy (never writes the original game folder).
 */

(() => {
    "use strict";
    if (!window.Utils || !(Utils.RPGMAKER_NAME === "MZ" || Utils.RPGMAKER_NAME === "MV")) return;
    const IS_MZ = Utils.RPGMAKER_NAME === "MZ";

    // In-game PocketMZ menu (Select + X). An HTML layer over the canvas; the game is paused
    // while open (no updates, picture kept) and gets no keys. Saved in pocketmz.json of the thin copy.
    const fs = window.require ? require("fs") : null;
    const path = window.require ? require("path") : null;
    const net = window.require ? require("net") : null;
    const APPDIR = (typeof nw !== "undefined" && nw.__dirname) ||
        (window.process && process.mainModule ? path.dirname(process.mainModule.filename) : null);
    const SETTINGS = fs && APPDIR ? path.join(APPDIR, "pocketmz.json") : null;    // in the thin copy
    const GPTK = fs && APPDIR ? path.join(APPDIR, "pocketmz.gptk") : null;        // gptokeyb map of this game
    const penv = (window.process && process.env) || {};
    const HANDHELD_HOTKEYS = penv.POCKETMZ_HANDHELD_HOTKEYS === "1";
    const ui = String(penv.POCKETMZ_UI_LANG || navigator.language || "zh");
    const L = ui.startsWith("ja") ? {
        title: "PocketMZ メニュー", resume: "ゲームに戻る", fps: "フレームレート", speed: "速度",
        showFps: "FPS 表示", volume: "全体音量", scale: "描画解像度", scaleScreen: "画面サイズ直描", scaleNative: "ゲーム原生 1:1", scale75: "均衡 75%",
        scaleOff: "ゲーム本来", scaleAuto: "画面に合わせる", dispMode: "画面表示", dispFit: "フィット", dispCover: "引き伸ばし", dispInteger: "整数倍", smooth: "画面の平滑化", compatMode: "互換モード", shader: "画面シェーダー", shaderOff: "オフ", autosave: "オートセーブ/ロード", runtime: "実行環境", rtAuto: "自動（β 優先）", rtNow: "現在：", rtNext: "次回ゲーム起動から有効", rtNoBeta: "β 未インストール：NW.js を使います", stopEs: "起動中は ES を閉じる", next: "（次回起動から）", quit: "ゲームを終了", quitAsk: "ゲームを終了しますか？（セーブしていない進行は失われます）", quitAskAuto: "ゲームを終了しますか？（現在の進行を自動保存します）", autoLoaded: "セーブを自動読み込みしました",
        yes: "終了", no: "戻る", on: "オン", off: "オフ", hint: HANDHELD_HOTKEYS ? "F2 + F1：PocketMZ メニュー" : "Select + X：PocketMZ メニュー",
        keys: "↑↓ 選択 · ←→ 変更 · A 決定 · B 戻る",
        backups: "セーブスナップショット", noBackups: "スナップショットはありません（起動時や手動で作成されます）",
        files: n => n + " ファイル", restoreAsk: t => t + " に戻しますか？（現在のセーブは先に自動保存してから安全に復元します）",
        restore: "復元", restored: "スナップショットを復元しました。タイトルに戻ります。", failed: "失敗：", ok: "OK",
        snapCreate: "[+ 手動スナップショット作成]", snapCreated: "手動スナップショットを作成しました",
        snapEmptySave: "セーブデータが空のため作成できません",
        snapDetailRestore: "このスナップショットを復元", snapDetailLock: "ロック（自動削除を防止）", snapDetailUnlock: "ロック解除",
        snapDetailDelete: "このスナップショットを削除", snapDelAsk: t => t + " を削除しますか？（元に戻せません）",
        snapDelYes: "削除", snapDeleted: "スナップショットを削除しました",
        snapLockedNoDel: "ロック中のため削除できません（先にロック解除してください）",
        snapLockedMsg: "ロックしました", snapUnlockedMsg: "ロックを解除しました",
        snapEmptyOrCorrupt: "有効なセーブファイルが見つかりません",
        snapTagManual: "[手動]", snapTagPreCheat: "[チート前]", snapTagBeforeRestore: "[復元前]", snapTagAuto: "[自動]",
        snapTagLock: "・鍵", snapSlotPrefix: "槽",
        snapHostSave: "セーブ先: ",
        snapVolLine: (saveLbl, curLbl, isOther, freeMB) => "現在: " + saveLbl + " | 先: " + curLbl + " (" + (isOther ? "別カード保護" : "同カード") + ") · " + freeMB + "MB",
        snapSwitchVol: "保存カード切替", snapModeOther: "別カード保護", snapModeSame: "同カード",
        snapCopyTo: lbl => "別カードへコピー -> " + lbl,
        snapCopiedTo: lbl => lbl + " にコピーしました",
        snapVolUnavail: "対象カードが書込不可または容量不足です",
        snapRollbackOk: "復元に失敗したため直前のセーブに自動ロールバックしました: ",
        snapRollbackFail: "復元に失敗しロールバックも異常です（復元前スナップショットを確認）: ",
        snapNoSpace: "空き容量が不足しています",
        prebuild: "画像の事前処理（一回だけ）", prebuildNote: "大きな画像を画面サイズで保存し、次からの読み込みを速く・軽くします。ゲームは一時停止のまま。", prebuildRun: n => "処理中… " + n, prebuildDone: r => "完了：" + r.built + " 作成、" + r.skipped + " 済み、" + r.failed + " 失敗", prebuildNone: "このゲームには不要です（画像が小さい）",
        keymap: "キー・感度設定", note1: "変更はすぐ反映されます（このゲームだけ）。", note2: HANDHELD_HOTKEYS ? "F2 + F1 でこのメニューを開きます。" : "Select + X でこのメニューを開きます。",
        kmPreset: "プリセット", kmPresetDef: "標準", kmPresetJp: "日本式 (A<->B入替)",
        touchSens: "タッチパッド感度", stickDz: "スティック不感帯", cursorSpd: "カーソル速度",
        kmPickTitle: k => k + " の割り当て先", kmReservedNote: "予約済: Select+X(メニュー) / Select+Start(終了)",
        kmConflictMigrated: (btn, to) => btn + " 競合のため会話切替を " + to + " に移動しました",
        stick: "右スティック", mouseSpd: "マウス速度", vmouse: "仮想マウス (" + (HANDHELD_HOTKEYS ? "F2+B" : "Select+L1") + ")", spSlow: "遅い", spNormal: "標準", spFast: "速い", dpad: "十字キー / 左スティック", select: "Select", start: "Start",
        stickMouse: "マウスポインタ", stickArrows: "矢印キー", none: "なし", arrows: "矢印キー",
        f2Note: HANDHELD_HOTKEYS ? "F2 + F1：メニュー · F2 + Start：終了" : "Select + X：メニュー · Select + Start：終了",
        reset: "標準設定に戻す", resetAsk: "キーと感度を初期設定に戻しますか？", resetYes: "戻す",
        cheats: "補助 / チート", cheatTab: "カテゴリ",
        cheatTabs: ["所持品・強化", "速度・補助", "戦闘・生存", "探索・救済"],
        customGold: "所持金を入力 (カスタム)", varGoldHint: "変数デバッグ (独自通貨など)",
        varEdit: "変数エディタ (独自通貨/好感度)", swEdit: "スイッチエディタ", itemEdit: "アイテム・装備を指定編集", actorEdit: "アクター能力値エディタ",
        varTabCommon: "通貨・よく使う", varTabAll: "すべて (空除外)", swTabAll: "すべて (空除外)", swTabOn: "ON のみ",
        showCheats: "チートメニュー表示", dsQuickBar: "下画面クイックバー", dsLiveSplit: "2画面チート常時表示", dsCloseSplit: "常時表示を閉じる",
        dsFocusCheat: "[チート操作中] タップ / B・Return → ゲームへ",
        dsFocusGame: "[ゲーム操作中] タップ / Return → チートへ",
        itemCats: ["アイテム", "武器", "防具"], filterLabel: "表示", catLabel: "種別", pageLabel: "ページ", prevPage: "前のページ", nextPage: "次のページ", noMatch: "該当なし",
        curVal: "現在値：", curQty: "所持数：", actorLv: "レベル",
        params: ["最大HP", "最大MP", "攻撃力", "防御力", "魔法力", "魔法防御", "敏捷性", "運"],
        curGold: "現在の所持金：", numAdd: "増加 (+)", numSet: "設定 (=)", numBack: "戻る", numClear: "クリア", numCancel: "閉じる",
        num10k: "×1万", num100m: "×1億", goldAdded: v => "所持金 +" + v, goldSet: v => "所持金を設定: " + v,
        numKeys: "↑↓←→ 移動 · A 入力/決定 · B 戻る",
        favs: "★ お気に入り", favEmpty: "お気に入りはありません（項目やページ行で Y / ☆ を押して追加）",
        favAdded: "お気に入りに追加しました", favRemoved: "お気に入りから削除しました",
        jumpPageTitle: t => "ページ移動 (1~" + t + ")", curPageLabel: (p, t) => "現在: " + p + " / " + t + " ページ",
        pageJumpHint: (p, t) => "第 " + p + "/" + t + " ページ · 移動",
        pageBadge: (p, t) => "第 " + p + "/" + t + " 頁",
        pagerPrev: "[L1 前ページ]", pagerNext: "[次ページ R1]", pagerCenter: (p, t) => p + " / " + t + " 頁",
        pagedKeys: "↑↓ 選択 · L/R長押し快翻 · X ページ指定 · Y お気に入り · B 戻る",
        favsKeys: "↑↓ 選択 · A 実行/移動 · X ページ指定 · Y 削除 · B 戻る",
        fastForward: "会話早送り（選択肢で停止）",
        msgMode: "会話モード", msgAssist: "会話送り・オート設定",
        msgOff: "オフ", msgAuto: "オート", msgSkip: "早送り",
        autoMsgDelay: "オート速度",
        autoMsgDelayLabels: { 800: "速い (0.8s)", 1500: "標準 (1.5s)", 2500: "遅い (2.5s)", 4000: "最遅 (4.0s)" },
        autoMsgDynamic: "文字数で待機調整", skipStopOnChoice: "選択肢で早送り停止",
        msgSkipStoppedChoice: "選択肢のため早送りを停止しました",
        skipToggleKey: "早送り切替ボタン", autoToggleKey: "オート切替ボタン",
        msgSwitchedSkip: "会話早送り: オン", msgSwitchedAuto: "オート再生: オン", msgSwitchedOff: "会話補助: オフ",
        fullHeal: "全員全回復（HP/MP/TP）", godMode: "無敵モード", infMp: "MP 消費なし",
        dmgMult: "与ダメージ倍率", oneHit: "一撃必殺", expMult: "獲得経験値倍率", goldMult: "獲得金額倍率",
        noclip: "すり抜け（壁抜け）", moveBoost: "移動速度アップ", moveNormal: "標準", noEncounter: "エンカウント無効",
        forceSave: "どこでもセーブ", openDebug: "スイッチ/変数デバッグ",
        gold10k: "所持金 +10,000", gold100k: "所持金 +100,000", goldMax: "所持金 999,999",
        lv1: "全員レベル +1", lv5: "全員レベル +5", items10: "消費アイテム全 +10", equips1: "武器・防具全 +1",
        cheatDone: "適用しました", cheatMapOnly: "マップ画面でのみ使用できます", cheatNoDebug: "デバッグ画面を開けません", cheatNoParty: "ゲーム開始後に使用できます",
        km: { enter: "決定", esc: "キャンセル/メニュー", shift: "ダッシュ", pageup: "前のページ", pagedown: "次のページ",
              z: "決定", x: "キャンセル", space: "決定", mouse_left: "マウス左", mouse_right: "マウス右", nothing: "なし" }
    } : ui.startsWith("en") ? {
        title: "PocketMZ menu", resume: "Resume", fps: "Frame rate", speed: "Speed",
        showFps: "Show FPS", volume: "Master volume", scale: "Render resolution", scaleScreen: "Screen native", scaleNative: "Game native 1:1", scale75: "Balanced 75%",
        scaleOff: "Game size", scaleAuto: "Screen size", dispMode: "Display mode", dispFit: "Fit", dispCover: "Cover", dispInteger: "Integer", smooth: "Smooth scaling", compatMode: "Compatibility mode", shader: "Screen shader", shaderOff: "Off", autosave: "Auto save / load", runtime: "Runtime", rtAuto: "Auto (β default)", rtNow: "Now: ", rtNext: "Takes effect at the next game start", rtNoBeta: "β is not installed: NW.js will be used", stopEs: "Close ES while playing", next: " (next start)", quit: "Quit game", quitAsk: "Quit the game? (Unsaved progress is lost)", quitAskAuto: "Quit the game? (Current progress will be auto-saved)", autoLoaded: "Auto-loaded save",
        yes: "Quit", no: "Back", on: "On", off: "Off", hint: HANDHELD_HOTKEYS ? "F2 + F1: PocketMZ menu" : "Select + X: PocketMZ menu",
        keys: "↑↓ Select · ←→ Change · A OK · B Back",
        backups: "Save snapshots", noBackups: "No snapshots yet (created automatically on launch or manually)",
        files: n => n + " files", restoreAsk: t => "Restore " + t + "? (Current saves are backed up first before atomic restore)",
        restore: "Restore", restored: "Snapshot restored. Returning to title.", failed: "Failed: ", ok: "OK",
        snapCreate: "[+ Create Manual Snapshot]", snapCreated: "Manual snapshot created",
        snapEmptySave: "Cannot create snapshot: save folder is empty",
        snapDetailRestore: "Restore this snapshot", snapDetailLock: "Lock (protect from cleanup)", snapDetailUnlock: "Unlock",
        snapDetailDelete: "Delete this snapshot", snapDelAsk: t => "Delete snapshot " + t + "? (Cannot be undone)",
        snapDelYes: "Delete", snapDeleted: "Snapshot deleted",
        snapLockedNoDel: "Snapshot is locked (unlock it before deleting)",
        snapLockedMsg: "Snapshot locked", snapUnlockedMsg: "Snapshot unlocked",
        snapEmptyOrCorrupt: "Snapshot has no valid non-empty save files",
        snapTagManual: "[Manual]", snapTagPreCheat: "[PreCheat]", snapTagBeforeRestore: "[PreRestore]", snapTagAuto: "[Auto]",
        snapTagLock: "·Lock", snapSlotPrefix: "Slot",
        snapHostSave: "Live save: ",
        snapVolLine: (saveLbl, curLbl, isOther, freeMB) => "Save: " + saveLbl + " | Snap: " + curLbl + " (" + (isOther ? "Cross-card" : "Same card") + ") · " + freeMB + "MB",
        snapSwitchVol: "Switch snapshot card", snapModeOther: "Cross-card", snapModeSame: "Same card",
        snapCopyTo: lbl => "Copy to -> " + lbl,
        snapCopiedTo: lbl => "Copied to " + lbl,
        snapVolUnavail: "Target card is read-only or out of space",
        snapRollbackOk: "Restore failed; rolled back to previous save: ",
        snapRollbackFail: "Restore failed and rollback had errors (check pre-restore snapshot): ",
        snapNoSpace: "Insufficient free disk space",
        prebuild: "Precompile images (once)", prebuildNote: "Saves big images at screen size so later loads are faster and lighter. The game stays paused.", prebuildRun: n => "Working… " + n, prebuildDone: r => "Done: " + r.built + " made, " + r.skipped + " already there, " + r.failed + " failed", prebuildNone: "Not needed for this game (small images)",
        keymap: "Keys & Sensitivity", note1: "Changes take effect at once (this game only).", note2: HANDHELD_HOTKEYS ? "F2 + F1 opens this menu." : "Select + X opens this menu.",
        kmPreset: "Preset", kmPresetDef: "Default", kmPresetJp: "JP Swap (A<->B)",
        touchSens: "Touchpad sensitivity", stickDz: "Stick deadzone", cursorSpd: "Cursor speed",
        kmPickTitle: k => "Map " + k + " to", kmReservedNote: "Reserved: Select+X (Menu) / Select+Start (Quit)",
        kmConflictMigrated: (btn, to) => btn + " conflict: dialogue toggle moved to " + to,
        stick: "Right stick", mouseSpd: "Mouse speed", vmouse: "Virtual mouse (" + (HANDHELD_HOTKEYS ? "F2+B" : "Select+L1") + ")", spSlow: "Slow", spNormal: "Normal", spFast: "Fast", dpad: "D-pad / left stick", select: "Select", start: "Start",
        stickMouse: "Mouse pointer", stickArrows: "Arrow keys", none: "Nothing", arrows: "Arrow keys",
        f2Note: HANDHELD_HOTKEYS ? "F2 + F1: menu · F2 + Start: quit" : "Select + X: menu · Select + Start: quit",
        reset: "Restore defaults", resetAsk: "Restore default keys and sensitivity?", resetYes: "Restore",
        cheats: "Assist / Cheats", cheatTab: "Category",
        cheatTabs: ["Resources", "Speed & Assist", "Battle & Survival", "Explore & Unstuck"],
        customGold: "Custom gold input", varGoldHint: "Variable debug (custom currency)",
        varEdit: "Variable editor (custom currency)", swEdit: "Switch editor", itemEdit: "Item / Equip editor", actorEdit: "Actor stats editor",
        varTabCommon: "Currency / Common", varTabAll: "All non-empty", swTabAll: "All non-empty", swTabOn: "ON only",
        showCheats: "Show cheats menu", dsQuickBar: "Bottom quick bar", dsLiveSplit: "DS live split cheats", dsCloseSplit: "Close split",
        dsFocusCheat: "[Cheat Focus] Tap / B or Return → Game",
        dsFocusGame: "[Game Focus] Tap / Return → Cheats",
        itemCats: ["Items", "Weapons", "Armors"], filterLabel: "Filter", catLabel: "Type", pageLabel: "Page", prevPage: "Prev page", nextPage: "Next page", noMatch: "No entries",
        curVal: "Current: ", curQty: "Owned: ", actorLv: "Level",
        params: ["Max HP", "Max MP", "ATK", "DEF", "MAT", "MDF", "AGI", "LUK"],
        curGold: "Current gold: ", numAdd: "Add (+)", numSet: "Set (=)", numBack: "Back", numClear: "Clear", numCancel: "Cancel",
        num10k: "×10K", num100m: "×100M", goldAdded: v => "Gold +" + v, goldSet: v => "Gold set to " + v,
        numKeys: "↑↓←→ Move · A Input/OK · B Back",
        favs: "★ Favorites", favEmpty: "No favorites yet (press Y or ☆ on items/pages)",
        favAdded: "Added to favorites", favRemoved: "Removed from favorites",
        jumpPageTitle: t => "Jump to page (1~" + t + ")", curPageLabel: (p, t) => "Current: Page " + p + " / " + t,
        pageJumpHint: (p, t) => "Page " + p + "/" + t + " · Jump",
        pageBadge: (p, t) => "Page " + p + "/" + t,
        pagerPrev: "[L1 Prev]", pagerNext: "[Next R1]", pagerCenter: (p, t) => p + " / " + t,
        pagedKeys: "↑↓ Select · Hold L/R Fast Page · X Jump · Y Fav · B Back",
        favsKeys: "↑↓ Select · A Go/Edit · X Jump · Y Remove · B Back",
        fastForward: "Dialogue fast-forward",
        msgMode: "Dialogue mode", msgAssist: "Dialogue Skip & Auto",
        msgOff: "Off", msgAuto: "Auto", msgSkip: "Skip",
        autoMsgDelay: "Auto-play speed",
        autoMsgDelayLabels: { 800: "Fast (0.8s)", 1500: "Normal (1.5s)", 2500: "Slow (2.5s)", 4000: "Slowest (4.0s)" },
        autoMsgDynamic: "Dynamic text pause", skipStopOnChoice: "Stop skip on choice",
        msgSkipStoppedChoice: "Choice reached: skip stopped",
        skipToggleKey: "Skip toggle button", autoToggleKey: "Auto toggle button",
        msgSwitchedSkip: "Dialogue Skip: ON", msgSwitchedAuto: "Auto-Play: ON", msgSwitchedOff: "Dialogue Assist: OFF",
        fullHeal: "Full restore (HP/MP/TP)", godMode: "God mode", infMp: "Infinite MP",
        dmgMult: "Damage multiplier", oneHit: "One-hit kill", expMult: "EXP multiplier", goldMult: "Gold multiplier",
        noclip: "Pass through walls", moveBoost: "Move speed boost", moveNormal: "Normal", noEncounter: "Disable encounters",
        forceSave: "Force save anywhere", openDebug: "Open switch/var debug",
        gold10k: "Gold +10,000", gold100k: "Gold +100,000", goldMax: "Gold 999,999",
        lv1: "Party level +1", lv5: "Party level +5", items10: "All consumables +10", equips1: "All weapons/armors +1",
        cheatDone: "Applied", cheatMapOnly: "Only available on Scene_Map", cheatNoDebug: "Debug scene unavailable", cheatNoParty: "Start a game first",
        km: { enter: "OK", esc: "Cancel/Menu", shift: "Dash", pageup: "Prev page", pagedown: "Next page",
              z: "OK", x: "Cancel", space: "OK", mouse_left: "Mouse left", mouse_right: "Mouse right", nothing: "Nothing" }
    } : {
        title: "PocketMZ 菜单", resume: "继续游戏", fps: "帧率", speed: "加速",
        showFps: "显示帧数", volume: "总音量", scale: "渲染分辨率", scaleScreen: "屏幕原生直绘", scaleNative: "游戏原生 1:1", scale75: "均衡 75%",
        scaleOff: "游戏原始", scaleAuto: "按屏幕", dispMode: "画面显示", dispFit: "适应", dispCover: "覆盖", dispInteger: "整数倍", smooth: "平滑画面", compatMode: "兼容模式", shader: "画面滤镜", shaderOff: "关", autosave: "自动保存/加载", runtime: "运行时", rtAuto: "自动（默认 β）", rtNow: "当前：", rtNext: "下次启动游戏生效", rtNoBeta: "β 未安装，将使用 NW.js", stopEs: "运行时关闭 ES（省内存）", next: "（下次启动生效）", quit: "退出游戏", quitAsk: "退出游戏？（没存档的进度会丢失）", quitAskAuto: "退出游戏？（将自动保存当前进度）", autoLoaded: "已自动加载存档",
        yes: "退出", no: "返回", on: "开", off: "关", hint: HANDHELD_HOTKEYS ? "F2 + F1：PocketMZ 菜单" : "Select + X：PocketMZ 菜单",
        keys: "↑↓ 选择 · ←→ 调整 · A 确定 · B 返回",
        backups: "存档快照管理", noBackups: "还没有快照（启动游戏时自动创建，也可在此手动创建）",
        files: n => n + " 个文件", restoreAsk: t => "确认恢复到 " + t + "？（将先自动备份当前存档，再安全恢复）",
        restore: "恢复", restored: "已安全恢复存档，请重新读档或返回标题。", failed: "失败：", ok: "好",
        snapCreate: "[+ 立即创建手动快照]", snapCreated: "已创建手动快照（默认已锁定）",
        snapEmptySave: "当前存档目录为空，无法创建快照",
        snapDetailRestore: "恢复此快照", snapDetailLock: "锁定（防自动清理）", snapDetailUnlock: "解锁（允许删除或清理）",
        snapDetailDelete: "删除此快照", snapDelAsk: t => "确认永久删除快照 " + t + "？",
        snapDelYes: "删除", snapDeleted: "快照已删除",
        snapLockedNoDel: "该快照已锁定，请先解锁后再删除",
        snapLockedMsg: "已锁定快照", snapUnlockedMsg: "已解锁快照",
        snapEmptyOrCorrupt: "快照为空或无有效存档文件，已拒绝恢复",
        snapTagManual: "[手动]", snapTagPreCheat: "[改前]", snapTagBeforeRestore: "[还原前]", snapTagAuto: "[自动]",
        snapTagLock: "·锁", snapSlotPrefix: "槽",
        snapHostSave: "实时存档: ",
        snapVolLine: (saveLbl, curLbl, isOther, freeMB) => "实时: " + saveLbl + " | 快照: " + curLbl + " (" + (isOther ? "异卡互保" : "同卡") + ") · " + freeMB + "MB",
        snapSwitchVol: "切换快照卡", snapModeOther: "异卡互保", snapModeSame: "同卡",
        snapCopyTo: lbl => "复制到其他卡 -> " + lbl,
        snapCopiedTo: lbl => "已复制到 " + lbl,
        snapVolUnavail: "目标存储卡不可写或空间不足",
        snapRollbackOk: "恢复失败，已自动回滚至还原前存档：",
        snapRollbackFail: "恢复失败且回滚异常（请检查还原前快照）：",
        snapNoSpace: "目标卷剩余空间不足",
        prebuild: "预处理图片（一次性）", prebuildNote: "把大图按屏幕尺寸存下来，以后载入更快、更省内存。处理时游戏保持暂停。", prebuildRun: n => "处理中… " + n, prebuildDone: r => "完成：新建 " + r.built + "，已有 " + r.skipped + "，失败 " + r.failed, prebuildNone: "这个游戏不需要（图片都不大）",
        keymap: "按键与灵敏度", note1: "修改立即生效（仅此游戏）。", note2: HANDHELD_HOTKEYS ? "F2 + F1 打开本菜单。" : "Select + X 打开本菜单。",
        kmPreset: "快捷预设", kmPresetDef: "默认", kmPresetJp: "日式 (A<->B互换)",
        touchSens: "触控板灵敏度", stickDz: "摇杆死区", cursorSpd: "光标速度",
        kmPickTitle: k => "设置 " + k + " 映射目标", kmReservedNote: "系统保留: Select+X(菜单) / Select+Start(退出)",
        kmConflictMigrated: (btn, to) => btn + " 已被重映射，对话开关已自动迁至 " + to,
        stick: "右摇杆", mouseSpd: "鼠标速度", vmouse: "虚拟鼠标模式 (" + (HANDHELD_HOTKEYS ? "F2+B" : "Select+L1") + ")", spSlow: "慢", spNormal: "标准", spFast: "快", dpad: "方向键 / 左摇杆", select: "Select", start: "Start",
        stickMouse: "鼠标指针", stickArrows: "方向键", none: "无", arrows: "方向键",
        f2Note: HANDHELD_HOTKEYS ? "F2 + F1：菜单 · F2 + Start：退出" : "Select + X：菜单 · Select + Start：退出",
        reset: "恢复默认按键与灵敏度", resetAsk: "恢复默认按键映射与灵敏度？", resetYes: "恢复",
        cheats: "辅助 / 金手指", cheatTab: "分类",
        cheatTabs: ["资源修改", "速度与辅助", "战斗与生存", "探索与防卡关"],
        customGold: "自定义输入金额", varGoldHint: "变量调试 (自定义货币)",
        varEdit: "变量编辑 (改自定义货币)", swEdit: "开关编辑", itemEdit: "指定道具 / 装备", actorEdit: "角色属性编辑",
        varTabCommon: "货币/常用", varTabAll: "全部非空", swTabAll: "全部非空", swTabOn: "仅已开启",
        showCheats: "显示金手指", dsQuickBar: "下屏快捷栏", dsLiveSplit: "双屏金手指同显", dsCloseSplit: "关闭同显",
        dsFocusCheat: "[金手指操作中] 点此 / 按B或Return → 回到游戏",
        dsFocusGame: "[游戏操作中] 点此 / 按Return → 返回金手指",
        itemCats: ["道具", "武器", "防具"], filterLabel: "视图", catLabel: "分类", pageLabel: "翻页", prevPage: "上一页", nextPage: "下一页", noMatch: "无匹配条目",
        curVal: "当前值：", curQty: "持有数：", actorLv: "等级",
        params: ["最大HP", "最大MP", "攻击力", "防御力", "魔法攻击", "魔法防御", "敏捷性", "幸运"],
        curGold: "当前金钱：", numAdd: "增加 (+)", numSet: "设为 (=)", numBack: "退格", numClear: "清空", numCancel: "取消",
        num10k: "×1万", num100m: "×1亿", goldAdded: v => "金钱已增加 " + v, goldSet: v => "金钱已设为 " + v,
        numKeys: "↑↓←→ 移动 · A 输入/确认 · B 返回",
        favs: "★ 收藏夹", favEmpty: "暂无收藏（在数据项或分页行按 Y 或点 ☆ 添加）",
        favAdded: "已加入收藏", favRemoved: "已取消收藏",
        jumpPageTitle: t => "跳转到页码 (1~" + t + ")", curPageLabel: (p, t) => "当前第 " + p + " / " + t + " 页",
        pageJumpHint: (p, t) => "第 " + p + "/" + t + " 页 · 跳页",
        pageBadge: (p, t) => "第 " + p + "/" + t + " 页",
        pagerPrev: "[L1 上一页]", pagerNext: "[下一页 R1]", pagerCenter: (p, t) => "第 " + p + " / " + t + " 页",
        pagedKeys: "↑↓ 选择 · L/R长按快翻 · X跳页 · Y收藏 · B返回",
        favsKeys: "↑↓ 选择 · A 直改/跳转 · X跳页 · Y移除 · B返回",
        fastForward: "对话快进（遇选项停）",
        msgMode: "对话模式", msgAssist: "对话快进与自动播放",
        msgOff: "关闭", msgAuto: "自动播放", msgSkip: "对话快进",
        autoMsgDelay: "自动播放速度",
        autoMsgDelayLabels: { 800: "快 (0.8s)", 1500: "标准 (1.5s)", 2500: "慢 (2.5s)", 4000: "极慢 (4.0s)" },
        autoMsgDynamic: "按字数微调停顿", skipStopOnChoice: "快进遇选项自动停",
        msgSkipStoppedChoice: "遇到选项，已停止对话快进",
        skipToggleKey: "快进开关实体键", autoToggleKey: "自动播放开关实体键",
        msgSwitchedSkip: "对话快进: 开", msgSwitchedAuto: "自动播放: 开", msgSwitchedOff: "对话辅助: 关",
        fullHeal: "全员满 HP/MP/TP", godMode: "无敌模式", infMp: "无限 MP",
        dmgMult: "伤害倍率", oneHit: "一击必杀", expMult: "经验倍率", goldMult: "金币倍率",
        noclip: "穿墙模式", moveBoost: "移速提升", moveNormal: "原速", noEncounter: "禁用随机遇敌",
        forceSave: "随时强制存档", openDebug: "打开开关/变量调试",
        gold10k: "金钱 +10,000", gold100k: "金钱 +100,000", goldMax: "金钱 999,999",
        lv1: "全员等级 +1", lv5: "全员等级 +5", items10: "全消耗道具 +10", equips1: "全武器防具 +1",
        cheatDone: "已应用", cheatMapOnly: "仅限地图场景使用", cheatNoDebug: "当前不可打开调试菜单", cheatNoParty: "请先进入游戏",
        km: { enter: "确定", esc: "取消/菜单", shift: "冲刺", pageup: "上一页", pagedown: "下一页",
              z: "确定", x: "取消", space: "确定", mouse_left: "鼠标左键", mouse_right: "鼠标右键", nothing: "无" }
    };

    // settings: diskSet keeps the game's own pocketmz.json values; ES forced options override `set` in memory only.
    const diskSet = {};
    try { if (SETTINGS && fs.existsSync(SETTINGS)) Object.assign(diskSet, JSON.parse(fs.readFileSync(SETTINGS, "utf8"))); } catch (e) {}
    const IS_DS = !!(penv.PMZ_DUAL_SCREEN === "1" || globalThis.PMZ_DUAL_SCREEN === "1" || globalThis.PMZ_IS_DS || (globalThis.dualState && globalThis.dualState.active));
    const RS_OPTS = ["screen", "native", "0.75"];
    const normRenderScale = v => (v === "native" || v === "off") ? "native" : (v === "0.75" ? "0.75" : "screen");
    const envRenderScale = (penv.POCKETMZ_RENDER_SCALE === "screen" || penv.POCKETMZ_RENDER_SCALE === "native" || penv.POCKETMZ_RENDER_SCALE === "0.75" || penv.POCKETMZ_RENDER_SCALE === "off" || penv.POCKETMZ_RENDER_SCALE === "auto") ? normRenderScale(penv.POCKETMZ_RENDER_SCALE) : "screen";
    const set = Object.assign({ showFps: false, volume: 100, renderScale: envRenderScale, displayMode: (penv.POCKETMZ_DISPLAY_MODE === "cover" || penv.POCKETMZ_DISPLAY_MODE === "integer") ? penv.POCKETMZ_DISPLAY_MODE : "fit", autosave: false, compatMode: penv.POCKETMZ_COMPAT_MODE === "1", shader: penv.PMZ_SHADER || "off", showCheats: false, dsQuickBar: false, dsLiveSplit: false, backupTarget: "other", autoMsgDelayMs: 1500, autoMsgDynamic: true, skipStopOnChoice: true, skipToggleKey: "r2", autoToggleKey: "l2", keyMap: {}, touchSensitivity: 1.0, stickDeadzone: 0.25, cursorSpeed: 1.0, favorites: {} }, diskSet);
    if (!set.keyMap || typeof set.keyMap !== "object" || Array.isArray(set.keyMap)) set.keyMap = {};
    set.renderScale = normRenderScale(set.renderScale);
    const DISP_OPTS = ["fit", "cover", "integer"];
    const DISP_LABELS = { fit: () => L.dispFit, cover: () => L.dispCover, integer: () => L.dispInteger };
    const dispLabel = v => (DISP_LABELS[v] ? DISP_LABELS[v]() : L.dispFit);
    const SHADER_OPTS = ["off", "sharp", "lcd", "crt", "cas"];
    const SHADER_LABELS = { off: () => L.shaderOff, sharp: () => "Sharp Bilinear", lcd: () => "LCD Grid", crt: () => "CRT", cas: () => "CAS" };
    const shaderLabel = v => (SHADER_LABELS[v] ? SHADER_LABELS[v]() : L.shaderOff);
    if (penv.POCKETMZ_ES_SHOW_FPS === "1" || penv.POCKETMZ_ES_SHOW_FPS === "0") set.showFps = penv.POCKETMZ_ES_SHOW_FPS === "1";
    if (penv.POCKETMZ_ES_RENDER_SCALE === "screen" || penv.POCKETMZ_ES_RENDER_SCALE === "native" || penv.POCKETMZ_ES_RENDER_SCALE === "0.75" || penv.POCKETMZ_ES_RENDER_SCALE === "auto" || penv.POCKETMZ_ES_RENDER_SCALE === "off") {
        set.renderScale = normRenderScale(penv.POCKETMZ_ES_RENDER_SCALE);
    }
    globalThis.__pmzRenderScaleMode = set.renderScale;
    if (typeof window.PMZ_applyRenderScaleHost === "function") window.PMZ_applyRenderScaleHost(set.renderScale);
    if (DISP_OPTS.includes(penv.POCKETMZ_ES_DISPLAY_MODE)) set.displayMode = penv.POCKETMZ_ES_DISPLAY_MODE;
    if (!DISP_OPTS.includes(set.displayMode)) set.displayMode = "fit";
    if (penv.POCKETMZ_ES_SMOOTH === "1" || penv.POCKETMZ_ES_SMOOTH === "0") set.smooth = penv.POCKETMZ_ES_SMOOTH === "1";
    if (penv.POCKETMZ_ES_STOP_ES === "1" || penv.POCKETMZ_ES_STOP_ES === "0") set.stopES = penv.POCKETMZ_ES_STOP_ES === "1";
    if (["nw", "beta", "auto"].includes(penv.POCKETMZ_ES_RUNTIME)) set.runtime = penv.POCKETMZ_ES_RUNTIME;
    if (penv.POCKETMZ_ES_AUTOSAVE === "1" || penv.POCKETMZ_ES_AUTOSAVE === "0") set.autosave = penv.POCKETMZ_ES_AUTOSAVE === "1";
    const smoothEff = () => typeof set.smooth === "boolean" ? set.smooth
        : penv.POCKETMZ_SMOOTH === "1" ? true
        : penv.POCKETMZ_SMOOTH === "0" ? false
        : typeof window.PMZ_SMOOTH === "boolean" ? window.PMZ_SMOOTH
        : IS_MZ;
    const fsyncDirSafe = dirPath => {
        if (!fs || typeof fs.openSync !== "function" || typeof fs.fsyncSync !== "function" || typeof fs.closeSync !== "function") return;
        let dfd = null;
        try { dfd = fs.openSync(dirPath, "r"); fs.fsyncSync(dfd); } catch (_) {}
        finally { if (dfd !== null) { try { fs.closeSync(dfd); } catch (_) {} } }
    };
    const writeFileAtomic = (filePath, data, allowEmpty) => {
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const buf = (typeof Buffer !== "undefined" && Buffer.isBuffer(data)) ? data
            : (typeof Buffer !== "undefined" ? Buffer.from(String(data), "utf8") : String(data));
        const isEmpty = (typeof Buffer !== "undefined" && Buffer.isBuffer(buf)) ? buf.length === 0 : String(buf).length === 0;
        if (isEmpty && !allowEmpty) {
            try {
                if (fs.existsSync(filePath) && fs.statSync(filePath).size > 0) {
                    throw new Error("PMZ_SAVE_GUARD: refused to overwrite non-empty file with empty data: " + filePath);
                }
            } catch (e) { if (e && String(e.message).includes("PMZ_SAVE_GUARD")) throw e; }
        }
        const tmp = filePath + ".pmz.tmp";
        let fd = null;
        try {
            if (typeof fs.openSync === "function" && typeof fs.writeSync === "function" && typeof fs.closeSync === "function") {
                fd = fs.openSync(tmp, "w");
                if (typeof Buffer !== "undefined" && Buffer.isBuffer(buf)) {
                    let off = 0;
                    while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
                } else {
                    fs.writeSync(fd, buf);
                }
                if (typeof fs.fsyncSync === "function") fs.fsyncSync(fd);
                fs.closeSync(fd);
                fd = null;
            } else {
                fs.writeFileSync(tmp, buf);
            }
            fs.renameSync(tmp, filePath);
            fsyncDirSafe(dir);
        } catch (err) {
            if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} }
            try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
            throw err;
        }
    };
    const save = key => {
        if (key) diskSet[key] = set[key];
        if (!SETTINGS || !fs || !path) return;
        try { writeFileAtomic(SETTINGS, JSON.stringify(diskSet, null, 1), false); } catch (e) {}
    };
    let speed = 1;
    // runtime (auto | beta | nw): per game in pocketmz.json ("runtime"), else the global default in settings.json, else auto.
    const HAS_NW = penv.POCKETMZ_NW_INST !== "0";
    const RT_OPTS = HAS_NW ? ["nw", "beta", "auto"] : ["beta"];
    const rtEff = () => {
        if (!HAS_NW) return "beta";
        return RT_OPTS.includes(set.runtime) ? set.runtime : RT_OPTS.includes(penv.POCKETMZ_RT_GLOBAL) ? penv.POCKETMZ_RT_GLOBAL : "auto";
    };
    const rtName = v => v === "beta" ? (HAS_NW ? "β" : "β (β-only)") : v === "auto" ? L.rtAuto : "NW.js";
    let rtChanged = false;
    const rtNote = () => {
        const v = rtEff(), now = penv.POCKETMZ_RT_NOW;
        return [now ? L.rtNow + rtName(now) : "", rtChanged ? L.rtNext : "", v !== "nw" && penv.POCKETMZ_BETA_INST === "0" ? L.rtNoBeta : ""].filter(Boolean).join("  ·  ");
    };

    let open = false, liveSplitActive = false, liveSplitFocus = "cheat";
    const isLiveSplitPage = p => p === "cheats" || p === "numpad" || p === "vars" || p === "switches" || p === "items" || p === "actors" || p === "actorParams" || p === "favs";
    const isLiveSplitActive = () => !!(open && liveSplitActive && set.showCheats && set.dsLiveSplit && IS_DS && isLiveSplitPage(page));
    const isMenuBlocking = () => !!(open && !isLiveSplitActive());
    let paused = false, slow = false, ff = false, slowTick = 0, f2Held = false, f2Timer = null;
    const FF_SPEED = 3;

    // WebAudio.setMasterVolume exists in MZ and MV 1.6 (same code)
    const applyVolume = () => { if (window.WebAudio && WebAudio.setMasterVolume) WebAudio.setMasterVolume(set.volume / 100); };
    const _initAudio = window.WebAudio && WebAudio.initialize;
    if (_initAudio) WebAudio.initialize = function() { const r = _initAudio.apply(this, arguments); applyVolume(); return r; };
    applyVolume();

    // FPS display: drawn frames per second
    let fpsBox = null, drawn = 0;
    const R0 = () => IS_MZ ? (Graphics.app && Graphics.app.renderer) : Graphics._renderer;
    const fpsTick = () => {
        if (!set.showFps) { if (fpsBox) fpsBox.hidden = true; return; }
        if (!fpsBox) {
            fpsBox = document.createElement("div");
            fpsBox.style.cssText = "position:fixed;left:4px;top:4px;z-index:30;padding:1px 6px;font:12px sans-serif;color:#fff;background:rgba(0,0,0,.6);border-radius:3px;pointer-events:none";
            document.body.appendChild(fpsBox);
        }
        fpsBox.hidden = false;
        fpsBox.textContent = drawn + " fps" + (speed > 1 ? "  ×" + speed : "");
        drawn = 0;
    };
    setInterval(fpsTick, 1000);
    const hookRender = () => {
        const R = R0();
        if (!R || R._pmzCount) return !!R;
        const r = R.render;
        R.render = function() { drawn++; return r.apply(this, arguments); };
        R._pmzCount = true;
        return true;
    };
    const hookTimer = setInterval(() => { if (hookRender()) clearInterval(hookTimer); }, 500);

    // the layer
    const css = document.createElement("style");
    css.textContent = "#pmzMenu{position:fixed;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;background:rgba(10,12,16,.72);font-family:'Noto Sans CJK JP','Noto Sans CJK SC',sans-serif;color:#e8eaf0}" +
        "#pmzMenu[hidden]{display:none}#pmzMenu .box{width:min(560px,92vw);max-height:96vh;box-sizing:border-box;display:flex;flex-direction:column;background:#1b1f29;border:1px solid #2e3446;border-radius:8px;padding:12px 14px}" +
        "#pmzMenu h1{margin:0 0 8px;font-size:17px;color:#4f8cff}#pmzMenu .row{display:flex;justify-content:space-between;gap:10px;padding:6px 10px;border-radius:5px;font-size:15px}" +
        "#pmzMenu .row.sel{background:#4f8cff;color:#fff}#pmzMenu .v{color:#9aa3b5;text-align:right}#pmzMenu .row.sel .v{color:#fff}#pmzMenu .keys{margin-top:8px;font-size:12px;color:#9aa3b5}" +
        "#pmzMenu .list{overflow-y:auto;min-height:0;flex:1 1 auto}#pmzMenu .list .row{padding:3px 10px;font-size:14px}#pmzMenu .row.dim{opacity:.45}" +
        "#pmzMenu .note{margin-top:6px;font-size:12px;color:#9aa3b5}" +
        "#pmzMenu .numcur{font-size:13px;color:#9aa3b5;margin-bottom:4px}" +
        "#pmzMenu .numdisp{padding:6px 10px;margin-bottom:8px;background:#11141c;border:1px solid #2e3446;border-radius:5px;font-size:18px;font-weight:bold;color:#fff;text-align:right;letter-spacing:0.5px}" +
        "#pmzMenu .numgrid{display:grid;grid-template-columns:repeat(6,1fr);gap:5px}" +
        "#pmzMenu .numbtn{padding:7px 2px;text-align:center;background:#262b38;border:1px solid #353c4f;border-radius:5px;font-size:13px;color:#e8eaf0;cursor:pointer;user-select:none}" +
        "#pmzMenu .numbtn.sel{background:#4f8cff;border-color:#4f8cff;color:#fff;font-weight:bold}" +
        "#pmzMenu .numbtn.act{background:#2d3b54}" +
        "#pmzMenu .ask{padding:6px 10px;font-size:15px}" +
        "#pmzMenu .pmz-pager{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px}" +
        "#pmzMenu .pmz-pbtn{flex:1;text-align:center;padding:5px 8px;border-radius:5px;font-size:13px;border:1px solid #4f8cff;background:#263248;color:#fff;cursor:pointer;user-select:none}" +
        "#pmzMenu .pmz-pbtn.dim{opacity:.38;border-color:#353c4f;background:#1f2531;color:#8b99b0;cursor:default}" +
        "#pmzMenu .pmz-pind{min-width:96px;text-align:center;font-size:13px;font-weight:bold;color:#f2bd38}" +
        "#pmzHint{position:fixed;right:8px;bottom:8px;z-index:30;padding:3px 8px;font:12px sans-serif;color:#fff;background:rgba(0,0,0,.55);border-radius:4px;pointer-events:none}";

    const toast = (() => {
        let box = null, timer = null;
        return text => {
            if (!box) {
                box = document.createElement("div");
                box.style.cssText = "position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:45;padding:4px 12px;font:14px 'Noto Sans CJK JP','Noto Sans CJK SC',sans-serif;color:#fff;background:rgba(0,0,0,.7);border-radius:4px;pointer-events:none";
                document.body.appendChild(box);
            }
            box.textContent = text; box.hidden = false;
            clearTimeout(timer); timer = setTimeout(() => { box.hidden = true; }, 1500);
        };
    })();

    // save backups: POCKETMZ_BACKUP_SLOTS (multi-vol) > POCKETMZ_BACKUP_DIR > <thin copy>/save-backups/
    const DEFAULT_BKDIR = (penv.POCKETMZ_BACKUP_DIR && String(penv.POCKETMZ_BACKUP_DIR)) || (fs && APPDIR ? path.join(APPDIR, "save-backups") : null);
    const HOST_SAVE_DIR = (penv.POCKETMZ_HOST_SAVE_DIR && String(penv.POCKETMZ_HOST_SAVE_DIR)) || null;
    const SAVE_VOL_LABEL = (penv.POCKETMZ_SAVE_VOL_LABEL && String(penv.POCKETMZ_SAVE_VOL_LABEL)) || "";
    const parseBackupSlots = () => {
        const raw = penv.POCKETMZ_BACKUP_SLOTS;
        if (!raw || typeof raw !== "string") return [];
        try {
            const arr = JSON.parse(raw);
            if (!Array.isArray(arr) || arr.length === 0) return [];
            const mapped = arr.filter(s => s && s.id && (s.mountPath || s.hostPath)).map(s => {
                const useMount = !!(s.mountPath && fs && fs.existsSync(s.mountPath));
                return {
                    id: String(s.id),
                    label: String(s.label || s.id),
                    hostPath: String(s.hostPath || ""),
                    mountPath: String(s.mountPath || ""),
                    dir: useMount ? String(s.mountPath) : String(s.hostPath || s.mountPath),
                    freeMB: Number(s.freeMB) || 0,
                    isSameAsSave: !!s.isSameAsSave,
                    readOnly: !!s.readOnly,
                };
            });
            if (mapped.length === 0 || (mapped.length === 1 && mapped[0].isSameAsSave)) return [];
            return mapped;
        } catch (_) {
            return [];
        }
    };
    const BACKUP_SLOTS = parseBackupSlots();
    const resolveActiveSlot = () => {
        if (BACKUP_SLOTS.length === 0) return null;
        const pref = String(set.backupTarget || "other");
        let picked = null;
        if (pref === "other") {
            picked = BACKUP_SLOTS.find(s => !s.isSameAsSave && !s.readOnly)
                || BACKUP_SLOTS.find(s => !s.isSameAsSave)
                || BACKUP_SLOTS.find(s => !s.readOnly)
                || BACKUP_SLOTS[0];
        } else if (pref === "same") {
            picked = BACKUP_SLOTS.find(s => s.isSameAsSave)
                || BACKUP_SLOTS.find(s => !s.readOnly)
                || BACKUP_SLOTS[0];
        } else {
            picked = BACKUP_SLOTS.find(s => s.id === pref)
                || BACKUP_SLOTS.find(s => !s.isSameAsSave && !s.readOnly)
                || BACKUP_SLOTS.find(s => !s.isSameAsSave)
                || BACKUP_SLOTS.find(s => !s.readOnly)
                || BACKUP_SLOTS[0];
        }
        return picked || null;
    };
    const activeBkDir = () => {
        const sl = resolveActiveSlot();
        return (sl && sl.dir) || DEFAULT_BKDIR;
    };
    const otherBackupSlot = () => {
        if (BACKUP_SLOTS.length <= 1) return null;
        const cur = resolveActiveSlot();
        if (!cur) return null;
        return BACKUP_SLOTS.find(s => s.id !== cur.id && s.isSameAsSave !== cur.isSameAsSave) ||
            BACKUP_SLOTS.find(s => s.id !== cur.id) || null;
    };
    const cycleBackupSlot = () => {
        if (BACKUP_SLOTS.length <= 1) return null;
        const cur = resolveActiveSlot();
        const idx = cur ? BACKUP_SLOTS.findIndex(s => s.id === cur.id) : 0;
        const next = BACKUP_SLOTS[(idx + 1) % BACKUP_SLOTS.length];
        set.backupTarget = next.id;
        return next;
    };
    const wrapVolWriteError = err => {
        const code = err && err.code;
        if (code === "EROFS" || code === "ENOSPC" || code === "ENOENT" || code === "EACCES") {
            return new Error(L.snapVolUnavail + " (" + code + ")");
        }
        return err;
    };
    const assertWritableRoot = (bkRoot, slotObj) => {
        const sl = slotObj || BACKUP_SLOTS.find(s => s.dir === bkRoot);
        if (sl && sl.readOnly) {
            throw wrapVolWriteError(Object.assign(new Error("read-only volume"), { code: "EROFS" }));
        }
    };
    const saveDir = () => {
        try { return IS_MZ ? StorageManager.fileDirectoryPath() : StorageManager.localFileDirectoryPath(); } catch (e) { return null; }
    };
    const stamp = () => {
        const d = new Date(), p = n => String(n).padStart(2, "0");
        return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
    };
    const isTempSaveFile = name => /\.(pmz\.tmp|restore\.tmp|tmp)(\.\d+)?$/i.test(name) || name === ".DS_Store";
    const rmDirSafe = target => {
        if (!fs || !fs.existsSync(target)) return;
        if (typeof fs.rmSync === "function") { fs.rmSync(target, { recursive: true, force: true }); return; }
        for (const name of fs.readdirSync(target)) {
            const p1 = path.join(target, name);
            if (fs.statSync(p1).isDirectory()) rmDirSafe(p1);
            else fs.unlinkSync(p1);
        }
        fs.rmdirSync(target);
    };
    const scanSaveTree = (rootDir, skipMeta, bestEffort) => {
        const files = [];
        let totalBytes = 0;
        let hadError = false;
        const walkTree = (curDir, relPrefix) => {
            if (!fs.existsSync(curDir)) return;
            let entries;
            try { entries = fs.readdirSync(curDir); } catch (err) {
                if (!bestEffort) throw err;
                hadError = true;
                return;
            }
            for (const name of entries) {
                if (isTempSaveFile(name)) continue;
                if (skipMeta && !relPrefix && name === "snapshot.json") continue;
                const full = path.join(curDir, name);
                const rel = relPrefix ? (relPrefix + "/" + name) : name;
                let st;
                try { st = fs.statSync(full); } catch (err) {
                    if (!bestEffort) throw err;
                    hadError = true;
                    continue;
                }
                if (st.isDirectory()) walkTree(full, rel);
                else if (st.isFile()) {
                    files.push({ rel, full, size: st.size || 0 });
                    totalBytes += st.size || 0;
                }
            }
        };
        walkTree(rootDir, "");
        return { files, fileCount: files.length, totalBytes, hadError };
    };
    const copyDir = (from, to, opts) => {
        const o = opts || {};
        fs.mkdirSync(to, { recursive: true });
        let entries;
        try {
            entries = fs.readdirSync(from);
        } catch (err) {
            if (o.bestEffort) {
                if (Array.isArray(o.skipped)) o.skipped.push(o.relPrefix || ".");
                return;
            }
            throw err;
        }
        for (const f of entries) {
            if (isTempSaveFile(f)) continue;
            if (o.skipMeta && f === "snapshot.json") continue;
            const s1 = path.join(from, f);
            const d1 = path.join(to, f);
            const rel = o.relPrefix ? (o.relPrefix + "/" + f) : f;
            let st;
            try {
                st = fs.statSync(s1);
            } catch (err) {
                if (!o.bestEffort) throw err;
                if (Array.isArray(o.skipped)) o.skipped.push(rel);
                continue;
            }
            if (st.isDirectory()) {
                copyDir(s1, d1, { skipMeta: false, useAtomic: o.useAtomic, bestEffort: o.bestEffort, skipped: o.skipped, relPrefix: rel });
            } else if (st.isFile()) {
                if (o.useAtomic) {
                    let data;
                    try {
                        data = fs.readFileSync(s1);
                    } catch (err) {
                        if (!o.bestEffort) throw err;
                        if (Array.isArray(o.skipped)) o.skipped.push(rel);
                        continue;
                    }
                    try {
                        writeFileAtomic(d1, data, st.size === 0);
                    } catch (err) {
                        if (!o.bestEffort || (err && (err.code === "ENOSPC" || err.code === "EROFS" || err.code === "EACCES"))) throw err;
                        if (Array.isArray(o.skipped)) o.skipped.push(rel);
                    }
                } else {
                    try {
                        fs.copyFileSync(s1, d1);
                    } catch (err) {
                        if (!o.bestEffort || (err && (err.code === "ENOSPC" || err.code === "EROFS" || err.code === "EACCES"))) throw err;
                        if (Array.isArray(o.skipped)) o.skipped.push(rel);
                    }
                }
            }
        }
    };
    const inferSnapType = name => {
        if (name.endsWith("-manual")) return { type: "manual", locked: false };
        if (name.endsWith("-pre-cheat")) return { type: "pre-cheat", locked: true };
        if (name.endsWith("-before-restore")) return { type: "before-restore", locked: false };
        return { type: "auto", locked: false };
    };
    const readSnapshotMeta = (name, bkRoot) => {
        const root = bkRoot || activeBkDir();
        const inferred = inferSnapType(name);
        const metaPath = path.join(root, name, "snapshot.json");
        try {
            if (fs.existsSync(metaPath)) {
                const raw = JSON.parse(fs.readFileSync(metaPath, "utf8"));
                if (raw && typeof raw === "object") {
                    return Object.assign({ version: 1 }, inferred, raw, {
                        type: raw.type || inferred.type,
                        locked: typeof raw.locked === "boolean" ? raw.locked : inferred.locked,
                    });
                }
            }
        } catch (_) {}
        return Object.assign({ version: 1 }, inferred);
    };
    const writeSnapshotMeta = (dirPath, meta) => {
        writeFileAtomic(path.join(dirPath, "snapshot.json"), JSON.stringify(meta, null, 2), false);
    };
    const detectLatestSlotInfo = files => {
        let latestSlot = 0;
        let bestMtime = -1;
        for (const f of files) {
            const m = /^file(\d+)\.(rmmzsave|rpgsave)$/i.exec(f.rel);
            if (m && f.size > 0) {
                const id = parseInt(m[1], 10);
                let mt = 0;
                try { mt = fs.statSync(f.full).mtimeMs || 0; } catch (_) {}
                if (mt > bestMtime || (mt === bestMtime && id > latestSlot)) {
                    bestMtime = mt;
                    latestSlot = id;
                }
            }
        }
        return latestSlot;
    };
    const formatSizeKB = bytes => {
        if (!bytes || bytes <= 0) return "0KB";
        if (bytes < 1024) return bytes + "B";
        if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + "KB";
        return (bytes / (1024 * 1024)).toFixed(1) + "MB";
    };
    const buildSnapSummary = (fileCount, totalBytes, latestSlot) => {
        const parts = [];
        if (latestSlot > 0) parts.push(L.snapSlotPrefix + latestSlot);
        parts.push(L.files(fileCount));
        parts.push(formatSizeKB(totalBytes));
        return parts.join(" · ");
    };
    const createBackupSnapshot = (type, locked, bkRootOverride, extraOpts) => {
        const bestEffort = !!(extraOpts && extraOpts.bestEffort);
        const bkRoot = bkRootOverride || activeBkDir();
        if (!fs || !bkRoot) throw new Error("no backup folder");
        assertWritableRoot(bkRoot, bkRootOverride ? null : resolveActiveSlot());
        const dir = saveDir();
        if (!dir || !fs.existsSync(dir)) throw new Error(L.snapEmptySave);
        const scan = scanSaveTree(dir, true, bestEffort);
        if (!scan.files.some(f => f.size > 0)) {
            if (bestEffort && scan.hadError) return null;
            throw new Error(L.snapEmptySave);
        }
        const baseName = stamp() + (type && type !== "auto" ? "-" + type : "");
        let name = baseName;
        let seq = 1;
        while (fs.existsSync(path.join(bkRoot, name))) { name = baseName + "_" + (seq++); }
        const dst = path.join(bkRoot, name);
        const skipped = [];
        try {
            copyDir(dir, dst, { skipMeta: true, useAtomic: true, bestEffort, skipped });
            const dstScan = scanSaveTree(dst, true);
            if (bestEffort && dstScan.fileCount === 0 && skipped.length > 0) {
                rmDirSafe(dst);
                return null;
            }
            const latestSlot = detectLatestSlotInfo(dstScan.files);
            const meta = {
                version: 1,
                type: type || "manual",
                locked: !!locked,
                createdAt: Date.now(),
                engine: IS_MZ ? "MZ" : "MV",
                fileCount: dstScan.fileCount,
                totalBytes: dstScan.totalBytes,
                latestSlot,
                summary: buildSnapSummary(dstScan.fileCount, dstScan.totalBytes, latestSlot),
            };
            if (skipped.length > 0) meta.skippedCorruptFiles = skipped;
            writeSnapshotMeta(dst, meta);
            return { name, bkDir: bkRoot, label: name.slice(4, 6) + "-" + name.slice(6, 8) + " " + name.slice(9, 11) + ":" + name.slice(11, 13), files: dstScan.fileCount, totalBytes: dstScan.totalBytes, type: meta.type, locked: meta.locked, latestSlot, summary: meta.summary, meta };
        } catch (err) {
            rmDirSafe(dst);
            throw wrapVolWriteError(err);
        }
    };
    const setBackupLocked = (b, locked) => {
        const bkRoot = (b && b.bkDir) || activeBkDir();
        if (!fs || !bkRoot || !b || !b.name) return;
        assertWritableRoot(bkRoot, (b && b.bkDir) ? null : resolveActiveSlot());
        const dirPath = path.join(bkRoot, b.name);
        const meta = readSnapshotMeta(b.name, bkRoot);
        meta.locked = !!locked;
        if (!meta.fileCount) {
            const sc = scanSaveTree(dirPath, true);
            meta.fileCount = sc.fileCount;
            meta.totalBytes = sc.totalBytes;
            meta.latestSlot = detectLatestSlotInfo(sc.files);
            meta.summary = buildSnapSummary(sc.fileCount, sc.totalBytes, meta.latestSlot);
        }
        try { writeSnapshotMeta(dirPath, meta); } catch (err) { throw wrapVolWriteError(err); }
        b.locked = meta.locked;
        b.meta = meta;
    };
    const deleteBackup = b => {
        const bkRoot = (b && b.bkDir) || activeBkDir();
        if (!fs || !bkRoot || !b || !b.name) return;
        assertWritableRoot(bkRoot, (b && b.bkDir) ? null : resolveActiveSlot());
        const meta = readSnapshotMeta(b.name, bkRoot);
        if (meta.locked) throw new Error(L.snapLockedNoDel);
        try { rmDirSafe(path.join(bkRoot, b.name)); } catch (err) { throw wrapVolWriteError(err); }
    };
    const listBackups = bkRootOverride => {
        const bkRoot = bkRootOverride || activeBkDir();
        if (!bkRoot || !fs.existsSync(bkRoot)) return [];
        return fs.readdirSync(bkRoot).filter(n => {
            if (!/^\d{8}-\d{6}/.test(n)) return false;
            try { return fs.statSync(path.join(bkRoot, n)).isDirectory(); } catch (_) { return false; }
        }).sort().reverse().map(n => {
            const dirPath = path.join(bkRoot, n);
            const meta = readSnapshotMeta(n, bkRoot);
            let files = meta.fileCount || 0;
            let totalBytes = meta.totalBytes || 0;
            let latestSlot = meta.latestSlot || 0;
            if (!files) {
                try {
                    const sc = scanSaveTree(dirPath, true);
                    files = sc.fileCount;
                    totalBytes = sc.totalBytes;
                    latestSlot = detectLatestSlotInfo(sc.files);
                } catch (_) {}
            }
            const t = n.slice(4, 6) + "-" + n.slice(6, 8) + " " + n.slice(9, 11) + ":" + n.slice(11, 13);
            const summary = meta.summary || buildSnapSummary(files, totalBytes, latestSlot);
            return { name: n, bkDir: bkRoot, label: t, files, totalBytes, type: meta.type, locked: !!meta.locked, latestSlot, summary, meta };
        });
    };
    const copyBackupToSlot = (b, targetSlot) => {
        if (!fs || !b || !b.name || !targetSlot || !targetSlot.dir) throw new Error(L.snapVolUnavail);
        assertWritableRoot(targetSlot.dir, targetSlot);
        const srcRoot = (b && b.bkDir) || activeBkDir();
        const srcDir = path.join(srcRoot, b.name);
        if (!fs.existsSync(srcDir)) throw new Error(L.snapEmptyOrCorrupt);
        const srcScan = scanSaveTree(srcDir, true);
        if (!srcScan.files.some(f => f.size > 0)) throw new Error(L.snapEmptyOrCorrupt);
        const dstRoot = targetSlot.dir;
        let dstName = b.name;
        let seq = 1;
        while (fs.existsSync(path.join(dstRoot, dstName))) {
            dstName = b.name + "_copy" + (seq > 1 ? seq : "");
            seq++;
        }
        const dstDir = path.join(dstRoot, dstName);
        try {
            copyDir(srcDir, dstDir, { skipMeta: false, useAtomic: true });
            return { name: dstName, slot: targetSlot };
        } catch (err) {
            rmDirSafe(dstDir);
            throw wrapVolWriteError(err);
        }
    };
    const writeFileVerified = (tmpPath, data) => {
        const dir = path.dirname(tmpPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const buf = (typeof Buffer !== "undefined" && Buffer.isBuffer(data)) ? data
            : (typeof Buffer !== "undefined" ? Buffer.from(String(data), "utf8") : String(data));
        const expected = (typeof Buffer !== "undefined" && Buffer.isBuffer(buf)) ? buf.length : String(buf).length;
        let fd = null;
        try {
            if (typeof fs.openSync === "function" && typeof fs.writeSync === "function" && typeof fs.closeSync === "function") {
                fd = fs.openSync(tmpPath, "w");
                if (typeof Buffer !== "undefined" && Buffer.isBuffer(buf)) {
                    let off = 0;
                    while (off < buf.length) {
                        const n = fs.writeSync(fd, buf, off, buf.length - off);
                        if (!n || n <= 0) throw new Error("Short write to " + tmpPath);
                        off += n;
                    }
                } else {
                    fs.writeSync(fd, buf);
                }
                if (typeof fs.fsyncSync === "function") fs.fsyncSync(fd);
                fs.closeSync(fd);
                fd = null;
            } else {
                fs.writeFileSync(tmpPath, buf);
            }
            const st = fs.statSync(tmpPath);
            if ((st.size || 0) !== expected) {
                throw new Error("Size mismatch after staging " + tmpPath + " (" + st.size + " != " + expected + ")");
            }
        } catch (err) {
            if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} }
            try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
            throw err;
        }
    };
    const stageAndSwapSaveTree = (srcRootDir, dstRootDir) => {
        const srcTree = scanSaveTree(srcRootDir, true);
        if (!srcTree.files.some(f => f.size > 0)) throw new Error(L.snapEmptyOrCorrupt);
        if (typeof fs.statfsSync === "function" && srcTree.totalBytes > 0) {
            let stfs = null;
            try { stfs = fs.statfsSync(dstRootDir); } catch (_) { stfs = null; }
            if (stfs && typeof stfs.bavail === "number" && typeof stfs.bsize === "number") {
                const freeBytes = stfs.bavail * stfs.bsize;
                const needBytes = srcTree.totalBytes + 1024 * 1024;
                if (freeBytes < needBytes) {
                    const err = new Error(L.snapNoSpace + " (" + Math.floor(freeBytes / 1024) + "KB < " + Math.ceil(needBytes / 1024) + "KB)");
                    err.code = "ENOSPC";
                    throw err;
                }
            }
        }
        const staged = [];
        const touchedDirs = new Set([dstRootDir]);
        const cleanupStaged = () => {
            for (const s of staged) {
                try { if (fs.existsSync(s.tmp)) fs.unlinkSync(s.tmp); } catch (_) {}
            }
        };
        try {
            // Phase 1: write all files to hidden .<name>.restore.tmp, fsync & verify size
            for (const f of srcTree.files) {
                const finalPath = path.join(dstRootDir, f.rel.replace(/\//g, path.sep));
                const parentDir = path.dirname(finalPath);
                const baseName = path.basename(finalPath);
                const tmpPath = path.join(parentDir, "." + baseName + ".restore.tmp");
                const payload = fs.readFileSync(f.full);
                staged.push({ tmp: tmpPath, final: finalPath, rel: f.rel });
                touchedDirs.add(parentDir);
                writeFileVerified(tmpPath, payload);
            }
            // Phase 2: commit all staged files via rename
            for (const s of staged) {
                try {
                    fs.renameSync(s.tmp, s.final);
                } catch (renErr) {
                    if (fs.existsSync(s.final)) {
                        try { fs.renameSync(s.final, s.final + ".corrupt." + Date.now()); } catch (_) {}
                        fs.renameSync(s.tmp, s.final);
                    } else {
                        throw renErr;
                    }
                }
            }
            for (const d of touchedDirs) fsyncDirSafe(d);
            // Phase 3: remove stale files absent from snapshot
            const keepSet = new Set(srcTree.files.map(f => f.rel));
            const curAfter = scanSaveTree(dstRootDir, false, true);
            for (const f of curAfter.files) {
                if (!keepSet.has(f.rel) && !/\.corrupt\.\d+$/i.test(f.rel)) {
                    try { fs.unlinkSync(f.full); } catch (_) {
                        try { fs.renameSync(f.full, f.full + ".corrupt." + Date.now()); } catch (_2) {}
                    }
                }
            }
            fsyncDirSafe(dstRootDir);
        } catch (err) {
            cleanupStaged();
            throw err;
        }
    };
    const restoreBackup = b => {
        const dir = saveDir();
        if (!dir) throw new Error("no save folder");
        const srcRoot = (b && b.bkDir) || activeBkDir();
        const srcDir = path.join(srcRoot, b.name);
        if (!fs.existsSync(srcDir)) throw new Error(L.snapEmptyOrCorrupt);
        const srcScan = scanSaveTree(srcDir, true);
        if (!srcScan.files.some(f => f.size > 0)) throw new Error(L.snapEmptyOrCorrupt);
        let beforeRestoreSnap = null;
        if (fs.existsSync(dir)) {
            const curScan = scanSaveTree(dir, true, true);
            if (curScan.files.some(f => f.size > 0)) {
                const tryRoots = [];
                const addRoot = (r, sl) => {
                    if (!r || tryRoots.includes(r)) return;
                    if (sl && sl.readOnly) return;
                    const matched = sl || BACKUP_SLOTS.find(s => s.dir === r);
                    if (matched && matched.readOnly) return;
                    tryRoots.push(r);
                };
                const curSlot = resolveActiveSlot();
                addRoot(activeBkDir(), curSlot);
                for (const sl of BACKUP_SLOTS) addRoot(sl.dir, sl);
                addRoot(DEFAULT_BKDIR, null);
                let snapped = false, lastErr = null;
                for (const r of tryRoots) {
                    try {
                        beforeRestoreSnap = createBackupSnapshot("before-restore", false, r, { bestEffort: true });
                        snapped = true;
                        break;
                    } catch (e) { lastErr = e; }
                }
                if (!snapped && lastErr) throw lastErr;
            }
        }
        fs.mkdirSync(dir, { recursive: true });
        try {
            stageAndSwapSaveTree(srcDir, dir);
        } catch (err) {
            if (beforeRestoreSnap && beforeRestoreSnap.bkDir && beforeRestoreSnap.name) {
                const rollbackSrc = path.join(beforeRestoreSnap.bkDir, beforeRestoreSnap.name);
                try {
                    stageAndSwapSaveTree(rollbackSrc, dir);
                } catch (rbErr) {
                    throw new Error(L.snapRollbackFail + (err && err.message || err) + " / " + (rbErr && rbErr.message || rbErr));
                }
                throw new Error(L.snapRollbackOk + (err && err.message || err));
            }
            throw err;
        }
        try {
            if (globalThis.localStorage && typeof globalThis.localStorage.reload === "function") {
                globalThis.localStorage.reload();
            }
        } catch (_) {}
        if (window.DataManager) {
            if (!IS_MZ) DataManager._globalInfo = null;
            if (typeof DataManager.loadGlobalInfo === "function") DataManager.loadGlobalInfo();
        }
    };
    let preCheatSnapDone = false;
    const triggerPreCheatSnapshot = () => {
        if (preCheatSnapDone) return false;
        const bkRoot = activeBkDir();
        if (!fs || !bkRoot) return false;
        const dir = saveDir();
        if (!dir || !fs.existsSync(dir)) return false;
        const sc = scanSaveTree(dir, true);
        if (!sc.files.some(f => f.size > 0)) return false;
        const dst = path.join(bkRoot, stamp() + "-pre-cheat");
        const notify = ok => {
            const custom = window.PMZ_CHEATS && window.PMZ_CHEATS._onPreCheat;
            if (typeof custom === "function") { try { custom(dst, ok); } catch (e) {} }
        };
        try {
            copyDir(dir, dst, { skipMeta: true, useAtomic: true });
            const dstSc = scanSaveTree(dst, true);
            if (!dstSc.files.some(f => f.size > 0)) {
                throw new Error("pre-cheat snapshot produced no files");
            }
            const latestSlot = detectLatestSlotInfo(dstSc.files);
            writeSnapshotMeta(dst, {
                version: 1,
                type: "pre-cheat",
                locked: true,
                createdAt: Date.now(),
                engine: IS_MZ ? "MZ" : "MV",
                fileCount: dstSc.fileCount,
                totalBytes: dstSc.totalBytes,
                latestSlot,
                summary: buildSnapSummary(dstSc.fileCount, dstSc.totalBytes, latestSlot),
            });
            preCheatSnapDone = true;
            notify(true);
            return true;
        } catch (e) {
            rmDirSafe(dst);
            preCheatSnapDone = false;
            console.warn("PocketMZ pre-cheat snapshot", e);
            notify(false);
            return false;
        }
    };
    const sceneIs = name => { const s = window.SceneManager && SceneManager._scene; return !!(s && window[name] && s instanceof window[name]); };
    const autoSaveFile = () => {
        const d = saveDir();
        return d && path ? path.join(d, "pmz-autosave.json") : null;
    };
    const canAutoSaveNow = () => !!(set.autosave && sceneIs("Scene_Map") && window.SceneManager && !SceneManager.isSceneChanging() &&
        window.$gameParty && !$gameParty.inBattle() && window.$gameMap && !$gameMap.isEventRunning() && window.$gamePlayer && !$gamePlayer.isTransferring());
    const doAutoSave = () => {
        if (!canAutoSaveNow() || !fs || !window.DataManager || !window.JsonEx) return false;
        try {
            const f = autoSaveFile();
            if (!f) return false;
            fs.mkdirSync(path.dirname(f), { recursive: true });
            if (window.$gameSystem && $gameSystem.onBeforeSave) $gameSystem.onBeforeSave();
            const payload = JsonEx.stringify({ time: Date.now(), contents: DataManager.makeSaveContents() });
            writeFileAtomic(f, payload, false);
            return true;
        } catch (e) { console.error("PocketMZ autosave", e); return false; }
    };
    const quitGame = () => {
        doAutoSave();
        try { nw.App.quit(); } catch (err) { window.close(); }
    };
// --- module: patches/src/menu/10-cheats-speed.js ---
    // Logic speed (1x/2x/3x/4x), safe dialogue fast-forward, battle/survival/explore/resource cheats.
    const SPEED_OPTS = [1, 2, 3, 4];
    const DMG_OPTS = [1, 2, 5, 10, 999999];
    const MULT_OPTS = [1, 2, 5, 10];
    const MOVE_OPTS = [0, 1, 2];

    const cheats = {
        godMode: false,
        infMp: false,
        dmgMult: 1,
        oneHit: false,
        expMult: 1,
        goldMult: 1,
        noclip: false,
        moveBoost: 0,
        noEncounter: false,
    };
    let msgMode = "off"; // runtime only ("off" | "auto" | "skip"), never persisted
    const MSG_MODE_ORDER = ["off", "auto", "skip"];
    const MSG_DELAY_OPTS = [800, 1500, 2500, 4000];
    const MSG_KEY_OPTS = ["r2", "l2", "select+r1", "select+r2", "select+l2", "off"];
    const normMsgKey = (v, fb) => MSG_KEY_OPTS.includes(v) ? v : fb;
    set.skipToggleKey = normMsgKey(set.skipToggleKey, "r2");
    set.autoToggleKey = normMsgKey(set.autoToggleKey, "l2");
    if (set.skipToggleKey !== "off" && set.skipToggleKey === set.autoToggleKey) {
        set.autoToggleKey = MSG_KEY_OPTS.find(k => k !== set.skipToggleKey && k !== "off") || "off";
    }
    let onMsgModeChange = null;
    const setMsgMode = m => {
        const next = (m === "auto" || m === "skip") ? m : "off";
        if (msgMode !== next) {
            msgMode = next;
            if (typeof onMsgModeChange === "function") {
                try { onMsgModeChange(msgMode); } catch (_) {}
            }
        }
        return msgMode;
    };
    const cycleMsgMode = () => {
        const idx = MSG_MODE_ORDER.indexOf(msgMode);
        return setMsgMode(MSG_MODE_ORDER[(idx + 1) % MSG_MODE_ORDER.length]);
    };
    const toggleSkipMode = withToast => {
        const next = setMsgMode(msgMode === "skip" ? "off" : "skip");
        if (withToast && typeof toast === "function") {
            toast(next === "skip" ? L.msgSwitchedSkip : L.msgSwitchedOff);
        }
        return next;
    };
    const toggleAutoMode = withToast => {
        const next = setMsgMode(msgMode === "auto" ? "off" : "auto");
        if (withToast && typeof toast === "function") {
            toast(next === "auto" ? L.msgSwitchedAuto : L.msgSwitchedOff);
        }
        return next;
    };
    Object.defineProperty(cheats, "fastForward", {
        enumerable: true,
        configurable: true,
        get() { return msgMode === "skip"; },
        set(v) { setMsgMode(v ? "skip" : "off"); },
    });
    const stripMessageCodes = raw => {
        if (!raw) return "";
        return String(raw)
            .replace(/\x1b[A-Za-z]+\[[^\]]*\]/g, "")
            .replace(/\x1b[\.\|\^\$\!\>\<\{\}\\]/g, "")
            .replace(/\\[A-Za-z]+\[[^\]]*\]/g, "")
            .replace(/\\[\.\|\^\$\!\>\<\{\}\\]/g, "")
            .replace(/\s+/g, "");
    };
    const isMenuOpenNow = () => !!(window.PMZ_MENU && typeof PMZ_MENU.state === "function" && PMZ_MENU.state().open);
    const isNonDialogSceneNow = () => {
        const s = window.SceneManager && SceneManager._scene;
        if (!s) return false;
        if (window.Scene_Name && s instanceof window.Scene_Name) return true;
        if (window.Scene_MenuBase && s instanceof window.Scene_MenuBase) return true;
        return false;
    };

    // Logic-only speed: multiplies update steps while keeping renderScene 1x per frame.
    if (window.SceneManager) {
        if (IS_MZ && typeof SceneManager.determineRepeatNumber === "function") {
            const _repeat = SceneManager.determineRepeatNumber;
            SceneManager.determineRepeatNumber = function() {
                const n = _repeat.apply(this, arguments);
                if (isMenuBlocking() || paused) return 0;
                if (!this._scene) return n;
                if (slow && (slowTick ^= 1)) return 0;
                const m = ff ? FF_SPEED : speed;
                return m > 1 && n > 0 ? n * m : n;
            };
            if (typeof SceneManager.updateScene === "function") {
                const _mzUpdateScene = SceneManager.updateScene;
                SceneManager.updateScene = function() {
                    if (isMenuBlocking() || paused || !this._scene) return;
                    return _mzUpdateScene.apply(this, arguments);
                };
            }
        } else if (typeof SceneManager.updateScene === "function") {
            const _updateScene = SceneManager.updateScene;
            SceneManager.updateScene = function() {
                if (isMenuBlocking() || paused || !this._scene) return;
                if (slow && (slowTick ^= 1)) return;
                const m = ff ? FF_SPEED : speed;
                const _in = window.Input;
                const _tin = window.TouchInput;
                const _origIT = (m > 1 && _in && typeof _in.isTriggered === "function") ? _in.isTriggered : null;
                const _origIR = (m > 1 && _in && typeof _in.isRepeated === "function") ? _in.isRepeated : null;
                const _origTIT = (m > 1 && _tin && typeof _tin.isTriggered === "function") ? _tin.isTriggered : null;
                const _origTIR = (m > 1 && _tin && typeof _tin.isRepeated === "function") ? _tin.isRepeated : null;
                const _origTIC = (m > 1 && _tin && typeof _tin.isCancelled === "function") ? _tin.isCancelled : null;
                const _origTIL = (m > 1 && _tin && typeof _tin.isReleased === "function") ? _tin.isReleased : null;
                const _origTIK = (m > 1 && _tin && typeof _tin.isClicked === "function") ? _tin.isClicked : null;
                try {
                    for (let i = 0; i < m; i++) {
                        if (isMenuBlocking() || paused || !this._scene) break;
                        if (i > 0 && typeof this.isSceneChanging === "function" && this.isSceneChanging()) break;
                        if (i === 1) {
                            if (_origIT) _in.isTriggered = () => false;
                            if (_origIR) _in.isRepeated = () => false;
                            if (_origTIT) _tin.isTriggered = () => false;
                            if (_origTIR) _tin.isRepeated = () => false;
                            if (_origTIC) _tin.isCancelled = () => false;
                            if (_origTIL) _tin.isReleased = () => false;
                            if (_origTIK) _tin.isClicked = () => false;
                        }
                        _updateScene.apply(this, arguments);
                    }
                } finally {
                    if (_origIT) _in.isTriggered = _origIT;
                    if (_origIR) _in.isRepeated = _origIR;
                    if (_origTIT) _tin.isTriggered = _origTIT;
                    if (_origTIR) _tin.isRepeated = _origTIR;
                    if (_origTIC) _tin.isCancelled = _origTIC;
                    if (_origTIL) _tin.isReleased = _origTIL;
                    if (_origTIK) _tin.isClicked = _origTIK;
                }
            };
            if (typeof SceneManager.updateInputData === "function") {
                const _updateInput = SceneManager.updateInputData;
                SceneManager.updateInputData = function() {
                    if (isMenuBlocking() || paused) return;
                    return _updateInput.apply(this, arguments);
                };
            }
        }
    }

    // Safe dialogue fast-forward: skips typewriter & advances normal messages, stops on interactive prompts.
    const isInteractivePromptActive = win => {
        if (win) {
            if (win._choiceWindow && win._choiceWindow.active) return true;
            if (win._numberWindow && win._numberWindow.active) return true;
            if (win._itemWindow && win._itemWindow.active) return true;
        }
        const sc = window.SceneManager && SceneManager._scene;
        const mw = sc && sc._messageWindow;
        if (mw) {
            if (mw._choiceWindow && mw._choiceWindow.active) return true;
            if (mw._numberWindow && mw._numberWindow.active) return true;
            if (mw._itemWindow && mw._itemWindow.active) return true;
        }
        if (window.$gameMessage) {
            if (typeof $gameMessage.isChoice === "function" && $gameMessage.isChoice()) return true;
            if (typeof $gameMessage.isNumberInput === "function" && $gameMessage.isNumberInput()) return true;
            if (typeof $gameMessage.isItemChoice === "function" && $gameMessage.isItemChoice()) return true;
        }
        return false;
    };
    if (window.Window_Message && Window_Message.prototype) {
        const WM = Window_Message.prototype;
        if (typeof WM.startMessage === "function" && !WM.startMessage._pmzMsgAssist) {
            const _startMessage = WM.startMessage;
            WM.startMessage = function() {
                const res = _startMessage.apply(this, arguments);
                let txt = "";
                try {
                    if (window.$gameMessage && typeof $gameMessage.allText === "function") txt = $gameMessage.allText();
                } catch (_) {}
                this._pmzCharCount = stripMessageCodes(txt).length;
                this._pmzAutoElapsedMs = 0;
                this._pmzAutoLastTs = 0;
                this._pmzSkipWaitFrames = 0;
                return res;
            };
            WM.startMessage._pmzMsgAssist = true;
        }
        if (typeof WM.updateShowFast === "function" && !WM.updateShowFast._pmzMsgAssist) {
            const _updateShowFast = WM.updateShowFast;
            WM.updateShowFast = function() {
                if (msgMode === "skip" && !isInteractivePromptActive(this) && !isMenuOpenNow() && !isNonDialogSceneNow()) {
                    this._showFast = true;
                    this._lineShowFast = true;
                    this._waitCount = 0;
                }
                return _updateShowFast.apply(this, arguments);
            };
            WM.updateShowFast._pmzMsgAssist = true;
        } else if (typeof WM.updateMessage === "function" && !WM.updateMessage._pmzMsgAssist) {
            const _updateMessage = WM.updateMessage;
            WM.updateMessage = function() {
                if (msgMode === "skip" && !isInteractivePromptActive(this) && !isMenuOpenNow() && !isNonDialogSceneNow()) {
                    this._showFast = true;
                    this._lineShowFast = true;
                    this._waitCount = 0;
                }
                return _updateMessage.apply(this, arguments);
            };
            WM.updateMessage._pmzMsgAssist = true;
        }
        if (typeof WM.updateWait === "function" && !WM.updateWait._pmzMsgAssist) {
            const _updateWait = WM.updateWait;
            WM.updateWait = function() {
                if (msgMode === "skip" && !isInteractivePromptActive(this) && !isMenuOpenNow() && !isNonDialogSceneNow()) {
                    this._waitCount = 0;
                    return false;
                }
                return _updateWait.apply(this, arguments);
            };
            WM.updateWait._pmzMsgAssist = true;
        }
        if (typeof WM.isTriggered === "function" && !WM.isTriggered._pmzMsgAssist) {
            const _isTriggered = WM.isTriggered;
            WM.isTriggered = function() {
                if (msgMode === "skip" && this.pause && !isInteractivePromptActive(this) && !isMenuOpenNow() && !isNonDialogSceneNow()) {
                    return true;
                }
                return _isTriggered.apply(this, arguments);
            };
            WM.isTriggered._pmzMsgAssist = true;
        }
        if (typeof WM.updateInput === "function" && !WM.updateInput._pmzMsgAssist) {
            const _updateInput = WM.updateInput;
            WM.updateInput = function() {
                if (msgMode === "skip" && window.Input && typeof Input.isTriggered === "function" && Input.isTriggered("cancel")) {
                    setMsgMode("off");
                    this._pmzSkipWaitFrames = 0;
                    return _updateInput.apply(this, arguments);
                }
                if (isMenuOpenNow() || isNonDialogSceneNow()) {
                    if (msgMode === "skip" && isMenuOpenNow()) setMsgMode("off");
                    if (msgMode === "auto") this._pmzAutoLastTs = 0;
                    this._pmzSkipWaitFrames = 0;
                    return _updateInput.apply(this, arguments);
                }
                if (isInteractivePromptActive(this)) {
                    this._pmzAutoElapsedMs = 0;
                    this._pmzAutoLastTs = 0;
                    this._pmzSkipWaitFrames = 0;
                    const isChoice = !!((window.$gameMessage && typeof $gameMessage.isChoice === "function" && $gameMessage.isChoice()) ||
                        (this._choiceWindow && this._choiceWindow.active) ||
                        (this._choiceListWindow && this._choiceListWindow.active));
                    if (msgMode === "skip" && set.skipStopOnChoice && isChoice) {
                        setMsgMode("off");
                        if (typeof toast === "function") toast(L.msgSkipStoppedChoice);
                    }
                    return _updateInput.apply(this, arguments);
                }
                const handled = _updateInput.apply(this, arguments);
                if (this.pause) {
                    if (msgMode === "skip") {
                        this._pmzSkipWaitFrames = (this._pmzSkipWaitFrames || 0) + 1;
                        if (this._pmzSkipWaitFrames >= 2) {
                            this._pmzSkipWaitFrames = 0;
                            this.pause = false;
                            if (!this._textState && typeof this.terminateMessage === "function") {
                                this.terminateMessage();
                            }
                            return true;
                        }
                    } else if (msgMode === "auto") {
                        const now = Date.now();
                        if (!Number.isFinite(this._pmzAutoLastTs) || this._pmzAutoLastTs <= 0) {
                            this._pmzAutoLastTs = now;
                        } else {
                            if (Number.isFinite(now) && now > this._pmzAutoLastTs) {
                                this._pmzAutoElapsedMs = (Number.isFinite(this._pmzAutoElapsedMs) ? this._pmzAutoElapsedMs : 0) + (now - this._pmzAutoLastTs);
                            }
                            this._pmzAutoLastTs = now;
                        }
                        const rawDelay = Number(set.autoMsgDelayMs);
                        const base = MSG_DELAY_OPTS.includes(rawDelay) ? rawDelay : 1500;
                        const charCount = Number.isFinite(this._pmzCharCount) && this._pmzCharCount > 0 ? this._pmzCharCount : 0;
                        const dyn = set.autoMsgDynamic ? (charCount * 35) : 0;
                        const target = Math.min(5000, Math.max(0, base + dyn));
                        if (Number.isFinite(this._pmzAutoElapsedMs) && this._pmzAutoElapsedMs >= target) {
                            this._pmzAutoElapsedMs = 0;
                            this._pmzAutoLastTs = 0;
                            this.pause = false;
                            if (!this._textState && typeof this.terminateMessage === "function") {
                                this.terminateMessage();
                            }
                            return true;
                        }
                    }
                    return handled;
                }
                this._pmzAutoElapsedMs = 0;
                this._pmzAutoLastTs = 0;
                this._pmzSkipWaitFrames = 0;
                return handled;
            };
            WM.updateInput._pmzMsgAssist = true;
        }
    }
    window.PMZ_MSG_ASSIST = {
        getMode: () => msgMode,
        setMode: setMsgMode,
        cycleMode: cycleMsgMode,
        toggleSkip: toggleSkipMode,
        toggleAuto: toggleAutoMode,
        stripMessageCodes,
        getConfig: () => ({
            autoMsgDelayMs: MSG_DELAY_OPTS.includes(Number(set.autoMsgDelayMs)) ? Number(set.autoMsgDelayMs) : 1500,
            autoMsgDynamic: !!set.autoMsgDynamic,
            skipStopOnChoice: !!set.skipStopOnChoice,
            skipToggleKey: normMsgKey(set.skipToggleKey, "r2"),
            autoToggleKey: normMsgKey(set.autoToggleKey, "l2"),
        }),
    };

    // Battle & survival hooks
    if (window.Game_Battler && Game_Battler.prototype) {
        const GB = Game_Battler.prototype;
        if (typeof GB.gainHp === "function") {
            const _gainHp = GB.gainHp;
            GB.gainHp = function(value) {
                if (cheats.godMode && this.isActor && this.isActor() && value < 0) value = 0;
                return _gainHp.call(this, value);
            };
        }
        if (typeof GB.addState === "function") {
            const _addState = GB.addState;
            GB.addState = function(stateId) {
                if (cheats.godMode && this.isActor && this.isActor() &&
                        typeof this.deathStateId === "function" && stateId === this.deathStateId()) {
                    return;
                }
                return _addState.apply(this, arguments);
            };
        }
        if (typeof GB.gainMp === "function") {
            const _gainMp = GB.gainMp;
            GB.gainMp = function(value) {
                if (cheats.infMp && this.isActor && this.isActor() && value < 0) value = 0;
                return _gainMp.call(this, value);
            };
        }
    }
    if (window.Game_BattlerBase && Game_BattlerBase.prototype && typeof Game_BattlerBase.prototype.paySkillCost === "function") {
        const _paySkillCost = Game_BattlerBase.prototype.paySkillCost;
        Game_BattlerBase.prototype.paySkillCost = function(skill) {
            if (cheats.infMp && this.isActor && this.isActor()) {
                const prevMp = this._mp;
                const r = _paySkillCost.apply(this, arguments);
                if (this._mp < prevMp) this._mp = prevMp;
                return r;
            }
            return _paySkillCost.apply(this, arguments);
        };
    }
    if (window.Game_Action && Game_Action.prototype && typeof Game_Action.prototype.executeDamage === "function") {
        const _executeDamage = Game_Action.prototype.executeDamage;
        Game_Action.prototype.executeDamage = function(target, value) {
            if (cheats.dmgMult !== 1 && value > 0 && this.subject && this.subject() &&
                    this.subject().isActor && this.subject().isActor() &&
                    target && target.isEnemy && target.isEnemy()) {
                value = cheats.dmgMult === 999999 ? Math.max(value, target.hp || 999999) : Math.round(value * cheats.dmgMult);
            }
            return _executeDamage.call(this, target, value);
        };
    }
    if (window.Game_Troop && Game_Troop.prototype) {
        if (typeof Game_Troop.prototype.expTotal === "function") {
            const _expTotal = Game_Troop.prototype.expTotal;
            Game_Troop.prototype.expTotal = function() {
                const r = _expTotal.apply(this, arguments);
                return cheats.expMult > 1 ? Math.round(r * cheats.expMult) : r;
            };
        }
        if (typeof Game_Troop.prototype.goldTotal === "function") {
            const _goldTotal = Game_Troop.prototype.goldTotal;
            Game_Troop.prototype.goldTotal = function() {
                const r = _goldTotal.apply(this, arguments);
                return cheats.goldMult > 1 ? Math.round(r * cheats.goldMult) : r;
            };
        }
    }

    // Exploration & anti-stuck hooks
    if (window.Game_Player && Game_Player.prototype) {
        const GP = Game_Player.prototype;
        if (typeof GP.isThrough === "function") {
            const _isThrough = GP.isThrough;
            GP.isThrough = function() {
                if (cheats.noclip) return true;
                return _isThrough.apply(this, arguments);
            };
        }
        if (typeof GP.realMoveSpeed === "function") {
            const _realMoveSpeed = GP.realMoveSpeed;
            GP.realMoveSpeed = function() {
                const base = _realMoveSpeed.apply(this, arguments);
                return cheats.moveBoost > 0 ? Math.min(6, base + cheats.moveBoost) : base;
            };
        }
        if (typeof GP.canEncounter === "function") {
            const _canEncounter = GP.canEncounter;
            GP.canEncounter = function() {
                if (cheats.noEncounter) return false;
                return _canEncounter.apply(this, arguments);
            };
        }
    }

    // Cheat actions
    const fullHeal = () => {
        if (!window.$gameParty || typeof $gameParty.members !== "function") { toast(L.cheatNoParty); return false; }
        for (const m of $gameParty.members()) {
            if (!m) continue;
            if (typeof m.recoverAll === "function") m.recoverAll();
            else {
                if (typeof m.clearStates === "function") m.clearStates();
                if (typeof m.setHp === "function") m.setHp(m.mhp);
                if (typeof m.setMp === "function") m.setMp(m.mmp);
            }
            if (typeof m.setTp === "function") m.setTp(typeof m.maxTp === "function" ? m.maxTp() : 100);
        }
        toast(L.cheatDone);
        return true;
    };
    const forceSave = () => {
        if (!sceneIs("Scene_Map") || (window.$gameParty && $gameParty.inBattle && $gameParty.inBattle()) || typeof window.Scene_Save === "undefined") {
            toast(L.cheatMapOnly);
            return false;
        }
        triggerPreCheatSnapshot();
        if (typeof hide === "function") hide();
        SceneManager.push(Scene_Save);
        return true;
    };
    const openDebug = () => {
        if (!window.$gameSwitches || !window.$gameVariables || typeof window.Scene_Debug === "undefined" || !window.SceneManager || !SceneManager._scene) {
            toast(L.cheatNoDebug);
            return false;
        }
        triggerPreCheatSnapshot();
        if (typeof hide === "function") hide();
        SceneManager.push(Scene_Debug);
        return true;
    };
    const GOLD_CAP = 999999999999;
    const formatComma = n => String(Math.max(0, Math.floor(Number(n) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const safePreCheat = () => { try { triggerPreCheatSnapshot(); } catch (e) {} };
    let pmzCustomMaxGold = 0;
    const ensureMaxGold = targetGold => {
        if (!(targetGold > 0) || !window.Game_Party || !Game_Party.prototype) return;
        const curCap = window.$gameParty && typeof $gameParty.maxGold === "function" ? ($gameParty.maxGold() || 0) : 0;
        if (targetGold <= curCap && targetGold <= pmzCustomMaxGold) return;
        pmzCustomMaxGold = Math.min(GOLD_CAP, Math.max(pmzCustomMaxGold, Math.floor(targetGold)));
        if (typeof Game_Party.prototype.maxGold === "function" && !Game_Party.prototype.maxGold._pmzMaxGold) {
            const _origMaxGold = Game_Party.prototype.maxGold;
            const wrapped = function() {
                const orig = _origMaxGold.apply(this, arguments);
                return Math.max(Number(orig) || 0, pmzCustomMaxGold);
            };
            wrapped._pmzMaxGold = true;
            Game_Party.prototype.maxGold = wrapped;
        }
    };
    const refreshSceneWindows = () => {
        try {
            const sc = window.SceneManager && SceneManager._scene;
            if (!sc) return;
            const seen = new Set();
            const tryRefresh = w => {
                if (!w || seen.has(w)) return;
                seen.add(w);
                if (typeof w.refresh === "function") { try { w.refresh(); } catch (e) {} }
            };
            for (const k of ["_goldWindow", "_statusWindow", "_itemWindow", "_commandWindow", "_helpWindow"]) {
                if (sc[k]) tryRefresh(sc[k]);
            }
            const wl = sc._windowLayer && sc._windowLayer.children;
            if (Array.isArray(wl)) wl.forEach(tryRefresh);
            if (Array.isArray(sc.children)) sc.children.forEach(tryRefresh);
        } catch (e) {}
    };
    const applyGoldTarget = (target, toastText) => {
        const clamped = Math.max(0, Math.min(GOLD_CAP, Math.floor(Number(target) || 0)));
        ensureMaxGold(clamped);
        const cur = typeof $gameParty.gold === "function" ? (Number($gameParty.gold()) || 0) : (Number($gameParty._gold) || 0);
        if (typeof $gameParty.gainGold === "function") {
            $gameParty.gainGold(clamped - cur);
        }
        const after = typeof $gameParty.gold === "function" ? (Number($gameParty.gold()) || 0) : (Number($gameParty._gold) || 0);
        if (after !== clamped && "$gameParty" in window && typeof $gameParty._gold === "number") {
            $gameParty._gold = clamped;
        }
        refreshSceneWindows();
        toast(toastText || L.cheatDone);
        return true;
    };
    const addGold = (amt, setMax) => {
        if (!window.$gameParty || (typeof $gameParty.gainGold !== "function" && typeof $gameParty._gold !== "number")) { toast(L.cheatNoParty); return false; }
        safePreCheat();
        const cur = typeof $gameParty.gold === "function" ? (Number($gameParty.gold()) || 0) : (Number($gameParty._gold) || 0);
        const target = setMax ? Math.max(cur, 999999) : cur + (Number(amt) || 0);
        const delta = Math.max(0, Math.min(GOLD_CAP, Math.floor(target)) - cur);
        return applyGoldTarget(target, amt > 0 && !setMax ? L.goldAdded(formatComma(delta)) : L.cheatDone);
    };
    const setGold = amt => {
        if (!window.$gameParty || (typeof $gameParty.gainGold !== "function" && typeof $gameParty._gold !== "number")) { toast(L.cheatNoParty); return false; }
        safePreCheat();
        const target = Math.max(0, Math.min(GOLD_CAP, Math.floor(Number(amt) || 0)));
        return applyGoldTarget(target, L.goldSet(formatComma(target)));
    };
    const getPartyMembers = () => {
        if (!window.$gameParty) return [];
        const m = typeof $gameParty.members === "function" ? $gameParty.members() : null;
        if (Array.isArray(m) && m.length) return m;
        const all = typeof $gameParty.allMembers === "function" ? $gameParty.allMembers() : null;
        return Array.isArray(all) ? all : [];
    };
    const addPartyLevel = delta => {
        const list = getPartyMembers();
        if (!list.length) { toast(L.cheatNoParty); return false; }
        safePreCheat();
        for (const a of list) {
            if (!a || typeof a.changeLevel !== "function") continue;
            const maxLv = typeof a.maxLevel === "function" ? (a.maxLevel() | 0) : 99;
            const nextLv = Math.max(1, Math.min(maxLv > 0 ? maxLv : 99, (a.level | 0) + delta));
            a.changeLevel(nextLv, false);
        }
        refreshSceneWindows();
        toast(L.cheatDone);
        return true;
    };
    const grantConsumables = qty => {
        if (!window.$gameParty || typeof $gameParty.gainItem !== "function" || !Array.isArray(window.$dataItems)) { toast(L.cheatNoParty); return 0; }
        safePreCheat();
        let n = 0;
        for (let i = 1; i < $dataItems.length; i++) {
            const it = $dataItems[i];
            if (!it || !it.name || !String(it.name).trim()) continue;
            if (it.itypeId !== undefined && it.itypeId !== 1) continue;
            $gameParty.gainItem(it, qty);
            n++;
        }
        refreshSceneWindows();
        toast(L.cheatDone);
        return n;
    };
    const grantEquips = qty => {
        if (!window.$gameParty || typeof $gameParty.gainItem !== "function") { toast(L.cheatNoParty); return 0; }
        safePreCheat();
        let n = 0;
        for (const list of [window.$dataWeapons, window.$dataArmors]) {
            if (!Array.isArray(list)) continue;
            for (let i = 1; i < list.length; i++) {
                const it = list[i];
                if (!it || !it.name || !String(it.name).trim()) continue;
                $gameParty.gainItem(it, qty);
                n++;
            }
        }
        refreshSceneWindows();
        toast(L.cheatDone);
        return n;
    };

    const refreshMapAndWindows = () => {
        try { if (window.$gameMap && typeof $gameMap.requestRefresh === "function") $gameMap.requestRefresh(); } catch (e) {}
        refreshSceneWindows();
    };
    const setVariable = (id, val) => {
        if (!window.$gameVariables || typeof $gameVariables.setValue !== "function") { toast(L.cheatNoDebug); return false; }
        safePreCheat();
        const next = Math.max(0, Math.min(GOLD_CAP, Math.floor(Number(val) || 0)));
        $gameVariables.setValue(id, next);
        refreshMapAndWindows();
        toast(L.cheatDone);
        return true;
    };
    const addVariable = (id, delta) => {
        if (!window.$gameVariables || typeof $gameVariables.value !== "function") { toast(L.cheatNoDebug); return false; }
        const cur = Number($gameVariables.value(id)) || 0;
        return setVariable(id, cur + (Number(delta) || 0));
    };
    const toggleSwitch = id => {
        if (!window.$gameSwitches || typeof $gameSwitches.setValue !== "function") { toast(L.cheatNoDebug); return false; }
        safePreCheat();
        const cur = typeof $gameSwitches.value === "function" ? !!$gameSwitches.value(id) : false;
        $gameSwitches.setValue(id, !cur);
        refreshMapAndWindows();
        toast(L.cheatDone);
        return true;
    };
    const setItemCount = (item, qty) => {
        if (!window.$gameParty || typeof $gameParty.gainItem !== "function" || !item) { toast(L.cheatNoParty); return false; }
        safePreCheat();
        const maxQty = typeof $gameParty.maxItems === "function" ? (Number($gameParty.maxItems(item)) || 9999) : 9999;
        const cap = Math.max(1, Math.min(999999, maxQty));
        const cur = typeof $gameParty.numItems === "function" ? (Number($gameParty.numItems(item)) || 0) : 0;
        const target = Math.max(0, Math.min(cap, Math.floor(Number(qty) || 0)));
        const diff = target - cur;
        if (diff !== 0) $gameParty.gainItem(item, diff, false);
        refreshMapAndWindows();
        toast(L.cheatDone);
        return true;
    };
    const addItemCount = (item, delta) => {
        if (!window.$gameParty || !item) { toast(L.cheatNoParty); return false; }
        const cur = typeof $gameParty.numItems === "function" ? (Number($gameParty.numItems(item)) || 0) : 0;
        return setItemCount(item, cur + (Number(delta) || 0));
    };
    const setActorLevel = (actor, lv) => {
        if (!actor || typeof actor.changeLevel !== "function") { toast(L.cheatNoParty); return false; }
        safePreCheat();
        const maxLv = typeof actor.maxLevel === "function" ? (actor.maxLevel() | 0) : 99;
        const next = Math.max(1, Math.min(maxLv > 0 ? maxLv : 99, Math.floor(Number(lv) || 1)));
        actor.changeLevel(next, false);
        refreshMapAndWindows();
        toast(L.cheatDone);
        return true;
    };
    const setActorParam = (actor, paramId, val) => {
        if (!actor || typeof actor.addParam !== "function") { toast(L.cheatNoParty); return false; }
        safePreCheat();
        const cur = typeof actor.param === "function" ? (Number(actor.param(paramId)) || 0) : 0;
        const target = Math.max(paramId <= 1 ? 1 : 0, Math.min(9999999, Math.floor(Number(val) || 0)));
        const diff = target - cur;
        if (diff !== 0) actor.addParam(paramId, diff);
        if (paramId === 0 && typeof actor.setHp === "function" && actor.hp > target) actor.setHp(target);
        if (paramId === 1 && typeof actor.setMp === "function" && actor.mp > target) actor.setMp(target);
        refreshMapAndWindows();
        toast(L.cheatDone);
        return true;
    };
    const addActorParam = (actor, paramId, delta) => {
        if (!actor) { toast(L.cheatNoParty); return false; }
        const cur = typeof actor.param === "function" ? (Number(actor.param(paramId)) || 0) : 0;
        return setActorParam(actor, paramId, cur + (Number(delta) || 0));
    };

    window.PMZ_CHEATS = {
        state: cheats,
        actions: {
            fullHeal, forceSave, openDebug, addGold, setGold, addPartyLevel, grantConsumables, grantEquips,
            setVariable, addVariable, toggleSwitch, setItemCount, addItemCount, setActorLevel, setActorParam, addActorParam,
            getPartyMembers, refreshMapAndWindows,
        },
        triggerPreCheatSnapshot,
        isPreCheatDone: () => preCheatSnapDone,
        setSpeed: v => { if (SPEED_OPTS.includes(v)) speed = v; },
        getSpeed: () => speed,
        _onPreCheat: null,
    };
// --- module: patches/src/menu/15-save-guard.js ---
    // Crash-safe atomic save writes & in-memory self-healing for empty/corrupt global save index.
    const atomicWriteSave = (filePath, data, encoding) => {
        if (!fs || !path) return false;
        const expectedNonEmpty = data !== null && data !== undefined &&
            ((typeof data === "string" && data.length > 0) || (typeof Buffer !== "undefined" && Buffer.isBuffer(data) && data.length > 0));
        if (typeof writeFileAtomic === "function") {
            const payload = (typeof Buffer !== "undefined" && Buffer.isBuffer(data)) ? data
                : (typeof Buffer !== "undefined" ? Buffer.from(String(data === null || data === undefined ? "" : data), encoding || "utf8") : String(data === null || data === undefined ? "" : data));
            writeFileAtomic(filePath, payload, false);
            if (expectedNonEmpty && typeof fs.statSync === "function") {
                const st = fs.statSync(filePath);
                if (!st || st.size === 0) {
                    throw new Error("PMZ_SAVE_GUARD: post-write verification failed (0-byte save): " + filePath);
                }
            }
            return true;
        }
        if (!expectedNonEmpty) {
            let hasNonEmpty = false;
            try {
                if (fs.existsSync(filePath) && fs.statSync(filePath).size > 0) hasNonEmpty = true;
            } catch (e) {}
            if (hasNonEmpty) {
                throw new Error("PMZ_SAVE_GUARD: refused to overwrite non-empty save with empty data: " + filePath);
            }
        }
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const tmp = filePath + ".pmz.tmp";
        let fd = null;
        try {
            if (typeof fs.openSync === "function" && typeof fs.writeSync === "function" && typeof fs.closeSync === "function") {
                const buf = (typeof Buffer !== "undefined" && Buffer.isBuffer(data)) ? data
                    : (typeof Buffer !== "undefined" ? Buffer.from(String(data), encoding || "utf8") : String(data));
                fd = fs.openSync(tmp, "w");
                if (typeof Buffer !== "undefined" && Buffer.isBuffer(buf)) {
                    let off = 0;
                    while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
                } else {
                    fs.writeSync(fd, buf);
                }
                if (typeof fs.fsyncSync === "function") fs.fsyncSync(fd);
                fs.closeSync(fd);
                fd = null;
            } else {
                fs.writeFileSync(tmp, data, encoding || "utf8");
            }
            fs.renameSync(tmp, filePath);
            if (typeof fsyncDirSafe === "function") {
                fsyncDirSafe(dir);
            } else if (typeof fs.openSync === "function" && typeof fs.fsyncSync === "function" && typeof fs.closeSync === "function") {
                let dfd = null;
                try {
                    dfd = fs.openSync(dir, "r");
                    fs.fsyncSync(dfd);
                } catch (_) {
                } finally {
                    if (dfd !== null) { try { fs.closeSync(dfd); } catch (_) {} }
                }
            }
            if (expectedNonEmpty && typeof fs.statSync === "function") {
                const st = fs.statSync(filePath);
                if (!st || st.size === 0) {
                    throw new Error("PMZ_SAVE_GUARD: post-write verification failed (0-byte save): " + filePath);
                }
            }
            return true;
        } catch (err) {
            if (fd !== null) { try { fs.closeSync(fd); } catch (e) {} }
            try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) {}
            throw err;
        }
    };

    const healOrphanedMzBackups = () => {
        if (!fs || !path) return 0;
        const dir = saveDir();
        if (!dir || !fs.existsSync(dir)) return 0;
        let entries;
        try { entries = fs.readdirSync(dir); } catch (_) { return 0; }
        let healed = 0;
        for (const fn of entries) {
            const m = /^(.+\.rmmzsave)_$/i.exec(fn);
            if (!m) continue;
            const bakPath = path.join(dir, fn);
            const livePath = path.join(dir, m[1]);
            try {
                const bakSt = fs.statSync(bakPath);
                if (!bakSt || !bakSt.isFile() || !(bakSt.size > 0)) continue;
                let liveOk = false;
                if (fs.existsSync(livePath)) {
                    const liveSt = fs.statSync(livePath);
                    if (liveSt && liveSt.isFile() && liveSt.size > 0) liveOk = true;
                }
                if (!liveOk) {
                    fs.renameSync(bakPath, livePath);
                    fsyncDirSafe(dir);
                    healed++;
                }
            } catch (_) {}
        }
        return healed;
    };
    if (IS_MZ) healOrphanedMzBackups();

    if (fs && path && window.StorageManager) {
        const S = StorageManager;
        if (!IS_MZ) {
            if (typeof S.saveToLocalFile === "function" && !S.saveToLocalFile._pmzAtomic && typeof S.localFilePath === "function") {
                const _origSaveLocal = S.saveToLocalFile;
                S.saveToLocalFile = function(savefileId, json) {
                    if (typeof S.isLocalMode === "function" && !S.isLocalMode()) {
                        return _origSaveLocal.apply(this, arguments);
                    }
                    if (!window.LZString || typeof LZString.compressToBase64 !== "function") {
                        return _origSaveLocal.apply(this, arguments);
                    }
                    const compressed = LZString.compressToBase64(json);
                    return atomicWriteSave(this.localFilePath(savefileId), compressed, "utf8");
                };
                S.saveToLocalFile._pmzAtomic = true;
            }
            const wrapMvBackupNoop = (name, retVal) => {
                const orig = S[name];
                if (typeof orig === "function" && orig._pmzSafe) return;
                S[name] = function() {
                    if (typeof S.isLocalMode === "function" && S.isLocalMode()) return retVal;
                    return typeof orig === "function" ? orig.apply(this, arguments) : retVal;
                };
                S[name]._pmzSafe = true;
            };
            wrapMvBackupNoop("backup", undefined);
            wrapMvBackupNoop("cleanBackup", undefined);
            wrapMvBackupNoop("restoreBackup", undefined);
            wrapMvBackupNoop("backupExists", false);
        }
        if (IS_MZ && typeof S.fsWriteFile === "function" && !S.fsWriteFile._pmzAtomic) {
            S.fsWriteFile = function(filePath, data) {
                return atomicWriteSave(filePath, data, "utf8");
            };
            S.fsWriteFile._pmzAtomic = true;
        }
        if (IS_MZ && typeof S.saveToLocalFile === "function" && !S.saveToLocalFile._pmzAtomic && typeof S.filePath === "function") {
            S.saveToLocalFile = function(saveName, zip) {
                const filePath = this.filePath(saveName);
                return new Promise((resolve, reject) => {
                    try {
                        atomicWriteSave(filePath, zip, "utf8");
                        resolve();
                    } catch (e) {
                        reject(e);
                    }
                });
            };
            S.saveToLocalFile._pmzAtomic = true;
        }
    }

    if (!IS_MZ && window.DataManager && typeof DataManager.saveGame === "function" &&
        typeof DataManager.saveGameWithoutRescue === "function" && !DataManager.saveGame._pmzSafe) {
        const _origSaveGame = DataManager.saveGame;
        DataManager.saveGame = function(savefileId) {
            if (window.StorageManager && typeof StorageManager.isLocalMode === "function" && StorageManager.isLocalMode()) {
                try {
                    return this.saveGameWithoutRescue(savefileId);
                } catch (e) {
                    console.error(e);
                    return false;
                }
            }
            return _origSaveGame.apply(this, arguments);
        };
        DataManager.saveGame._pmzSafe = true;
    }

    const formatPlaytime = frames => {
        const n = Number(frames);
        if (!Number.isFinite(n) || n < 0) return "00:00:00";
        const totalSec = Math.floor(n / 60);
        const hh = Math.floor(totalSec / 3600);
        const mm = Math.floor((totalSec % 3600) / 60);
        const ss = totalSec % 60;
        const p = v => String(v).padStart(2, "0");
        return p(hh) + ":" + p(mm) + ":" + p(ss);
    };
    const validateSaveFile = filePath => {
        if (!fs) return { ok: false, reason: "no-fs" };
        let raw;
        try {
            raw = fs.readFileSync(filePath, "utf8");
        } catch (e) {
            return { ok: false, reason: "read-error" };
        }
        if (!raw || raw.length === 0) return { ok: false, reason: "empty" };
        let text = null;
        try {
            if (!IS_MZ) {
                if (window.LZString && typeof window.LZString.decompressFromBase64 === "function") {
                    text = window.LZString.decompressFromBase64(raw);
                } else {
                    text = raw;
                }
            } else {
                if (window.pako && typeof window.pako.inflate === "function") {
                    text = window.pako.inflate(raw, { to: "string" });
                } else {
                    const zlib = window.require ? require("zlib") : (typeof require === "function" ? require("zlib") : null);
                    if (zlib && typeof zlib.inflateSync === "function") {
                        text = zlib.inflateSync(Buffer.from(raw, "latin1")).toString("utf8");
                    }
                }
            }
        } catch (e) {
            return { ok: false, reason: "corrupt" };
        }
        if (!text || typeof text !== "string" || text.length === 0) {
            return { ok: false, reason: "corrupt" };
        }
        let obj;
        try {
            obj = JSON.parse(text);
        } catch (e) {
            return { ok: false, reason: "corrupt" };
        }
        if (!obj || typeof obj !== "object" || Array.isArray(obj) || !obj.system || !obj.party || !obj.player) {
            return { ok: false, reason: "invalid-structure" };
        }
        return { ok: true, data: obj, playtime: formatPlaytime(obj.system._framesOnSave) };
    };

    const isEmptyGlobalInfo = info => !Array.isArray(info) || info.every(x => !x);
    const rebuildGlobalInfoFromDisk = globalId => {
        if (!fs || !path) return null;
        const dir = saveDir();
        if (!dir || !fs.existsSync(dir)) return null;
        let entries;
        try { entries = fs.readdirSync(dir); } catch (e) { return null; }
        const re = IS_MZ ? /^file(\d+)\.rmmzsave$/i : /^file(\d+)\.rpgsave$/i;
        const out = [null];
        let count = 0;
        const minId = IS_MZ ? 0 : 1;
        const title = (window.$dataSystem && $dataSystem.gameTitle) ? String($dataSystem.gameTitle) : "";
        const gid = globalId !== undefined ? globalId : (window.DataManager ? DataManager._globalId : "RPGMV");
        for (const fn of entries) {
            const m = re.exec(fn);
            if (!m) continue;
            const id = parseInt(m[1], 10);
            if (!isFinite(id) || id < minId) continue;
            const full = path.join(dir, fn);
            let st;
            try { st = fs.statSync(full); } catch (e) { continue; }
            if (!st || !st.isFile() || !(st.size > 0)) continue;
            const check = validateSaveFile(full);
            if (!check.ok) continue;
            const ts = st.mtimeMs ? Math.floor(st.mtimeMs) : (st.mtime && st.mtime.getTime ? st.mtime.getTime() : 0);
            out[id] = {
                globalId: gid,
                title,
                characters: [],
                faces: [],
                playtime: check.playtime || "00:00:00",
                timestamp: ts,
            };
            count++;
        }
        return count > 0 ? out : null;
    };

    if (window.DataManager && typeof DataManager.extractSaveContents === "function" && !DataManager.extractSaveContents._pmzGuard) {
        const _extractSaveContents = DataManager.extractSaveContents;
        DataManager.extractSaveContents = function(contents) {
            if (!contents || typeof contents !== "object" || !contents.system || !contents.party ||
                !contents.player || !contents.switches || !contents.variables) {
                throw new Error("PMZ_SAVE_GUARD: save file is corrupt or cross-linked");
            }
            return _extractSaveContents.apply(this, arguments);
        };
        DataManager.extractSaveContents._pmzGuard = true;
    }

    if (window.DataManager && typeof DataManager.loadGlobalInfo === "function") {
        const _loadGlobalInfo = DataManager.loadGlobalInfo;
        if (IS_MZ) {
            DataManager.loadGlobalInfo = function() {
                const self = this;
                let r;
                try { r = _loadGlobalInfo.apply(this, arguments); } catch (e) { r = Promise.reject(e); }
                if (r && typeof r.then === "function") {
                    return r.then(val => {
                        if (isEmptyGlobalInfo(self._globalInfo)) {
                            const healed = rebuildGlobalInfoFromDisk(self._globalId);
                            if (healed) { self._globalInfo = healed; return healed; }
                        }
                        return val;
                    }, () => {
                        if (isEmptyGlobalInfo(self._globalInfo)) {
                            const healed = rebuildGlobalInfoFromDisk(self._globalId);
                            if (healed) { self._globalInfo = healed; return healed; }
                        }
                        self._globalInfo = self._globalInfo || [];
                        return self._globalInfo;
                    });
                }
                if (isEmptyGlobalInfo(this._globalInfo)) {
                    const healed = rebuildGlobalInfoFromDisk(this._globalId);
                    if (healed) this._globalInfo = healed;
                }
                return r;
            };
        } else {
            DataManager.loadGlobalInfo = function() {
                let info = null;
                try { info = _loadGlobalInfo.apply(this, arguments); } catch (e) { info = null; }
                if (isEmptyGlobalInfo(info)) {
                    const healed = rebuildGlobalInfoFromDisk(this._globalId);
                    if (healed) {
                        this._globalInfo = healed;
                        return healed;
                    }
                }
                return info;
            };
        }
    }

    window.PMZ_SAVE_GUARD = { atomicWriteSave, rebuildGlobalInfoFromDisk, validateSaveFile, healOrphanedMzBackups };
    const GP_ORDER = ["back", "start", "a", "b", "x", "y", "l1", "r1", "l2", "r2", "l3", "r3", "up", "down", "left", "right",
        "left_analog_up", "left_analog_down", "left_analog_left", "left_analog_right",
        "right_analog_up", "right_analog_down", "right_analog_left", "right_analog_right"];
    const GP_DEFAULT = { back: "shift", start: "esc", a: "enter", b: "esc", x: "d", y: "shift", l1: "pageup", r1: "pagedown",
        l2: "s", r2: "a", l3: "mouse_right", r3: "mouse_left", up: "up", down: "down", left: "left", right: "right",
        left_analog_up: "up", left_analog_down: "down", left_analog_left: "left", left_analog_right: "right" };
    const DIRS = ["up", "down", "left", "right"];
    const EDIT = ["a", "b", "x", "y", "l1", "r1", "l2", "r2", "l3", "r3", "back", "start"];   // back = Select
    const BTN_LABEL = { back: "Select", start: "Start" };
    const KEY_CHOICES = ["enter", "esc", "shift", "pageup", "pagedown", "ctrl", "tab", "space", "q", "w", "e", "h", "a", "s", "d", "z", "x", "c", "1", "2", "3", "4", "f5", "mouse_left", "mouse_right", "nothing"];
    const KEY_NAME = { enter: "Enter", esc: "Esc", shift: "Shift", pageup: "PageUp", pagedown: "PageDown", space: "Space",
        tab: "Tab", ctrl: "Ctrl", f5: "F5", mouse_left: "", mouse_right: "", nothing: "" };
    const keyLabel = v => {
        const name = v in KEY_NAME ? KEY_NAME[v] : v.length === 1 ? v.toUpperCase() : v;
        const meaning = L.km[v];
        return name && meaning ? name + " (" + meaning + ")" : (name || meaning || v);
    };
    // value of a key in the browser's KeyboardEvent.key (lower case)
    const DOM_KEY = { enter: "enter", esc: "escape", shift: "shift", pageup: "pageup", pagedown: "pagedown", space: " ", tab: "tab", ctrl: "control", f5: "f5" };
    const domKey = v => DOM_KEY[v] || v;

    const TOUCH_SENS_OPTS = [0.6, 0.8, 1.0, 1.2, 1.5, 2.0];
    const STICK_DZ_OPTS = [0.15, 0.25, 0.35];
    const CURSOR_SPD_OPTS = [0.6, 0.8, 1.0, 1.2, 1.5, 2.0];
    const gmap = Object.assign({}, GP_DEFAULT, { stick: "mouse", mouseSpeed: "normal" });
    const parseGptk = text => {
        const m = {};
        for (const line of String(text).split(/\r?\n/)) {
            if (/^\s*[#;]/.test(line)) continue;
            const r = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
            if (r) m[r[1].toLowerCase()] = r[2].toLowerCase();
        }
        const noKey = v => v === '\\"' || v === '"' || v === "" || v === "nothing";
        for (const id of EDIT) if (id in m) gmap[id] = noKey(m[id]) ? "nothing" : m[id];
        const s = m.right_analog_up;
        if (s !== undefined) gmap.stick = s.startsWith("mouse_movement") ? "mouse" : noKey(s) ? "none" : DIRS.includes(s) ? "arrows" : "mouse";
        const ds = parseFloat(m.deadzone_scale);
        if (isFinite(ds) && ds > 0) gmap.mouseSpeed = ds <= 4.5 ? "slow" : ds >= 8 ? "fast" : "normal";
    };
    const loadGptk = () => { try { if (GPTK && fs.existsSync(GPTK)) parseGptk(fs.readFileSync(GPTK, "utf8")); } catch (e) {} };
    const applyKeyMapToGmap = () => {
        if (!set.keyMap || typeof set.keyMap !== "object") return;
        for (const id of EDIT) {
            if (Object.prototype.hasOwnProperty.call(set.keyMap, id) && typeof set.keyMap[id] === "string") {
                gmap[id] = set.keyMap[id];
            }
        }
    };
    const syncInputCfg = () => {
        if (typeof globalThis.__pmzApplyInputConfig === "function") {
            try {
                globalThis.__pmzApplyInputConfig({
                    keyMap: set.keyMap || {},
                    touchSensitivity: Number(set.touchSensitivity) || 1.0,
                    stickDeadzone: Number(set.stickDeadzone) || 0.25,
                    cursorSpeed: Number(set.cursorSpeed) || 1.0,
                });
            } catch (_) {}
        }
    };
    const MOUSE_SPEED_CFG = { slow: [4, 8192], normal: [6, 5400], fast: [9, 3600] };
    const serializeGptk = () => {
        const out = [];
        for (const name of GP_ORDER) {
            let v;
            if (name.startsWith("right_analog_")) {
                const d = name.slice(13);
                v = gmap.stick === "none" ? "nothing" : gmap.stick === "arrows" ? d : "mouse_movement_" + d;
            } else v = EDIT.includes(name) ? gmap[name] : GP_DEFAULT[name];
            out.push(name + " = " + (v === "nothing" ? '\\"' : v));
        }
        const sp = MOUSE_SPEED_CFG[gmap.mouseSpeed] || MOUSE_SPEED_CFG.normal;
        out.push("deadzone_mode = scaled_radial", "deadzone = 7200", "deadzone_scale = " + sp[0], "mouse_scale = " + sp[1]);
        return out.join("\n") + "\n";
    };
    const writeGptk = () => {
        if (!GPTK || !fs || !path) return;
        try { writeFileAtomic(GPTK, serializeGptk(), false); } catch (e) {}
    };
    loadGptk();
    applyKeyMapToGmap();
    syncInputCfg();
    const resolveMsgConflictForBtn = (id, val) => {
        if (id !== "l2" && id !== "r2") return;
        if (!val || val === "nothing" || val === GP_DEFAULT[id]) return;
        const alt = id === "l2" ? "select+l2" : "select+r2";
        const btnLbl = id.toUpperCase();
        if (set.autoToggleKey === id) {
            set.autoToggleKey = (set.skipToggleKey !== alt) ? alt : "off";
            save("autoToggleKey");
            toast(L.kmConflictMigrated(btnLbl, msgKeyLabel(set.autoToggleKey)));
        } else if (set.skipToggleKey === id) {
            set.skipToggleKey = (set.autoToggleKey !== alt) ? alt : "off";
            save("skipToggleKey");
            toast(L.kmConflictMigrated(btnLbl, msgKeyLabel(set.skipToggleKey)));
        }
    };
    const setButtonMapping = (id, val) => {
        gmap[id] = val;
        if (!set.keyMap || typeof set.keyMap !== "object") set.keyMap = {};
        if (val === GP_DEFAULT[id]) delete set.keyMap[id];
        else set.keyMap[id] = val;
        save("keyMap");
        resolveMsgConflictForBtn(id, val);
        writeGptk();
        syncInputCfg();
    };
    const resetGptk = () => {
        Object.assign(gmap, GP_DEFAULT, { stick: "mouse", mouseSpeed: "normal" });
        set.keyMap = {};
        set.touchSensitivity = 1.0;
        set.stickDeadzone = 0.25;
        set.cursorSpeed = 1.0;
        save("keyMap");
        save("touchSensitivity");
        save("stickDeadzone");
        save("cursorSpeed");
        try { if (GPTK && fs.existsSync(GPTK)) fs.unlinkSync(GPTK); } catch (e) {}
        syncInputCfg();
    };
    const isJpPreset = () => !!(set.keyMap && set.keyMap.a === "esc" && set.keyMap.b === "enter");
    const toggleKmPreset = () => {
        if (!set.keyMap || typeof set.keyMap !== "object") set.keyMap = {};
        if (isJpPreset()) {
            delete set.keyMap.a;
            delete set.keyMap.b;
            gmap.a = GP_DEFAULT.a;
            gmap.b = GP_DEFAULT.b;
        } else {
            set.keyMap.a = "esc";
            set.keyMap.b = "enter";
            gmap.a = "esc";
            gmap.b = "enter";
        }
        save("keyMap");
        writeGptk();
        syncInputCfg();
    };
    const cycleKey = (id, d) => {
        const opts = KEY_CHOICES;
        const i = opts.indexOf(gmap[id]);
        const next = opts[i < 0 ? (d > 0 ? 0 : opts.length - 1) : (i + d + opts.length) % opts.length];
        setButtonMapping(id, next);
    };
    const cycleStick = d => {
        const o = ["mouse", "arrows", "none"];
        gmap.stick = o[(o.indexOf(gmap.stick) + d + 3) % 3];
        writeGptk();
    };
    const cycleMouseSpeed = d => {
        const o = ["slow", "normal", "fast"];
        gmap.mouseSpeed = o[(o.indexOf(gmap.mouseSpeed) + d + 3) % 3];
        writeGptk();
    };

    // pages: main | cheats | numpad | vars | switches | items | favs | actors | actorParams | backups | backupDetail | msgAssist | keymap | keymapPick | askQuit | askRestore | askDelete | askReset | msg | prebuild
    let layer = null, sel = 0, page = "main", askYes = false, bsel = 0, bpage = 0, bdsel = 0, msel = 0, ksel = 0, kmpage = 0, pickBtnId = "a", kpsel = 0, kppage = 0, csel = 0, cheatTab = 0, backups = [], pick = null, message = "";
    const msgModeLabel = () => msgMode === "auto" ? L.msgAuto : msgMode === "skip" ? L.msgSkip : L.msgOff;
    const msgDelayLabel = () => {
        const d = MSG_DELAY_OPTS.includes(Number(set.autoMsgDelayMs)) ? Number(set.autoMsgDelayMs) : 1500;
        return (L.autoMsgDelayLabels && L.autoMsgDelayLabels[d]) || (d + "ms");
    };
    const msgKeyLabel = v => {
        if (v === "off") return L.off;
        if (v === "select+r1") return "Select+R1";
        if (v === "select+r2") return "Select+R2";
        if (v === "select+l2") return "Select+L2";
        if (v === "l2") return "L2";
        return "R2";
    };
    const cycleMsgKey = (cur, other, d) => {
        const len = MSG_KEY_OPTS.length;
        let idx = MSG_KEY_OPTS.indexOf(cur);
        if (idx < 0) idx = 0;
        for (let step = 0; step < len; step++) {
            idx = (idx + (d || 1) + len) % len;
            const cand = MSG_KEY_OPTS[idx];
            if (cand === "off" || cand !== other) return cand;
        }
        return "off";
    };
    const msgAssistItems = () => [
        { k: "msgMode", label: L.msgMode, v: msgModeLabel() },
        { k: "autoMsgDelay", label: L.autoMsgDelay, v: msgDelayLabel() },
        { k: "autoMsgDynamic", label: L.autoMsgDynamic, v: set.autoMsgDynamic ? L.on : L.off },
        { k: "skipStopOnChoice", label: L.skipStopOnChoice, v: set.skipStopOnChoice ? L.on : L.off },
        { k: "skipToggleKey", label: L.skipToggleKey, v: msgKeyLabel(set.skipToggleKey) },
        { k: "autoToggleKey", label: L.autoToggleKey, v: msgKeyLabel(set.autoToggleKey) },
    ];
    let msgBadge = null;
    const syncMsgBadge = () => {
        const showBadge = (msgMode === "auto" || msgMode === "skip") && !open;
        if (!showBadge) {
            if (msgBadge) { msgBadge.hidden = true; msgBadge.textContent = ""; }
            return;
        }
        if (!msgBadge && document && document.body) {
            msgBadge = document.createElement("div");
            msgBadge.id = "pmzMsgBadge";
            msgBadge.style.cssText = "position:fixed;right:8px;top:8px;z-index:35;padding:2px 8px;font:bold 12px monospace,sans-serif;color:#fff;background:rgba(0,0,0,0.55);border-radius:4px;pointer-events:none";
            document.body.appendChild(msgBadge);
        }
        if (msgBadge) {
            msgBadge.textContent = msgMode === "auto" ? "[AUTO]" : "[SKIP]";
            msgBadge.hidden = false;
        }
    };
    onMsgModeChange = () => { syncMsgBadge(); };
    let r1Held = false, numStr = "", numCur = 0, numCfg = null;
    let esel = 0, epage = 0, varFilter = "common", swFilter = "all", itemCat = 0, selActorIdx = 0, actorBackPage = "actors";
    const PAGE_SIZE = 8;
    const COMMON_VAR_RE = /金|円|所持|マネー|money|gold|coin|point|pt|好感|親愛|信頼|愛|体力|スタミナ|hp|mp|lv|exp|経験/i;

    const getGameKey = () => {
        const dir = APPDIR ? (path ? path.basename(APPDIR) : String(APPDIR).split(/[\\/]/).filter(Boolean).pop() || "") : (penv.POCKETMZ_GAME_DIR || "");
        const title = (window.$dataSystem && $dataSystem.gameTitle) ? String($dataSystem.gameTitle) : "";
        const raw = dir + "|" + title;
        if (!raw || raw === "|") return "default";
        let h = 2166136261;
        for (let i = 0; i < raw.length; i++) { h ^= raw.charCodeAt(i); h = Math.imul(h, 16777619); }
        return (dir || "game") + "#" + (h >>> 0).toString(36);
    };
    const getGameFavs = () => {
        if (!set.favorites || typeof set.favorites !== "object" || Array.isArray(set.favorites)) set.favorites = {};
        const gk = getGameKey();
        if (!Array.isArray(set.favorites[gk])) set.favorites[gk] = [];
        return set.favorites[gk];
    };
    const saveFavs = () => { save("favorites"); };
    const favEntryKey = f => {
        if (!f) return "";
        if (f.type === "var") return "v:" + f.id;
        if (f.type === "sw") return "s:" + f.id;
        if (f.type === "item") return "i:" + (f.cat | 0) + ":" + f.id;
        if (f.type === "actor") return "a:" + f.id;
        if (f.type === "page") return "p:" + f.editor + ":" + (f.cat | 0) + ":" + (f.view || "") + ":" + (f.page | 0);
        return "";
    };
    const isFaved = f => {
        const fk = favEntryKey(f);
        return !!fk && getGameFavs().some(x => favEntryKey(x) === fk);
    };
    const toggleFavObj = f => {
        const fk = favEntryKey(f);
        if (!fk) return false;
        const arr = getGameFavs();
        const idx = arr.findIndex(x => favEntryKey(x) === fk);
        if (idx >= 0) {
            arr.splice(idx, 1);
            saveFavs();
            toast(L.favRemoved);
            return false;
        }
        arr.push(f);
        saveFavs();
        toast(L.favAdded);
        return true;
    };

    const isPagePrevKey = k => k === "PageUp" || (gmap.l1 && gmap.l1 !== "nothing" && String(k).toLowerCase() === domKey(gmap.l1));
    const isPageNextKey = k => k === "PageDown" || (gmap.r1 && gmap.r1 !== "nothing" && String(k).toLowerCase() === domKey(gmap.r1));
    const isXKey = k => String(k).toLowerCase() === "x" || (gmap.x && gmap.x !== "nothing" && String(k).toLowerCase() === domKey(gmap.x));
    const isYKey = k => String(k).toLowerCase() === "y" || (gmap.y && gmap.y !== "nothing" && String(k).toLowerCase() === domKey(gmap.y));

    let pageRepTimer = null, pageRepInterval = null, pageRepFastTimer = null, pageRepDir = 0, pageRepKey = "";
    const stopPageRepeat = () => {
        if (pageRepTimer) { clearTimeout(pageRepTimer); pageRepTimer = null; }
        if (pageRepInterval) { clearInterval(pageRepInterval); pageRepInterval = null; }
        if (pageRepFastTimer) { clearTimeout(pageRepFastTimer); pageRepFastTimer = null; }
        pageRepDir = 0; pageRepKey = "";
    };
    const NUM_KEYS = () => [
        { k: "1", t: "1" }, { k: "2", t: "2" }, { k: "3", t: "3" }, { k: "4", t: "4" }, { k: "5", t: "5" }, { k: "x10k", t: L.num10k, act: true },
        { k: "6", t: "6" }, { k: "7", t: "7" }, { k: "8", t: "8" }, { k: "9", t: "9" }, { k: "0", t: "0" }, { k: "00", t: "00" },
        { k: "x100m", t: L.num100m, act: true }, { k: "back", t: L.numBack, act: true }, { k: "clear", t: L.numClear, act: true },
        { k: "add", t: L.numAdd, act: true }, { k: "set", t: L.numSet, act: true }, { k: "cancel", t: L.numCancel, act: true },
    ];
    const numMax = () => (numCfg && numCfg.maxVal > 0) ? numCfg.maxVal : GOLD_CAP;
    const numValue = () => {
        if (!numStr) return 0;
        const n = Number(numStr);
        const cap = numMax();
        return isFinite(n) ? Math.min(cap, Math.max(0, Math.floor(n))) : cap;
    };
    const openNumpad = cfg => {
        stopPageRepeat();
        numCfg = cfg || null;
        numStr = "";
        numCur = 0;
        page = "numpad";
    };
    const numPress = k => {
        const back = (numCfg && numCfg.backPage) || "cheats";
        const cap = numMax();
        if (k === "cancel") { page = back; return; }
        if (k === "clear") { numStr = ""; return; }
        if (k === "back") { numStr = numStr.slice(0, -1); return; }
        if (k === "add") {
            const v = numValue();
            if (numCfg && typeof numCfg.onAdd === "function") numCfg.onAdd(v);
            else addGold(v);
            page = back;
            return;
        }
        if (k === "set") {
            const v = numValue();
            if (numCfg && typeof numCfg.onSet === "function") numCfg.onSet(v);
            else setGold(v);
            page = back;
            return;
        }
        if (k === "x10k" || k === "x100m") {
            const mul = k === "x10k" ? 10000 : 100000000;
            const cur = numValue();
            const next = Math.min(cap, (cur > 0 ? cur : 1) * mul);
            numStr = String(next);
            return;
        }
        const cand = (numStr === "0" ? "" : numStr) + k;
        if (cand.length <= 12) {
            const n = Number(cand);
            numStr = n > cap ? String(cap) : cand.replace(/^0+(?=\d)/, "");
        }
    };
    const items = () => [
        { k: "resume", label: L.resume },
        ...(set.showCheats ? [{ k: "cheats", label: L.cheats }] : []),
        { k: "fps", label: L.fps, v: (ConfigManager.gkdFrameRate === 60 ? 60 : 30) + " fps" },
        { k: "speed", label: L.speed, v: "×" + speed },
        { k: "showFps", label: L.showFps, v: set.showFps ? L.on : L.off },
        { k: "volume", label: L.volume, v: set.volume + "%" },
        { k: "runtime", label: L.runtime, v: rtName(rtEff()) },
        { k: "scale", label: L.scale, v: set.renderScale === "native" ? L.scaleNative : set.renderScale === "0.75" ? L.scale75 : L.scaleScreen },
        { k: "dispMode", label: L.dispMode, v: dispLabel(set.displayMode) },
        { k: "smooth", label: L.smooth, v: smoothEff() ? L.on : L.off },
        { k: "shader", label: L.shader, v: shaderLabel(set.shader) },
        { k: "compatMode", label: L.compatMode + L.next, v: set.compatMode ? L.on : L.off },
        { k: "autosave", label: L.autosave, v: set.autosave ? L.on : L.off },
        { k: "stopES", label: L.stopEs + L.next, v: set.stopES ? L.on : L.off },
        ...(globalThis.__pmzVmouse ? [{ k: "vmouse", label: L.vmouse, v: globalThis.__pmzVmouse.get() ? L.on : L.off }] : []),
        { k: "showCheats", label: L.showCheats, v: set.showCheats ? L.on : L.off },
        ...(IS_DS ? [
            { k: "dsQuickBar", label: L.dsQuickBar, v: set.dsQuickBar ? L.on : L.off },
            { k: "dsLiveSplit", label: L.dsLiveSplit, v: set.dsLiveSplit ? L.on : L.off },
        ] : []),
        { k: "keymap", label: L.keymap },
        ...(window.PMZ_IMG && PMZ_IMG.prebuild ? [{ k: "prebuild", label: L.prebuild }] : []),
        { k: "backups", label: L.backups },
        { k: "msgMode", label: L.msgMode, v: msgModeLabel() },
        { k: "msgAssist", label: L.msgAssist },
        { k: "quit", label: L.quit }
    ];
    const cheatItems = () => {
        const head = { k: "_tab", label: L.cheatTab, v: L.cheatTabs[cheatTab] };
        if (cheatTab === 0) return [
            head,
            { k: "customGold", label: L.customGold, act: true },
            { k: "favs", label: L.favs + " (" + getGameFavs().length + ")", act: true },
            { k: "varEdit", label: L.varEdit, act: true },
            { k: "swEdit", label: L.swEdit, act: true },
            { k: "itemEdit", label: L.itemEdit, act: true },
            { k: "actorEdit", label: L.actorEdit, act: true },
            { k: "gold10k", label: L.gold10k, act: true },
            { k: "lv1", label: L.lv1, act: true },
            { k: "items10", label: L.items10, act: true },
        ];
        if (cheatTab === 1) return [
            head,
            { k: "speed", label: L.speed, v: "×" + speed },
            { k: "msgMode", label: L.msgMode, v: msgModeLabel() },
        ];
        if (cheatTab === 2) return [
            head,
            { k: "fullHeal", label: L.fullHeal, act: true },
            { k: "godMode", label: L.godMode, v: cheats.godMode ? L.on : L.off },
            { k: "infMp", label: L.infMp, v: cheats.infMp ? L.on : L.off },
            { k: "dmgMult", label: L.dmgMult, v: cheats.dmgMult >= 999999 ? L.oneHit : "×" + cheats.dmgMult },
            { k: "expMult", label: L.expMult, v: "×" + cheats.expMult },
            { k: "goldMult", label: L.goldMult, v: "×" + cheats.goldMult },
        ];
        return [
            head,
            { k: "noclip", label: L.noclip, v: cheats.noclip ? L.on : L.off },
            { k: "moveBoost", label: L.moveBoost, v: cheats.moveBoost ? "+" + cheats.moveBoost : L.moveNormal },
            { k: "noEncounter", label: L.noEncounter, v: cheats.noEncounter ? L.on : L.off },
            { k: "forceSave", label: L.forceSave, act: true },
            { k: "openDebug", label: L.openDebug, act: true },
        ];
    };
    // key mapping & sensitivity page: reset first (anti-lockout), then preset/sensitivity, then 12 buttons + stick
    const keyItems = () => [
        { k: "reset", label: L.reset },
        { k: "_preset", label: L.kmPreset, v: isJpPreset() ? L.kmPresetJp : L.kmPresetDef },
        ...(IS_DS ? [{ k: "touchSens", label: L.touchSens, v: (Number(set.touchSensitivity) || 1.0).toFixed(1) + "x" }] : []),
        { k: "stickDz", label: L.stickDz, v: Math.round((Number(set.stickDeadzone) || 0.25) * 100) + "%" },
        { k: "cursorSpd", label: L.cursorSpd, v: (Number(set.cursorSpeed) || 1.0).toFixed(1) + "x" },
        ...EDIT.map(id => ({ k: id, label: BTN_LABEL[id] || id.toUpperCase(), v: keyLabel(gmap[id]), isBtn: true })),
        { k: "stick", label: L.stick, v: gmap.stick === "mouse" ? L.stickMouse : gmap.stick === "arrows" ? L.stickArrows : L.none },
    ];
    const pagedKeyItems = () => {
        const all = keyItems();
        const cap = 9;
        const totalPages = Math.max(1, Math.ceil(all.length / cap));
        if (kmpage >= totalPages) kmpage = totalPages - 1;
        if (kmpage < 0) kmpage = 0;
        const rows = all.slice(kmpage * cap, (kmpage + 1) * cap);
        return { rows, totalPages, curPage: kmpage };
    };
    const pagedKeyPickItems = () => {
        const cap = 9;
        const totalPages = Math.max(1, Math.ceil(KEY_CHOICES.length / cap));
        if (kppage >= totalPages) kppage = totalPages - 1;
        if (kppage < 0) kppage = 0;
        const rows = KEY_CHOICES.slice(kppage * cap, (kppage + 1) * cap).map(choice => {
            const cur = gmap[pickBtnId] === choice;
            return { k: choice, label: (cur ? "[*] " : "") + keyLabel(choice), isChoice: true };
        });
        return { rows, totalPages, curPage: kppage };
    };
    const fixedItems = () => [
        { label: L.dpad, v: L.arrows },
        { label: L.select + " / " + L.start, v: L.f2Note }
    ];
    const varEntries = () => {
        const names = (window.$dataSystem && $dataSystem.variables) || [];
        const all = [];
        for (let i = 1; i < names.length; i++) {
            const nm = String(names[i] || "").trim();
            if (!nm) continue;
            if (varFilter === "common" && !COMMON_VAR_RE.test(nm)) continue;
            all.push({ id: i, name: nm });
        }
        return all;
    };
    const swEntries = () => {
        const names = (window.$dataSystem && $dataSystem.switches) || [];
        const all = [];
        for (let i = 1; i < names.length; i++) {
            const nm = String(names[i] || "").trim();
            if (!nm) continue;
            const on = window.$gameSwitches && typeof $gameSwitches.value === "function" ? !!$gameSwitches.value(i) : false;
            if (swFilter === "on" && !on) continue;
            all.push({ id: i, name: nm, on });
        }
        return all;
    };
    const itemEntries = () => {
        const src = itemCat === 0 ? window.$dataItems : itemCat === 1 ? window.$dataWeapons : window.$dataArmors;
        const all = [];
        if (!Array.isArray(src)) return all;
        for (let i = 1; i < src.length; i++) {
            const it = src[i];
            if (!it || !it.name || !String(it.name).trim()) continue;
            all.push({ id: i, item: it, name: String(it.name).trim() });
        }
        return all;
    };
    const currentPageBookmark = totalPages => {
        if (page === "vars") {
            const vTag = varFilter === "common" ? L.varTabCommon : L.varTabAll;
            return { type: "page", editor: "vars", view: varFilter, page: epage + 1, label: L.varEdit.split(" ")[0] + " (" + vTag + ") · P" + (epage + 1) };
        }
        if (page === "switches") {
            const sTag = swFilter === "all" ? L.swTabAll : L.swTabOn;
            return { type: "page", editor: "switches", view: swFilter, page: epage + 1, label: L.swEdit + " (" + sTag + ") · P" + (epage + 1) };
        }
        if (page === "items") {
            const cTag = L.itemCats[itemCat] || "";
            return { type: "page", editor: "items", cat: itemCat, page: epage + 1, label: cTag + " · P" + (epage + 1) };
        }
        return null;
    };
    const rowToFavObj = (it, totalPages) => {
        if (!it) return null;
        if (it.k === "var") return { type: "var", id: it.id, label: "#" + it.id + " " + it.name };
        if (it.k === "sw") return { type: "sw", id: it.id, label: "#" + it.id + " " + it.name };
        if (it.k === "item") return { type: "item", id: it.id, cat: itemCat, label: (L.itemCats[itemCat] || "") + " #" + it.id + " " + it.name };
        if (it.k === "actor") return { type: "actor", id: it.actorId || (it.idx + 1), idx: it.idx, label: it.rawLabel || it.label };
        if (it.k === "_filter" || it.k === "_cat" || it.k === "_page") return currentPageBookmark(totalPages);
        if (it.k === "fav" && it.favObj) return it.favObj;
        return null;
    };
    const pagedMenuItems = () => {
        if (page === "vars") {
            const all = varEntries();
            const totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
            if (epage >= totalPages) epage = totalPages - 1;
            if (epage < 0) epage = 0;
            const slice = all.slice(epage * PAGE_SIZE, (epage + 1) * PAGE_SIZE);
            const bmFav = isFaved(currentPageBookmark(totalPages));
            const rows = [
                { k: "_filter", label: L.filterLabel, v: varFilter === "common" ? L.varTabCommon : L.varTabAll },
                { k: "_page", label: (bmFav ? "★ " : "") + L.pageLabel, v: L.pageJumpHint(epage + 1, totalPages), isPageRow: true, fav: bmFav },
            ];
            if (!slice.length) rows.push({ k: "_empty", label: L.noMatch, dim: true });
            for (const x of slice) {
                const val = window.$gameVariables && typeof $gameVariables.value === "function" ? $gameVariables.value(x.id) : 0;
                const fv = isFaved({ type: "var", id: x.id });
                rows.push({ k: "var", id: x.id, name: x.name, label: (fv ? "★ " : "") + "#" + x.id + " " + x.name, v: String(val), act: true, fav: fv });
            }
            return { rows, totalPages };
        }
        if (page === "switches") {
            const all = swEntries();
            const totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
            if (epage >= totalPages) epage = totalPages - 1;
            if (epage < 0) epage = 0;
            const slice = all.slice(epage * PAGE_SIZE, (epage + 1) * PAGE_SIZE);
            const bmFav = isFaved(currentPageBookmark(totalPages));
            const rows = [
                { k: "_filter", label: L.filterLabel, v: swFilter === "all" ? L.swTabAll : L.swTabOn },
                { k: "_page", label: (bmFav ? "★ " : "") + L.pageLabel, v: L.pageJumpHint(epage + 1, totalPages), isPageRow: true, fav: bmFav },
            ];
            if (!slice.length) rows.push({ k: "_empty", label: L.noMatch, dim: true });
            for (const x of slice) {
                const fv = isFaved({ type: "sw", id: x.id });
                rows.push({ k: "sw", id: x.id, name: x.name, label: (fv ? "★ " : "") + "#" + x.id + " " + x.name, v: x.on ? L.on : L.off, act: true, fav: fv });
            }
            return { rows, totalPages };
        }
        if (page === "items") {
            const all = itemEntries();
            const totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
            if (epage >= totalPages) epage = totalPages - 1;
            if (epage < 0) epage = 0;
            const slice = all.slice(epage * PAGE_SIZE, (epage + 1) * PAGE_SIZE);
            const bmFav = isFaved(currentPageBookmark(totalPages));
            const rows = [
                { k: "_cat", label: L.catLabel, v: L.itemCats[itemCat] },
                { k: "_page", label: (bmFav ? "★ " : "") + L.pageLabel, v: L.pageJumpHint(epage + 1, totalPages), isPageRow: true, fav: bmFav },
            ];
            if (!slice.length) rows.push({ k: "_empty", label: L.noMatch, dim: true });
            for (const x of slice) {
                const qty = window.$gameParty && typeof $gameParty.numItems === "function" ? $gameParty.numItems(x.item) : 0;
                const fv = isFaved({ type: "item", id: x.id, cat: itemCat });
                rows.push({ k: "item", item: x.item, id: x.id, name: x.name, label: (fv ? "★ " : "") + "#" + x.id + " " + x.name, v: "×" + qty, act: true, fav: fv });
            }
            return { rows, totalPages };
        }
        if (page === "favs") {
            const all = getGameFavs();
            const totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
            if (epage >= totalPages) epage = totalPages - 1;
            if (epage < 0) epage = 0;
            const slice = all.slice(epage * PAGE_SIZE, (epage + 1) * PAGE_SIZE);
            const rows = [
                { k: "_page", label: L.pageLabel, v: L.pageJumpHint(epage + 1, totalPages), isPageRow: true },
            ];
            if (!slice.length) rows.push({ k: "_empty", label: L.favEmpty, dim: true });
            for (const f of slice) {
                let vText = "";
                if (f.type === "var") {
                    vText = String(window.$gameVariables && typeof $gameVariables.value === "function" ? $gameVariables.value(f.id) : 0);
                } else if (f.type === "sw") {
                    vText = (window.$gameSwitches && typeof $gameSwitches.value === "function" && $gameSwitches.value(f.id)) ? L.on : L.off;
                } else if (f.type === "item") {
                    const src = f.cat === 1 ? window.$dataWeapons : f.cat === 2 ? window.$dataArmors : window.$dataItems;
                    const itemObj = Array.isArray(src) ? src[f.id] : null;
                    const qty = itemObj && window.$gameParty && typeof $gameParty.numItems === "function" ? $gameParty.numItems(itemObj) : 0;
                    vText = "×" + qty;
                } else if (f.type === "actor") {
                    const mem = getPartyMembers();
                    const a = mem.find(m => (typeof m.actorId === "function" ? m.actorId() : m._actorId) === f.id) || mem[f.idx || 0];
                    vText = a ? ("Lv." + (a.level | 0)) : "-";
                } else if (f.type === "page") {
                    vText = "P" + f.page;
                }
                rows.push({ k: "fav", favObj: f, label: "★ " + f.label, v: vText, act: true, fav: true });
            }
            return { rows, totalPages };
        }
        if (page === "actors") {
            const mem = getPartyMembers();
            const rows = mem.length
                ? mem.map((a, i) => {
                    const aid = typeof a.actorId === "function" ? a.actorId() : (a._actorId || (i + 1));
                    const rawName = typeof a.name === "function" ? a.name() : (a._name || ("Actor " + (i + 1)));
                    const fv = isFaved({ type: "actor", id: aid });
                    return { k: "actor", idx: i, actorId: aid, rawLabel: rawName, label: (fv ? "★ " : "") + rawName, v: "Lv." + (a.level | 0), act: true, fav: fv };
                })
                : [{ k: "_empty", label: L.cheatNoParty, dim: true }];
            return { rows, totalPages: 1 };
        }
        // page === "actorParams"
        const mem = getPartyMembers();
        const a = mem[selActorIdx] || mem[0];
        if (!a) return { rows: [{ k: "_empty", label: L.cheatNoParty, dim: true }], totalPages: 1 };
        const rows = [{ k: "lv", label: L.actorLv, v: String(a.level | 0), act: true }];
        for (let pid = 0; pid < 8; pid++) {
            const pv = typeof a.param === "function" ? a.param(pid) : 0;
            rows.push({ k: "param", pid, label: L.params[pid] || ("P" + pid), v: String(pv), act: true });
        }
        return { rows, totalPages: 1 };
    };
    const isPagedView = () => page === "vars" || page === "switches" || page === "items" || page === "favs";
    const openJumpPageNumpad = () => {
        if (!isPagedView()) return false;
        const { totalPages } = pagedMenuItems();
        openNumpad({
            title: L.jumpPageTitle(totalPages),
            currentLabel: L.curPageLabel(epage + 1, totalPages),
            maxVal: totalPages,
            allowZero: false,
            backPage: page,
            onAdd: v => { epage = Math.max(1, Math.min(totalPages, v | 0)) - 1; },
            onSet: v => { epage = Math.max(1, Math.min(totalPages, v | 0)) - 1; },
        });
        draw();
        return true;
    };
    const toggleRowFav = idx => {
        if (page !== "vars" && page !== "switches" && page !== "items" && page !== "actors" && page !== "favs") return false;
        const { rows, totalPages } = pagedMenuItems();
        const it = rows[idx];
        const obj = rowToFavObj(it, totalPages);
        if (!obj) return false;
        toggleFavObj(obj);
        draw();
        return true;
    };
    const stepPage = d => {
        if (isPagedView()) {
            const { totalPages } = pagedMenuItems();
            epage = (epage + d + totalPages) % totalPages;
            draw();
            return true;
        }
        if (page === "keymap") {
            const { totalPages } = pagedKeyItems();
            if (totalPages > 1) { kmpage = (kmpage + d + totalPages) % totalPages; draw(); return true; }
            return false;
        }
        if (page === "keymapPick") {
            const { totalPages } = pagedKeyPickItems();
            if (totalPages > 1) { kppage = (kppage + d + totalPages) % totalPages; draw(); return true; }
            return false;
        }
        if (page === "backups") {
            const isMulti = !!(BACKUP_SLOTS.length > 1 && resolveActiveSlot());
            const pageCap = isMulti ? 7 : 8;
            const totalPages = Math.max(1, Math.ceil(backups.length / pageCap));
            if (totalPages > 1) { bpage = (bpage + d + totalPages) % totalPages; draw(); return true; }
            return false;
        }
        if (page === "cheats") {
            cheatTab = (cheatTab + (d < 0 ? 3 : 1)) % 4;
            csel = 0;
            draw();
            return true;
        }
        stopPageRepeat();
        return false;
    };
    const startPageRepeat = (dir, keyTag) => {
        const tag = keyTag || "";
        if (pageRepDir === dir && pageRepKey === tag && (pageRepTimer || pageRepInterval)) return false;
        stopPageRepeat();
        if (!stepPage(dir)) return false;
        pageRepDir = dir;
        pageRepKey = tag;
        pageRepTimer = setTimeout(() => {
            pageRepTimer = null;
            pageRepInterval = setInterval(() => {
                if (!open || (isLiveSplitActive() && liveSplitFocus === "game")) { stopPageRepeat(); return; }
                stepPage(dir);
            }, 110);
            pageRepFastTimer = setTimeout(() => {
                pageRepFastTimer = null;
                if (!pageRepInterval) return;
                clearInterval(pageRepInterval);
                pageRepInterval = setInterval(() => {
                    if (!open || (isLiveSplitActive() && liveSplitFocus === "game")) { stopPageRepeat(); return; }
                    stepPage(dir);
                }, 60);
            }, 850);
        }, 350);
        return true;
    };
    const executeFav = f => {
        if (!f) return;
        if (f.type === "var") {
            const names = (window.$dataSystem && $dataSystem.variables) || [];
            const nm = String(names[f.id] || f.label || ("#" + f.id));
            const cv = window.$gameVariables && typeof $gameVariables.value === "function" ? $gameVariables.value(f.id) : 0;
            openNumpad({ title: "#" + f.id + " " + nm, currentLabel: L.curVal + formatComma(cv), maxVal: GOLD_CAP, allowZero: true, backPage: "favs", onAdd: v => addVariable(f.id, v), onSet: v => setVariable(f.id, v) });
        } else if (f.type === "sw") {
            toggleSwitch(f.id);
        } else if (f.type === "item") {
            const src = f.cat === 1 ? window.$dataWeapons : f.cat === 2 ? window.$dataArmors : window.$dataItems;
            const itemObj = Array.isArray(src) ? src[f.id] : null;
            if (!itemObj) return;
            const cq = window.$gameParty && typeof $gameParty.numItems === "function" ? $gameParty.numItems(itemObj) : 0;
            const mx = window.$gameParty && typeof $gameParty.maxItems === "function" ? (Number($gameParty.maxItems(itemObj)) || 9999) : 9999;
            openNumpad({ title: "#" + f.id + " " + (itemObj.name || f.label), currentLabel: L.curQty + formatComma(cq), maxVal: mx, allowZero: true, backPage: "favs", onAdd: v => addItemCount(itemObj, v), onSet: v => setItemCount(itemObj, v) });
        } else if (f.type === "actor") {
            const mem = getPartyMembers();
            const found = mem.findIndex(m => (typeof m.actorId === "function" ? m.actorId() : m._actorId) === f.id);
            selActorIdx = found >= 0 ? found : Math.min(Math.max(0, f.idx | 0), Math.max(0, mem.length - 1));
            actorBackPage = "favs";
            esel = 0;
            page = "actorParams";
        } else if (f.type === "page") {
            if (f.editor === "vars") { if (f.view) varFilter = f.view; page = "vars"; }
            else if (f.editor === "switches") { if (f.view) swFilter = f.view; page = "switches"; }
            else if (f.editor === "items") { if (f.cat !== undefined) itemCat = f.cat | 0; page = "items"; }
            epage = Math.max(0, (f.page | 0) - 1);
            esel = 0;
        }
    };
    const row = (box, label, on, value, cls, idx, opts) => {
        const r = document.createElement("div"); r.className = "row" + (on ? " sel" : "") + (cls ? " " + cls : "");
        if (idx !== undefined) {
            if (!r.dataset) r.dataset = {};
            r.dataset.idx = String(idx);
            if (opts && opts.isPageRow) r.dataset.pageRow = "1";
            if (opts && typeof opts.fav === "boolean") r.dataset.fav = opts.fav ? "1" : "0";
            r.onclick = e => {
                if (e && e.stopPropagation) e.stopPropagation();
                if (!open) return;
                if (page === "main") sel = idx;
                else if (page === "cheats") csel = idx;
                else if (page === "vars" || page === "switches" || page === "items" || page === "favs" || page === "actors" || page === "actorParams") esel = idx;
                else if (page === "keymap") ksel = idx;
                else if (page === "keymapPick") kpsel = idx;
                else if (page === "backups") bsel = idx;
                else if (page === "backupDetail") bdsel = idx;
                else if (page === "msgAssist") msel = idx;
                else if (page === "askQuit" || page === "askRestore" || page === "askDelete" || page === "askReset") askYes = idx === 1;
                if (opts && opts.isPageRow) { openJumpPageNumpad(); return; }
                onKey({ key: "Enter", type: "keydown", preventDefault() {}, stopImmediatePropagation() {} });
            };
        }
        const a = document.createElement("span"); a.textContent = label; r.appendChild(a);
        if (value !== undefined) { const b = document.createElement("span"); b.className = "v"; b.textContent = value; r.appendChild(b); }
        if (idx !== undefined && opts && typeof opts.fav === "boolean") {
            const fb = document.createElement("span");
            fb.className = "fav-btn" + (opts.fav ? " on" : "");
            if (!fb.dataset) fb.dataset = {};
            fb.dataset.favIdx = String(idx);
            fb.textContent = opts.fav ? "★" : "☆";
            fb.onclick = e => {
                if (e && e.stopPropagation) e.stopPropagation();
                if (!open) return;
                toggleRowFav(idx);
            };
            r.appendChild(fb);
        }
        box.appendChild(r);
    };
    const renderPagerBar = (box, h, curPage, totalPages) => {
        if (!totalPages || totalPages <= 1) return;
        h.textContent = h.textContent + "  ·  " + L.pageBadge(curPage + 1, totalPages);
        const bar = document.createElement("div");
        bar.className = "pmz-pager";
        if (!bar.dataset) bar.dataset = {};
        bar.dataset.curPage = String(curPage);
        bar.dataset.totalPages = String(totalPages);
        const hasPrev = curPage > 0;
        const hasNext = curPage < totalPages - 1;
        const prevBtn = document.createElement("div");
        prevBtn.className = "pmz-pbtn" + (hasPrev ? "" : " dim");
        if (!prevBtn.dataset) prevBtn.dataset = {};
        prevBtn.dataset.pdir = "-1";
        prevBtn.textContent = L.pagerPrev;
        prevBtn.onclick = e => {
            if (e && e.stopPropagation) e.stopPropagation();
            if (!open || !hasPrev) return;
            stepPage(-1);
        };
        const ind = document.createElement("div");
        ind.className = "pmz-pind";
        ind.textContent = L.pagerCenter(curPage + 1, totalPages);
        const nextBtn = document.createElement("div");
        nextBtn.className = "pmz-pbtn" + (hasNext ? "" : " dim");
        if (!nextBtn.dataset) nextBtn.dataset = {};
        nextBtn.dataset.pdir = "1";
        nextBtn.textContent = L.pagerNext;
        nextBtn.onclick = e => {
            if (e && e.stopPropagation) e.stopPropagation();
            if (!open || !hasNext) return;
            stepPage(1);
        };
        bar.appendChild(prevBtn);
        bar.appendChild(ind);
        bar.appendChild(nextBtn);
        box.appendChild(bar);
    };
    const say = (box, t, cls) => { const q = document.createElement("div"); q.className = cls || "ask"; q.textContent = t; box.appendChild(q); };
    const draw = () => {
        try {
            drawImpl();
        } catch (err) {
            try { console.error("[PMZ_MENU] draw error:", err && err.stack ? err.stack : err); } catch (_) {}
            try { if (open && page !== "main") { page = "main"; drawImpl(); } } catch (_) { try { hide(); } catch (_2) {} }
        }
    };
    const drawImpl = () => {
        if (!layer) return;
        const box = layer.firstChild;
        box.textContent = "";
        const h = document.createElement("h1");
        h.textContent = page === "prebuild" ? L.prebuild
            : page === "numpad" ? ((numCfg && numCfg.title) || L.customGold)
            : page === "vars" ? L.varEdit
            : page === "switches" ? L.swEdit
            : page === "items" ? L.itemEdit
            : page === "favs" ? L.favs
            : page === "actors" || page === "actorParams" ? L.actorEdit
            : page === "cheats" ? L.cheats
            : page === "backups" || page === "backupDetail" || page === "askRestore" || page === "askDelete" ? L.backups
            : page === "msgAssist" ? L.msgAssist
            : page === "keymapPick" ? L.kmPickTitle(BTN_LABEL[pickBtnId] || String(pickBtnId).toUpperCase())
            : page === "keymap" || page === "askReset" ? L.keymap
            : L.title;
        box.appendChild(h);
        const snapTagOf = b => {
            const base = b.type === "manual" ? L.snapTagManual
                : b.type === "pre-cheat" ? L.snapTagPreCheat
                : b.type === "before-restore" ? L.snapTagBeforeRestore
                : L.snapTagAuto;
            return base + (b.locked ? L.snapTagLock : "");
        };
        const backupRows = () => {
            const curSlot = resolveActiveSlot();
            const hasSlots = !!(BACKUP_SLOTS.length >= 1 && curSlot);
            const isMulti = !!(BACKUP_SLOTS.length > 1 && curSlot);
            const roTag = curSlot && curSlot.readOnly ? (ui.startsWith("ja") || ui.startsWith("en") ? " [RO]" : " [只读]") : "";
            const rows = [];
            if (isMulti) {
                rows.push({
                    k: "_switchVol",
                    label: L.snapSwitchVol,
                    v: curSlot.label + roTag + " (" + (curSlot.isSameAsSave ? L.snapModeSame : L.snapModeOther) + ")",
                });
            }
            rows.push({ k: "_create", label: L.snapCreate, act: true });
            const pageCap = isMulti ? 7 : 8;
            const totalPages = Math.max(1, Math.ceil(backups.length / pageCap));
            if (bpage >= totalPages) bpage = totalPages - 1;
            if (bpage < 0) bpage = 0;
            const slice = backups.slice(bpage * pageCap, (bpage + 1) * pageCap);
            slice.forEach(b => {
                rows.push({
                    k: "backup",
                    label: snapTagOf(b) + " " + b.label,
                    v: b.summary || L.files(b.files),
                    act: true,
                    backup: b,
                });
            });
            return { rows, totalPages, curPage: bpage, curSlot, hasSlots, isMulti };
        };
        if (page === "askQuit" || page === "askRestore" || page === "askDelete" || page === "askReset") {
            const prompt = page === "askQuit" ? (canAutoSaveNow() ? L.quitAskAuto : L.quitAsk)
                : page === "askReset" ? L.resetAsk
                : page === "askDelete" ? L.snapDelAsk(pick ? pick.label : "")
                : L.restoreAsk(pick ? pick.label : "");
            const yesLabel = page === "askQuit" ? L.yes
                : page === "askReset" ? L.resetYes
                : page === "askDelete" ? L.snapDelYes
                : L.restore;
            say(box, prompt);
            row(box, L.no, !askYes, undefined, undefined, 0);
            row(box, yesLabel, askYes, undefined, undefined, 1);
        } else if (page === "msg") {
            say(box, message);
            row(box, L.ok, true, undefined, undefined, 0);
        } else if (page === "prebuild") {
            say(box, L.prebuildNote, "note");
            say(box, prebuild.text);
            if (prebuild.done) row(box, L.ok, true, undefined, undefined, 0);
        } else if (page === "backups") {
            const { rows, totalPages, curPage, curSlot, hasSlots } = backupRows();
            if (hasSlots && curSlot) {
                const roTag = curSlot.readOnly ? (ui.startsWith("ja") || ui.startsWith("en") ? " [RO]" : " [只读]") : "";
                say(box, L.snapVolLine(SAVE_VOL_LABEL || "save", curSlot.label + roTag, !curSlot.isSameAsSave, curSlot.freeMB), "note");
                if (curSlot.hostPath) say(box, curSlot.hostPath, "note");
            } else if (HOST_SAVE_DIR) {
                say(box, L.snapHostSave + HOST_SAVE_DIR, "note");
            }
            if (bsel >= rows.length) bsel = rows.length - 1;
            if (bsel < 0) bsel = 0;
            rows.forEach((it, i) => row(box, it.label, i === bsel, it.v, undefined, i));
            if (!backups.length) say(box, L.noBackups, "note");
            renderPagerBar(box, h, curPage, totalPages);
        } else if (page === "backupDetail") {
            const infoText = pick ? (snapTagOf(pick) + " " + pick.label + " · " + (pick.summary || L.files(pick.files))) : "";
            say(box, infoText);
            const otherSlot = otherBackupSlot();
            const dlen = otherSlot ? 4 : 3;
            if (bdsel >= dlen) bdsel = dlen - 1;
            row(box, L.snapDetailRestore, bdsel === 0, undefined, undefined, 0);
            row(box, pick && pick.locked ? L.snapDetailUnlock : L.snapDetailLock, bdsel === 1, undefined, undefined, 1);
            row(box, L.snapDetailDelete, bdsel === 2, undefined, pick && pick.locked ? "dim" : undefined, 2);
            if (otherSlot) row(box, L.snapCopyTo(otherSlot.label), bdsel === 3, undefined, undefined, 3);
        } else if (page === "numpad") {
            const curG = window.$gameParty && typeof $gameParty.gold === "function" ? $gameParty.gold() : (window.$gameParty ? $gameParty._gold : 0);
            const cur = document.createElement("div"); cur.className = "numcur";
            cur.textContent = (numCfg && numCfg.currentLabel) ? numCfg.currentLabel : (L.curGold + formatComma(curG));
            box.appendChild(cur);
            const disp = document.createElement("div"); disp.className = "numdisp"; disp.textContent = formatComma(numValue()); box.appendChild(disp);
            const grid = document.createElement("div"); grid.className = "numgrid"; box.appendChild(grid);
            NUM_KEYS().forEach((nk, i) => {
                const btn = document.createElement("div");
                btn.className = "numbtn" + (nk.act ? " act" : "") + (i === numCur ? " sel" : "");
                if (!btn.dataset) btn.dataset = {};
                btn.dataset.nidx = String(i);
                btn.textContent = nk.t;
                btn.onclick = e => {
                    if (e && e.stopPropagation) e.stopPropagation();
                    if (!open || page !== "numpad") return;
                    numCur = i;
                    numPress(nk.k);
                    draw();
                };
                grid.appendChild(btn);
            });
        } else if (page === "vars" || page === "switches" || page === "items" || page === "favs" || page === "actors" || page === "actorParams") {
            const list = document.createElement("div"); list.className = "list"; box.appendChild(list);
            const { rows, totalPages } = pagedMenuItems();
            if (esel >= rows.length) esel = rows.length - 1;
            if (esel < 0) esel = 0;
            rows.forEach((it, i) => row(list, it.label, i === esel, it.v !== undefined ? (it.act ? it.v : "‹ " + it.v + " ›") : undefined, it.dim ? "dim" : undefined, i, it));
            const s = list.querySelector(".row.sel");
            if (esel === 0) list.scrollTop = 0;
            else if (s && s.scrollIntoView) s.scrollIntoView({ block: "nearest" });
            if (page !== "actorParams") renderPagerBar(box, h, epage, totalPages);
        } else if (page === "cheats") {
            const list = document.createElement("div"); list.className = "list"; box.appendChild(list);
            const clist = cheatItems();
            if (csel >= clist.length) csel = clist.length - 1;
            clist.forEach((it, i) => row(list, it.label, i === csel, it.v !== undefined ? "‹ " + it.v + " ›" : undefined, undefined, i));
            const s = list.querySelector(".row.sel");
            if (csel === 0) list.scrollTop = 0;
            else if (s && s.scrollIntoView) s.scrollIntoView({ block: "nearest" });
        } else if (page === "msgAssist") {
            msgAssistItems().forEach((it, i) => row(box, it.label, i === msel, "‹ " + it.v + " ›", undefined, i));
        } else if (page === "keymap") {
            const { rows, totalPages, curPage } = pagedKeyItems();
            if (ksel >= rows.length) ksel = rows.length - 1;
            if (ksel < 0) ksel = 0;
            rows.forEach((it, i) => row(box, it.label, i === ksel, it.v !== undefined ? "‹ " + it.v + " ›" : undefined, undefined, i));
            say(box, L.kmReservedNote, "note");
            renderPagerBar(box, h, curPage, totalPages);
        } else if (page === "keymapPick") {
            const { rows, totalPages, curPage } = pagedKeyPickItems();
            if (kpsel >= rows.length) kpsel = rows.length - 1;
            if (kpsel < 0) kpsel = 0;
            rows.forEach((it, i) => row(box, it.label, i === kpsel, it.v !== undefined ? "‹ " + it.v + " ›" : undefined, undefined, i));
            say(box, L.kmReservedNote, "note");
            renderPagerBar(box, h, curPage, totalPages);
        } else {
            const list = document.createElement("div"); list.className = "list"; box.appendChild(list);   // compact rows: the main page has too many rows for 480 px otherwise
            items().forEach((it, i) => row(list, it.label, i === sel, it.v !== undefined ? "‹ " + it.v + " ›" : undefined, undefined, i));
            const n = rtNote(); if (n) say(box, n, "note");
            const s = list.querySelector(".row.sel");
            if (sel === 0) list.scrollTop = 0;
            else if (s && s.scrollIntoView) s.scrollIntoView({ block: "nearest" });
        }
        const k = document.createElement("div"); k.className = "keys";
        k.textContent = page === "numpad" ? L.numKeys : page === "favs" ? L.favsKeys : (page === "vars" || page === "switches" || page === "items") ? L.pagedKeys : L.keys;
        box.appendChild(k);
    };
    const syncLiveSplit = () => {
        const active = isLiveSplitActive();
        globalThis.__pmzLiveSplit = {
            active,
            focus: liveSplitFocus,
            showCheats: !!set.showCheats,
            dsQuickBar: !!set.dsQuickBar,
            dsLiveSplit: !!set.dsLiveSplit,
            focusBanner: liveSplitFocus === "game" ? L.dsFocusGame : L.dsFocusCheat,
            closeLabel: L.dsCloseSplit,
        };
    };
    syncLiveSplit();
    const setLiveSplitFocus = f => {
        if (!isLiveSplitActive()) return false;
        liveSplitFocus = f === "game" ? "game" : "cheat";
        if (liveSplitFocus === "game") stopPageRepeat();
        syncLiveSplit();
        try { if (typeof globalThis.__pmzReleaseInputKeys === "function") globalThis.__pmzReleaseInputKeys(); } catch (_) {}
        if (window.Input && typeof Input.clear === "function") Input.clear();
        if (window.TouchInput && typeof TouchInput.clear === "function") TouchInput.clear();
        draw();
        return true;
    };
    const toggleLiveSplitFocus = () => setLiveSplitFocus(liveSplitFocus === "game" ? "cheat" : "game");
    const exitLiveSplit = () => {
        stopPageRepeat();
        liveSplitActive = false;
        liveSplitFocus = "cheat";
        hide();
        syncLiveSplit();
    };
    const show = () => {
        if (!layer) {
            document.head.appendChild(css);
            layer = document.createElement("div"); layer.id = "pmzMenu";
            layer.appendChild(document.createElement("div")).className = "box";
            if (layer.addEventListener) layer.addEventListener("click", e => {
                if (!open) return;
                if (e.target === layer) {
                    if (isLiveSplitActive()) { setLiveSplitFocus("game"); return; }
                    if (page === "main") hide();
                    else { page = page === "numpad" ? "cheats" : (page === "askRestore" || page === "askDelete") ? "backupDetail" : page === "backupDetail" ? "backups" : page === "keymapPick" ? "keymap" : page === "askReset" ? "keymap" : "main"; draw(); }
                    return;
                }
                const nbtn = e.target && e.target.closest ? e.target.closest(".numbtn") : null;
                if (page === "numpad" && nbtn && nbtn.dataset && nbtn.dataset.nidx !== undefined) {
                    const nidx = parseInt(nbtn.dataset.nidx, 10);
                    if (isFinite(nidx)) { numCur = nidx; numPress(NUM_KEYS()[nidx].k); draw(); }
                    return;
                }
                const pbtn = e.target && e.target.closest ? e.target.closest(".pmz-pbtn") : null;
                if (pbtn && pbtn.dataset && pbtn.dataset.pdir !== undefined) {
                    if (!String(pbtn.className || "").includes("dim")) {
                        stepPage(parseInt(pbtn.dataset.pdir, 10) || 1);
                    }
                    return;
                }
                const el = e.target && e.target.closest ? e.target.closest(".row") : null;
                if (!el || el.dataset.idx === undefined) return;
                const idx = parseInt(el.dataset.idx, 10);
                if (!isFinite(idx)) return;
                if (page === "main") sel = idx;
                else if (page === "cheats") csel = idx;
                else if (page === "vars" || page === "switches" || page === "items" || page === "favs" || page === "actors" || page === "actorParams") esel = idx;
                else if (page === "keymap") ksel = idx;
                else if (page === "keymapPick") kpsel = idx;
                else if (page === "backups") bsel = idx;
                else if (page === "backupDetail") bdsel = idx;
                else if (page === "msgAssist") msel = idx;
                else if (page === "askQuit" || page === "askRestore" || page === "askDelete" || page === "askReset") askYes = idx === 1;
                onKey({ key: "Enter", type: "keydown", preventDefault() {}, stopImmediatePropagation() {} });
            });
            document.body.appendChild(layer);
        }
        if (typeof globalThis.__pmzReleaseInputKeys === "function") { try { globalThis.__pmzReleaseInputKeys(); } catch (_) {} }
        open = true; sel = 0; page = "main"; liveSplitActive = false; liveSplitFocus = "cheat"; layer.hidden = false; r1Held = false; syncLiveSplit(); syncMsgBadge(); draw();
        if (window.Input) Input.clear();
    };
    let hinted = false, autoLoaded = false, autoTries = 0;
    const jumpToCleanTitle = () => {
        autoLoaded = true;
        paused = false;
        try { if (window.AudioManager && typeof AudioManager.stopAll === "function") AudioManager.stopAll(); } catch (_) {}
        if (window.SceneManager && Array.isArray(SceneManager._stack)) SceneManager._stack.length = 0;
        if (window.SceneManager && window.Scene_Title && typeof SceneManager.goto === "function") {
            SceneManager.goto(Scene_Title);
        }
    };
    let pendingTitleAfterRestore = false;
    const hide = () => {
        stopPageRepeat();
        open = false;
        liveSplitActive = false;
        liveSplitFocus = "cheat";
        syncLiveSplit();
        syncMsgBadge();
        if (layer) layer.hidden = true;
        if (window.Input) Input.clear();
        if (pendingTitleAfterRestore) {
            pendingTitleAfterRestore = false;
            jumpToCleanTitle();
        }
    };
    const cycleOpt = (arr, cur, d) => {
        const i = arr.indexOf(cur);
        return arr[(i < 0 ? 0 : i + (d || 1) + arr.length) % arr.length];
    };
    const change = (k, d) => {
        if (k === "fps") { ConfigManager.gkdFrameRate = ConfigManager.gkdFrameRate === 60 ? 30 : 60; ConfigManager._gkdUserChangedFps = true; ConfigManager._gkdSavedFrameRate = ConfigManager.gkdFrameRate; try { ConfigManager.save(); } catch (e) {} }
        else if (k === "speed") speed = cycleOpt(SPEED_OPTS, speed, d);
        else if (k === "showFps") { set.showFps = !set.showFps; save("showFps"); fpsTick(); }
        else if (k === "volume") { set.volume = Math.max(0, Math.min(100, set.volume + (d || 1) * 10)); applyVolume(); save("volume"); }
        else if (k === "scale") { set.renderScale = cycleOpt(RS_OPTS, normRenderScale(set.renderScale), d); globalThis.__pmzRenderScaleMode = set.renderScale; save("renderScale"); if (typeof window.PMZ_applyRenderScale === "function") window.PMZ_applyRenderScale(set.renderScale); }
        else if (k === "dispMode") { set.displayMode = DISP_OPTS[(DISP_OPTS.indexOf(set.displayMode) + (d || 1) + DISP_OPTS.length) % DISP_OPTS.length]; save("displayMode"); if (typeof window.PMZ_applyDisplayMode === "function") window.PMZ_applyDisplayMode(set.displayMode); }
        else if (k === "smooth") { set.smooth = !smoothEff(); save("smooth"); if (typeof window.PMZ_applySmooth === "function") window.PMZ_applySmooth(set.smooth); }
        else if (k === "shader") { set.shader = SHADER_OPTS[(SHADER_OPTS.indexOf(set.shader) + (d || 1) + SHADER_OPTS.length) % SHADER_OPTS.length]; save("shader"); if (typeof window.PMZ_applyShader === "function") window.PMZ_applyShader(set.shader); }
        else if (k === "compatMode") { set.compatMode = !set.compatMode; save("compatMode"); }
        else if (k === "autosave") { set.autosave = !set.autosave; save("autosave"); }
        else if (k === "stopES") { set.stopES = !set.stopES; save("stopES"); }
        else if (k === "runtime" && HAS_NW) { set.runtime = RT_OPTS[(RT_OPTS.indexOf(rtEff()) + (d || 1) + RT_OPTS.length) % RT_OPTS.length]; rtChanged = true; save("runtime"); }
        else if (k === "vmouse" && globalThis.__pmzVmouse) { globalThis.__pmzVmouse.toggle(); }
        else if (k === "showCheats") { set.showCheats = !set.showCheats; save("showCheats"); if (!set.showCheats) { liveSplitActive = false; } syncLiveSplit(); }
        else if (k === "dsQuickBar" && IS_DS) { set.dsQuickBar = !set.dsQuickBar; save("dsQuickBar"); syncLiveSplit(); }
        else if (k === "dsLiveSplit" && IS_DS) { set.dsLiveSplit = !set.dsLiveSplit; save("dsLiveSplit"); }
        else if (k === "msgMode") {
            const idx = MSG_MODE_ORDER.indexOf(msgMode);
            setMsgMode(MSG_MODE_ORDER[(idx + (d || 1) + MSG_MODE_ORDER.length) % MSG_MODE_ORDER.length]);
        } else if (k === "autoMsgDelay") {
            const cur = MSG_DELAY_OPTS.includes(Number(set.autoMsgDelayMs)) ? Number(set.autoMsgDelayMs) : 1500;
            set.autoMsgDelayMs = cycleOpt(MSG_DELAY_OPTS, cur, d);
            save("autoMsgDelayMs");
        } else if (k === "autoMsgDynamic") {
            set.autoMsgDynamic = !set.autoMsgDynamic;
            save("autoMsgDynamic");
        } else if (k === "skipStopOnChoice") {
            set.skipStopOnChoice = !set.skipStopOnChoice;
            save("skipStopOnChoice");
        } else if (k === "skipToggleKey") {
            set.skipToggleKey = cycleMsgKey(set.skipToggleKey, set.autoToggleKey, d);
            save("skipToggleKey");
        } else if (k === "autoToggleKey") {
            set.autoToggleKey = cycleMsgKey(set.autoToggleKey, set.skipToggleKey, d);
            save("autoToggleKey");
        }
    };
    const cheatChange = (k, d, isSubmit) => {
        if (k === "_tab") { cheatTab = (cheatTab + (d || 1) + 4) % 4; csel = 0; }
        else if (k === "speed") speed = cycleOpt(SPEED_OPTS, speed, d);
        else if (k === "msgMode") change("msgMode", d);
        else if (k === "fastForward") cheats.fastForward = !cheats.fastForward;
        else if (k === "godMode") cheats.godMode = !cheats.godMode;
        else if (k === "infMp") cheats.infMp = !cheats.infMp;
        else if (k === "dmgMult") cheats.dmgMult = cycleOpt(DMG_OPTS, cheats.dmgMult, d);
        else if (k === "expMult") cheats.expMult = cycleOpt(MULT_OPTS, cheats.expMult, d);
        else if (k === "goldMult") cheats.goldMult = cycleOpt(MULT_OPTS, cheats.goldMult, d);
        else if (k === "noclip") cheats.noclip = !cheats.noclip;
        else if (k === "moveBoost") cheats.moveBoost = cycleOpt(MOVE_OPTS, cheats.moveBoost, d);
        else if (k === "noEncounter") cheats.noEncounter = !cheats.noEncounter;
        else if (isSubmit) {
            if (k === "fullHeal") fullHeal();
            else if (k === "customGold") {
                const curG = window.$gameParty && typeof $gameParty.gold === "function" ? $gameParty.gold() : (window.$gameParty ? $gameParty._gold : 0);
                openNumpad({ title: L.customGold, currentLabel: L.curGold + formatComma(curG), maxVal: GOLD_CAP, backPage: "cheats", onAdd: v => addGold(v), onSet: v => setGold(v) });
            }
            else if (k === "favs") { epage = 0; esel = 0; page = "favs"; }
            else if (k === "varEdit") { epage = 0; esel = 0; page = "vars"; }
            else if (k === "swEdit") { epage = 0; esel = 0; page = "switches"; }
            else if (k === "itemEdit") { epage = 0; esel = 0; page = "items"; }
            else if (k === "actorEdit") { epage = 0; esel = 0; actorBackPage = "actors"; page = "actors"; }
            else if (k === "forceSave") { if (forceSave()) { hide(); return true; } }
            else if (k === "openDebug") { if (openDebug()) { hide(); return true; } }
            else if (k === "gold10k") addGold(10000);
            else if (k === "gold100k") addGold(100000);
            else if (k === "goldMax") addGold(999999, true);
            else if (k === "lv1") addPartyLevel(1);
            else if (k === "lv5") addPartyLevel(5);
            else if (k === "items10") grantConsumables(10);
            else if (k === "equips1") grantEquips(1);
        }
        return false;
    };
    // one-time image precompile (PMZ_IMG.prebuild from PocketMZ_Handheld / HandheldMV): runs while
    // the menu is open (the game is paused), progress shown on its page
    const prebuild = { text: "", done: true };
    const startPrebuild = () => {
        if (!prebuild.done) return;
        prebuild.done = false; prebuild.text = L.prebuildRun("");
        PMZ_IMG.prebuild(undefined, p => {
            prebuild.text = L.prebuildRun(p.done + " / " + p.total);
            if (open && page === "prebuild") draw();
        }).then(r => {
            prebuild.done = true;
            prebuild.text = r.error && !r.total ? L.prebuildNone : L.prebuildDone(r);
            if (open && page === "prebuild") draw();
        }, () => { prebuild.done = true; prebuild.text = L.prebuildDone({ built: 0, skipped: 0, failed: 1 }); });
    };
    const isOk = k => k === "Enter" || k === " ";
    const onKey = e => {
        try {
            onKeyImpl(e);
        } catch (err) {
            try { console.error("[PMZ_MENU] onKey error:", err && err.stack ? err.stack : err); } catch (_) {}
            try { if (open) hide(); } catch (_) {}
        }
    };
    const onKeyImpl = e => {
        const k = e.key === "End" ? "Escape" : e.key;   // Start sends End
        if (!open) return;   // opened with Select + X (or F2 + F1 in handheld hotkey mode)
        if (isLiveSplitActive() && liveSplitFocus === "game") return;
        e.preventDefault(); e.stopImmediatePropagation();
        if (e.type !== "keydown") return;
        if (f2Held) return;   // guard against gptokeyb sending Enter when F2 is released right after F2 + F1
        if (page === "askQuit" || page === "askRestore" || page === "askDelete" || page === "askReset") {
            const back = page === "askQuit" ? "main" : page === "askReset" ? "keymap" : "backupDetail";
            if (k.startsWith("Arrow")) askYes = !askYes;
            else if (k === "Escape") page = back;
            else if (isOk(k)) {
                if (!askYes) page = back;
                else if (page === "askQuit") { quitGame(); }
                else if (page === "askReset") { resetGptk(); page = "keymap"; }
                else if (page === "askDelete") {
                    try {
                        deleteBackup(pick);
                        backups = listBackups();
                        bpage = 0;
                        bsel = 0;
                        message = L.snapDeleted;
                    } catch (err) {
                        message = L.failed + ((err && err.message) || err);
                    }
                    pick = null;
                    page = "msg";
                } else {
                    try { restoreBackup(pick); backups = listBackups(); message = L.restored; pick = "restored"; pendingTitleAfterRestore = true; }
                    catch (err) { message = L.failed + ((err && err.message) || err); pick = null; }
                    page = "msg";
                }
            }
            draw(); return;
        }
        if (page === "msg") {
            if (isOk(k) || k === "Escape") {
                if (pick === "restored") { pick = null; hide(); return; }
                page = "backups";
            }
            draw(); return;
        }
        if (page === "prebuild") {
            if (prebuild.done && (isOk(k) || k === "Escape")) page = "main";
            draw(); return;
        }
        if (page === "backupDetail") {
            const otherSlot = otherBackupSlot();
            const dlen = otherSlot ? 4 : 3;
            if (k === "ArrowUp") bdsel = (bdsel + dlen - 1) % dlen;
            else if (k === "ArrowDown") bdsel = (bdsel + 1) % dlen;
            else if (k === "Escape") page = "backups";
            else if (isOk(k) && pick) {
                if (bdsel === 0) { page = "askRestore"; askYes = false; }
                else if (bdsel === 1) {
                    try {
                        setBackupLocked(pick, !pick.locked);
                        backups = listBackups();
                        const updated = backups.find(x => x.name === pick.name);
                        if (updated) pick = updated;
                        toast(pick.locked ? L.snapLockedMsg : L.snapUnlockedMsg);
                    } catch (err) {
                        message = L.failed + ((err && err.message) || err);
                        page = "msg";
                    }
                } else if (bdsel === 2) {
                    if (pick.locked) {
                        toast(L.snapLockedNoDel);
                    } else {
                        page = "askDelete";
                        askYes = false;
                    }
                } else if (bdsel === 3 && otherSlot) {
                    try {
                        copyBackupToSlot(pick, otherSlot);
                        toast(L.snapCopiedTo(otherSlot.label));
                    } catch (err) {
                        message = L.failed + ((err && err.message) || err);
                        page = "msg";
                    }
                }
            }
            draw(); return;
        }
        if (page === "backups") {
            const curSlot = resolveActiveSlot();
            const isMulti = !!(BACKUP_SLOTS.length > 1 && curSlot);
            const pageCap = isMulti ? 7 : 8;
            const totalPages = Math.max(1, Math.ceil(backups.length / pageCap));
            if (bpage >= totalPages) bpage = totalPages - 1;
            const bkRows = [];
            if (isMulti) bkRows.push({ k: "_switchVol" });
            bkRows.push({ k: "_create" });
            backups.slice(bpage * pageCap, (bpage + 1) * pageCap).forEach(b => bkRows.push({ k: "backup", backup: b }));
            const rowsLen = bkRows.length;
            if (bsel >= rowsLen) bsel = Math.max(0, rowsLen - 1);
            const curRow = bkRows[bsel];
            if (k === "ArrowUp" && rowsLen) bsel = (bsel + rowsLen - 1) % rowsLen;
            else if (k === "ArrowDown" && rowsLen) bsel = (bsel + 1) % rowsLen;
            else if (isPagePrevKey(k) || isPageNextKey(k)) {
                if (totalPages > 1) {
                    bpage = (bpage + (isPagePrevKey(k) ? totalPages - 1 : 1)) % totalPages;
                }
            }
            else if (k === "ArrowLeft" || k === "ArrowRight") {
                if (curRow && curRow.k === "_switchVol") {
                    cycleBackupSlot();
                    save();
                    try { backups = listBackups(); } catch (_) { backups = []; }
                    bpage = 0;
                }
            }
            else if (k === "Escape") {
                if (isLiveSplitActive()) { setLiveSplitFocus("game"); return; }
                page = "main";
            }
            else if (isOk(k) && curRow) {
                if (curRow.k === "_switchVol") {
                    cycleBackupSlot();
                    save();
                    try { backups = listBackups(); } catch (_) { backups = []; }
                    bpage = 0;
                } else if (curRow.k === "_create") {
                    try {
                        createBackupSnapshot("manual", true);
                        backups = listBackups();
                        bpage = 0;
                        bsel = backups.length ? (isMulti ? 2 : 1) : (isMulti ? 1 : 0);
                        toast(L.snapCreated);
                    } catch (err) {
                        message = L.failed + ((err && err.message) || err);
                        page = "msg";
                    }
                } else if (curRow.k === "backup" && curRow.backup) {
                    pick = curRow.backup;
                    bdsel = 0;
                    page = "backupDetail";
                }
            }
            draw(); return;
        }
        if (page === "numpad") {
            const keys = NUM_KEYS();
            if (k === "ArrowLeft") numCur = (numCur + keys.length - 1) % keys.length;
            else if (k === "ArrowRight") numCur = (numCur + 1) % keys.length;
            else if (k === "ArrowUp") numCur = (numCur + keys.length - 6) % keys.length;
            else if (k === "ArrowDown") numCur = (numCur + 6) % keys.length;
            else if (k === "Escape") page = (numCfg && numCfg.backPage) || "cheats";
            else if (isOk(k)) numPress(keys[numCur].k);
            draw(); return;
        }
        if (page === "vars" || page === "switches" || page === "items" || page === "favs" || page === "actors" || page === "actorParams") {
            const { rows, totalPages } = pagedMenuItems();
            const actDir = d => {
                const it = rows[esel];
                if (!it) return;
                if (it.k === "_filter") {
                    if (page === "vars") varFilter = varFilter === "common" ? "all" : "common";
                    else if (page === "switches") swFilter = swFilter === "all" ? "on" : "all";
                    epage = 0;
                } else if (it.k === "_cat") {
                    itemCat = (itemCat + d + 3) % 3;
                    epage = 0;
                } else if (it.k === "_page") {
                    if (!e.repeat) startPageRepeat(d, String(k).toLowerCase());
                }
            };
            if (k === "ArrowUp") esel = (esel + rows.length - 1) % rows.length;
            else if (k === "ArrowDown") esel = (esel + 1) % rows.length;
            else if (isPagePrevKey(k) || isPageNextKey(k)) {
                if (!e.repeat) startPageRepeat(isPagePrevKey(k) ? -1 : 1, String(k).toLowerCase());
                return;
            }
            else if (isXKey(k) && isPagedView()) {
                openJumpPageNumpad();
                return;
            }
            else if (isYKey(k) && page !== "actorParams") {
                toggleRowFav(esel);
                return;
            }
            else if (k === "ArrowLeft" || k === "ArrowRight") actDir(k === "ArrowLeft" ? -1 : 1);
            else if (k === "Escape") {
                stopPageRepeat();
                if (page === "actorParams") { page = actorBackPage || "actors"; actorBackPage = "actors"; }
                else page = "cheats";
                esel = 0;
            }
            else if (isOk(k)) {
                const it = rows[esel];
                if (it) {
                    if (it.k === "_filter" || it.k === "_cat") actDir(1);
                    else if (it.k === "_page") { openJumpPageNumpad(); return; }
                    else if (it.k === "fav") executeFav(it.favObj);
                    else if (it.k === "var") {
                        const cv = window.$gameVariables && typeof $gameVariables.value === "function" ? $gameVariables.value(it.id) : 0;
                        openNumpad({ title: "#" + it.id + " " + it.name, currentLabel: L.curVal + formatComma(cv), maxVal: GOLD_CAP, allowZero: true, backPage: "vars", onAdd: v => addVariable(it.id, v), onSet: v => setVariable(it.id, v) });
                    } else if (it.k === "sw") {
                        toggleSwitch(it.id);
                    } else if (it.k === "item") {
                        const cq = window.$gameParty && typeof $gameParty.numItems === "function" ? $gameParty.numItems(it.item) : 0;
                        const mx = window.$gameParty && typeof $gameParty.maxItems === "function" ? (Number($gameParty.maxItems(it.item)) || 9999) : 9999;
                        openNumpad({ title: "#" + it.id + " " + it.name, currentLabel: L.curQty + formatComma(cq), maxVal: mx, allowZero: true, backPage: "items", onAdd: v => addItemCount(it.item, v), onSet: v => setItemCount(it.item, v) });
                    } else if (it.k === "actor") {
                        selActorIdx = it.idx; actorBackPage = "actors"; esel = 0; page = "actorParams";
                    } else if (it.k === "lv") {
                        const mem = getPartyMembers();
                        const a = mem[selActorIdx] || mem[0];
                        if (a) {
                            const maxLv = typeof a.maxLevel === "function" ? (a.maxLevel() | 0) : 99;
                            openNumpad({ title: L.actorLv, currentLabel: L.curVal + (a.level | 0), maxVal: maxLv > 0 ? maxLv : 99, allowZero: false, backPage: "actorParams", onAdd: v => setActorLevel(a, (a.level | 0) + v), onSet: v => setActorLevel(a, v) });
                        }
                    } else if (it.k === "param") {
                        const mem = getPartyMembers();
                        const a = mem[selActorIdx] || mem[0];
                        if (a) {
                            const pv = typeof a.param === "function" ? a.param(it.pid) : 0;
                            openNumpad({ title: it.label, currentLabel: L.curVal + formatComma(pv), maxVal: 9999999, allowZero: it.pid > 1, backPage: "actorParams", onAdd: v => addActorParam(a, it.pid, v), onSet: v => setActorParam(a, it.pid, v) });
                        }
                    }
                }
            }
            draw(); return;
        }
        if (page === "cheats") {
            const list = cheatItems();
            if (k === "ArrowUp") csel = (csel + list.length - 1) % list.length;
            else if (k === "ArrowDown") csel = (csel + 1) % list.length;
            else if (isPagePrevKey(k) || isPageNextKey(k)) { cheatTab = (cheatTab + (isPagePrevKey(k) ? 3 : 1)) % 4; csel = 0; }
            else if (k === "ArrowLeft" || k === "ArrowRight") {
                const it = list[csel];
                if (it && !it.act) cheatChange(it.k, k === "ArrowLeft" ? -1 : 1, false);
            }
            else if (k === "Escape") {
                if (isLiveSplitActive()) { setLiveSplitFocus("game"); return; }
                page = "main";
            }
            else if (isOk(k)) {
                const it = list[csel];
                if (it && cheatChange(it.k, 1, true)) return;
            }
            draw(); return;
        }
        if (page === "msgAssist") {
            const list = msgAssistItems();
            if (k === "ArrowUp") msel = (msel + list.length - 1) % list.length;
            else if (k === "ArrowDown") msel = (msel + 1) % list.length;
            else if (k === "ArrowLeft" || k === "ArrowRight") change(list[msel].k, k === "ArrowLeft" ? -1 : 1);
            else if (k === "Escape") page = "main";
            else if (isOk(k)) change(list[msel].k, 1);
            draw(); return;
        }
        if (page === "keymap") {
            const { rows, totalPages } = pagedKeyItems();
            if (ksel >= rows.length) ksel = Math.max(0, rows.length - 1);
            const cur = rows[ksel];
            const act = d => {
                if (!cur) return;
                const id = cur.k;
                if (id === "_preset") { toggleKmPreset(); return; }
                if (id === "touchSens") {
                    const c = TOUCH_SENS_OPTS.includes(Number(set.touchSensitivity)) ? Number(set.touchSensitivity) : 1.0;
                    set.touchSensitivity = cycleOpt(TOUCH_SENS_OPTS, c, d);
                    save("touchSensitivity"); syncInputCfg(); return;
                }
                if (id === "stickDz") {
                    const c = STICK_DZ_OPTS.includes(Number(set.stickDeadzone)) ? Number(set.stickDeadzone) : 0.25;
                    set.stickDeadzone = cycleOpt(STICK_DZ_OPTS, c, d);
                    save("stickDeadzone"); syncInputCfg(); return;
                }
                if (id === "cursorSpd") {
                    const c = CURSOR_SPD_OPTS.includes(Number(set.cursorSpeed)) ? Number(set.cursorSpeed) : 1.0;
                    set.cursorSpeed = cycleOpt(CURSOR_SPD_OPTS, c, d);
                    save("cursorSpeed"); syncInputCfg(); return;
                }
                if (id === "stick") cycleStick(d);
                else if (id !== "reset") cycleKey(id, d);
            };
            if (k === "ArrowUp") ksel = (ksel + rows.length - 1) % rows.length;
            else if (k === "ArrowDown") ksel = (ksel + 1) % rows.length;
            else if (isPagePrevKey(k) || isPageNextKey(k)) {
                if (totalPages > 1) kmpage = (kmpage + (isPagePrevKey(k) ? totalPages - 1 : 1)) % totalPages;
            }
            else if (k === "ArrowLeft") act(-1);
            else if (k === "ArrowRight") act(1);
            else if (k === "Escape") {
                if (isLiveSplitActive()) { setLiveSplitFocus("game"); return; }
                page = "main";
            }
            else if (isOk(k) && cur) {
                if (cur.k === "reset") { page = "askReset"; askYes = false; }
                else if (cur.isBtn) { pickBtnId = cur.k; kppage = 0; kpsel = 0; page = "keymapPick"; }
                else act(1);
            }
            draw(); return;
        }
        if (page === "keymapPick") {
            const { rows, totalPages } = pagedKeyPickItems();
            if (kpsel >= rows.length) kpsel = Math.max(0, rows.length - 1);
            const cur = rows[kpsel];
            if (k === "ArrowUp") kpsel = (kpsel + rows.length - 1) % rows.length;
            else if (k === "ArrowDown") kpsel = (kpsel + 1) % rows.length;
            else if (isPagePrevKey(k) || isPageNextKey(k)) {
                if (totalPages > 1) kppage = (kppage + (isPagePrevKey(k) ? totalPages - 1 : 1)) % totalPages;
            }
            else if (k === "Escape") page = "keymap";
            else if (isOk(k) && cur) {
                if (cur.isChoice) { setButtonMapping(pickBtnId, cur.k); page = "keymap"; }
            }
            draw(); return;
        }
        const list = items();
        if (k === "ArrowUp") sel = (sel + list.length - 1) % list.length;
        else if (k === "ArrowDown") sel = (sel + 1) % list.length;
        else if (k === "ArrowLeft" || k === "ArrowRight") change(list[sel].k, k === "ArrowLeft" ? -1 : 1);
        else if (k === "Escape") { hide(); return; }
        else if (isOk(k)) {
            const it = list[sel].k;
            if (it === "resume") { hide(); return; }
            if (it === "quit") { page = "askQuit"; askYes = false; }
            else if (it === "cheats") { csel = 0; page = "cheats"; if (IS_DS && set.showCheats && set.dsLiveSplit) { liveSplitActive = true; liveSplitFocus = "cheat"; } syncLiveSplit(); }
            else if (it === "keymap") { ksel = 0; kmpage = 0; page = "keymap"; }
            else if (it === "prebuild") { startPrebuild(); page = "prebuild"; }
            else if (it === "backups") { try { backups = listBackups(); } catch (err) { backups = []; } bpage = 0; bsel = 0; page = "backups"; }
            else if (it === "msgAssist") { msel = 0; page = "msgAssist"; }
            else change(it, 1);
        }
        draw();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", e => {
        if (pageRepKey && String(e.key).toLowerCase() === pageRepKey) stopPageRepeat();
        if (!open || (isLiveSplitActive() && liveSplitFocus === "game")) { stopPageRepeat(); if (String(e.key).toLowerCase() === domKey(gmap.r1)) r1Held = false; return; }
        e.preventDefault(); e.stopImmediatePropagation();
    }, true);
    window.addEventListener("blur", () => { r1Held = false; stopPageRepeat(); });

    // one hint on the title screen + auto-load latest save when autosave is enabled
    const startAutoLoad = () => {
        if (!set.autosave || autoLoaded || !fs || !window.DataManager || !window.JsonEx) return;
        if (IS_MZ && DataManager.isGlobalInfoLoaded && !DataManager.isGlobalInfoLoaded()) {
            if (autoTries++ < 20) setTimeout(startAutoLoad, 100);
            return;
        }
        autoLoaded = true;
        let autoData = null;
        try {
            const f = autoSaveFile();
            if (f && fs.existsSync(f)) autoData = JsonEx.parse(fs.readFileSync(f, "utf8"));
        } catch (e) { autoData = null; }
        const ginfo = IS_MZ ? DataManager._globalInfo : (DataManager.loadGlobalInfo ? DataManager.loadGlobalInfo() : null);
        let latestId = 0, latestTime = 0;
        try {
            if (DataManager.latestSavefileId) latestId = DataManager.latestSavefileId() || 0;
            if (latestId > 0 && ginfo && ginfo[latestId]) latestTime = ginfo[latestId].timestamp || 0;
        } catch (e) { latestId = 0; latestTime = 0; }
        const autoTime = (autoData && autoData.contents && Number(autoData.time)) || 0;
        const enterMap = () => {
            if (window.AudioManager && AudioManager.stopAll) AudioManager.stopAll();
            if (window.$gamePlayer && window.$gameMap) {
                $gamePlayer.reserveTransfer($gameMap.mapId(), $gamePlayer.x, $gamePlayer.y);
                if ($gamePlayer.requestMapReload) $gamePlayer.requestMapReload();
            }
            SceneManager.goto(Scene_Map);
            if (window.$gameSystem && $gameSystem.onAfterLoad) $gameSystem.onAfterLoad();
            toast(L.autoLoaded);
        };
        if (autoData && autoData.contents && autoTime >= latestTime) {
            try {
                DataManager.createGameObjects();
                DataManager.extractSaveContents(autoData.contents);
                if (DataManager.correctDataErrors) DataManager.correctDataErrors();
                enterMap();
                return;
            } catch (e) { console.error("PocketMZ autoload", e); }
        }
        if (latestId > 0 && DataManager.loadGame) {
            try {
                const r = DataManager.loadGame(latestId);
                if (r && typeof r.then === "function") r.then(enterMap, e => console.error("PocketMZ autoload slot", e));
                else if (r) enterMap();
            } catch (e) { console.error("PocketMZ autoload slot", e); }
        }
    };
    const _titleStart = Scene_Title.prototype.start;
    Scene_Title.prototype.start = function() {
        _titleStart.apply(this, arguments);
        if (!hinted) {
            hinted = true;
            const h = document.createElement("div"); h.id = "pmzHint"; h.textContent = L.hint;
            document.body.appendChild(h);
            setTimeout(() => h.remove(), 5000);
        }
        startAutoLoad();
    };
    // Universal Port combos: Select + X toggles the PocketMZ menu, Select + Start quits.
    // On β, beta/pmzrun.js invokes PMZ_MENU.command("menu") directly; on NW.js, poll W3C Gamepad API.
    // When POCKETMZ_HANDHELD_HOTKEYS=1 (internal handheld mode), also connect to pocketmz-hotkeys.py on 127.0.0.1:9334.
    const VM_KEY = HANDHELD_HOTKEYS ? "F2+B" : "Select+L1";
    const HK = ui.startsWith("ja") ? { pause: "一時停止", resume: "再開", slowOn: "スロー：オン", slowOff: "スロー：オフ", ff: "早送り", shot: "スクリーンショット保存", shotFail: "スクリーンショット失敗", vol: "音量 ", vmouseOn: "仮想マウス：オン (" + VM_KEY + ")", vmouseOff: "仮想マウス：オフ" }
        : ui.startsWith("en") ? { pause: "Paused", resume: "Resumed", slowOn: "Slow motion: on", slowOff: "Slow motion: off", ff: "Fast forward", shot: "Screenshot saved", shotFail: "Screenshot failed", vol: "Volume ", vmouseOn: "Virtual mouse: On (" + VM_KEY + ")", vmouseOff: "Virtual mouse: Off" }
        : { pause: "暂停", resume: "继续", slowOn: "慢动作：开", slowOff: "慢动作：关", ff: "快进", shot: "截图已保存", shotFail: "截图失败", vol: "音量 ", vmouseOn: "虚拟鼠标模式：开 (" + VM_KEY + ")", vmouseOff: "虚拟鼠标模式：关" };
    const canPush = () => !!(window.SceneManager && SceneManager._scene && !SceneManager.isSceneChanging() && !sceneIs("Scene_Boot"));
    const hkLog = [];
    const command = line => {
        if (HANDHELD_HOTKEYS) {
            hkLog.push(line);
            if (hkLog.length > 40) hkLog.shift();
        }
        const [cmd, arg] = String(line || "").split(" ");
        if (cmd === "f2") {
            if (!HANDHELD_HOTKEYS) return;
            clearTimeout(f2Timer);
            if (arg === "1") { f2Held = true; if (window.Input) Input.clear(); }
            else f2Timer = setTimeout(() => { f2Held = false; }, 250);
            return;
        }
        if (cmd === "menu") { if (open) hide(); else show(); return; }
        if (cmd === "vmouse") {
            if (arg === undefined && globalThis.__pmzVmouse && typeof globalThis.__pmzVmouse.toggle === "function") {
                globalThis.__pmzVmouse.toggle();
                return;
            }
            toast(arg === "1" ? HK.vmouseOn : HK.vmouseOff);
            return;
        }
        if (cmd === "quit") { quitGame(); return; }
        if (cmd === "title") { if (!open && canPush() && !sceneIs("Scene_Title")) jumpToCleanTitle(); return; }
        if (!HANDHELD_HOTKEYS) return;
        if (cmd === "ff0") { ff = false; return; }
        if (cmd === "shot") { toast(arg ? HK.shot : HK.shotFail); return; }
        if (open) return;                                   // the rest only while playing
        if (cmd === "pause") { paused = !paused; toast(paused ? HK.pause : HK.resume); }
        else if (cmd === "slow") { slow = !slow; toast(slow ? HK.slowOn : HK.slowOff); }
        else if (cmd === "ff1" || cmd === "ff") { ff = true; toast(HK.ff); }
        else if (cmd === "fps") { set.showFps = !set.showFps; save("showFps"); fpsTick(); }
        else if (cmd === "vol+" || cmd === "vol_up" || cmd === "vol-" || cmd === "vol_down") {
            const delta = (cmd === "vol+" || cmd === "vol_up") ? 10 : -10;
            set.volume = Math.max(0, Math.min(100, set.volume + delta));
            applyVolume(); save("volume"); toast(HK.vol + set.volume + "%");
        }
        else if (cmd === "save") { if (canPush() && sceneIs("Scene_Map") && (!window.$gameParty || !$gameParty.inBattle())) { paused = false; SceneManager.push(Scene_Save); } }
        else if (cmd === "load") { if (canPush() && !sceneIs("Scene_Load")) { paused = false; SceneManager.push(Scene_Load); } }
    };
    if (HANDHELD_HOTKEYS && net) {
        let buf = "";
        const connect = () => {
            const sock = net.connect(9334, "127.0.0.1");
            sock.setEncoding("utf8");
            sock.on("data", d => {
                buf += d;
                let i;
                while ((i = buf.indexOf("\n")) >= 0) {
                    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
                    if (line) try { command(line); } catch (e) { console.error("PocketMZ hotkey", line, e); }
                }
            });
            sock.on("error", () => {});
            sock.on("close", () => { f2Held = false; buf = ""; const t = setTimeout(connect, 2000); if (t && t.unref) t.unref(); });
        };
        connect();
    }
    if (HANDHELD_HOTKEYS) {
        // F2 held: the game gets no keys (key-ups pass, so nothing stays pressed)
        window.addEventListener("keydown", e => {
            if (f2Held && !open) { e.preventDefault(); e.stopImmediatePropagation(); }
        }, true);
    }
    if (!HANDHELD_HOTKEYS && !window.pmz && navigator && typeof navigator.getGamepads === "function") {
        let prevMenuCombo = false, prevQuitCombo = false, prevTitleCombo = false;
        let prevSkipKey = false, prevAutoKey = false;
        const isW3CBtn = (g, idx) => !!(g && g.buttons && g.buttons[idx] && (g.buttons[idx].pressed || g.buttons[idx].value > 0.5));
        const matchW3CKey = (g, k) => {
            if (!k || k === "off") return false;
            const selBtn = isW3CBtn(g, 8);
            if (k === "r2") return !selBtn && isW3CBtn(g, 7);
            if (k === "l2") return !selBtn && isW3CBtn(g, 6);
            if (k === "select+r1") return selBtn && isW3CBtn(g, 5);
            if (k === "select+r2") return selBtn && isW3CBtn(g, 7);
            if (k === "select+l2") return selBtn && isW3CBtn(g, 6);
            return false;
        };
        setInterval(() => {
            let pads;
            try { pads = navigator.getGamepads(); } catch (e) { return; }
            if (!pads) return;
            let menuCombo = false, quitCombo = false, titleCombo = false;
            let skipNow = false, autoNow = false;
            for (let i = 0; i < pads.length; i++) {
                const g = pads[i];
                if (!g || !g.buttons || g.buttons.length < 10) continue;
                if (!open) {
                    if (matchW3CKey(g, set.skipToggleKey)) skipNow = true;
                    if (matchW3CKey(g, set.autoToggleKey)) autoNow = true;
                }
                const selBtn = !!(g.buttons[8] && g.buttons[8].pressed);
                if (!selBtn) continue;
                if (g.buttons[9] && g.buttons[9].pressed) quitCombo = true;
                if (g.buttons[2] && g.buttons[2].pressed) menuCombo = true;
                if (g.buttons[3] && g.buttons[3].pressed) titleCombo = true;
            }
            if (quitCombo && !prevQuitCombo) {
                if (window.Input) Input.clear();
                quitGame();
            } else if (menuCombo && !prevMenuCombo) {
                if (window.Input) Input.clear();
                command("menu");
            } else if (titleCombo && !prevTitleCombo) {
                if (window.Input) Input.clear();
                command("title");
            } else if (!open) {
                if (skipNow && !prevSkipKey) toggleSkipMode(true);
                else if (autoNow && !prevAutoKey) toggleAutoMode(true);
            }
            prevQuitCombo = quitCombo;
            prevMenuCombo = menuCombo;
            prevTitleCombo = titleCombo;
            prevSkipKey = skipNow;
            prevAutoKey = autoNow;
        }, 80);
    }

    const touchRowInGameFocus = idx => {
        if (!open) return false;
        if (page === "cheats") {
            const list = cheatItems();
            const it = list[idx];
            if (!it) return false;
            csel = idx;
            const instantKeys = new Set(["speed", "msgMode", "fullHeal", "godMode", "infMp", "dmgMult", "expMult", "goldMult", "noclip", "moveBoost", "noEncounter", "gold10k", "gold100k", "goldMax", "lv1", "lv5", "items10", "equips1"]);
            if (instantKeys.has(it.k)) {
                cheatChange(it.k, 1, !!it.act);
                draw();
                return true;
            }
            setLiveSplitFocus("cheat");
            cheatChange(it.k, 1, !!it.act);
            draw();
            return true;
        }
        if (page === "switches") {
            const { rows } = pagedMenuItems();
            const it = rows[idx];
            if (!it) return false;
            esel = idx;
            if (it.k === "sw") {
                toggleSwitch(it.id);
                draw();
                return true;
            }
        }
        setLiveSplitFocus("cheat");
        if (page === "vars" || page === "switches" || page === "items" || page === "favs" || page === "actors" || page === "actorParams") esel = idx;
        onKey({ key: "Enter", type: "keydown", preventDefault() {}, stopImmediatePropagation() {} });
        return true;
    };

    window.PMZ_MENU = { show, hide, settings: set, command, setLiveSplitFocus, toggleLiveSplitFocus, exitLiveSplit, touchRowInGameFocus, toggleRowFav, openJumpPage: openJumpPageNumpad, stepPage, startPageRepeat, stopPageRepeat, getGameKey, numpad: { press: numPress, open: openNumpad, tapIndex: i => { const ks = NUM_KEYS(); if (i >= 0 && i < ks.length) { numCur = i; numPress(ks[i].k); draw(); return true; } return false; }, value: numValue, clear: () => { numStr = ""; } }, state: () => ({ open, paused, slow, ff, f2Held, speed, page, cheatTab, esel, epage, varFilter, swFilter, itemCat, numStr, numCur, favCount: getGameFavs().length, gameKey: getGameKey(), liveSplitActive: isLiveSplitActive(), liveSplitFocus, isDS: IS_DS, handheldHotkeys: HANDHELD_HOTKEYS, log: hkLog.join(",") }) };
})();
