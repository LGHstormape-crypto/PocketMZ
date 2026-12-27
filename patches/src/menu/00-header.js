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
    const save = key => {
        if (key) diskSet[key] = set[key];
        if (!SETTINGS) return;
        try { fs.writeFileSync(SETTINGS + ".tmp", JSON.stringify(diskSet, null, 1)); fs.renameSync(SETTINGS + ".tmp", SETTINGS); } catch (e) {}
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
                    throw new Error("PMZ_SAVE_GUARD: refused empty overwrite: " + filePath);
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
            fs.writeFileSync(f + ".tmp", payload);
            fs.renameSync(f + ".tmp", f);
            return true;
        } catch (e) { console.error("PocketMZ autosave", e); return false; }
    };
    const quitGame = () => {
        doAutoSave();
        try { nw.App.quit(); } catch (err) { window.close(); }
    };
