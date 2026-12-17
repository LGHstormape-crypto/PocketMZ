#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..');
const MENU_SRC = fs.readFileSync(path.join(REPO, 'patches', 'PocketMZ_Menu.js'), 'utf8');

function makeElement(tag) {
    const el = {
        tagName: String(tag || 'div').toUpperCase(),
        id: '',
        className: '',
        textContent: '',
        hidden: false,
        dataset: {},
        children: [],
        style: { cssText: '' },
        listeners: {},
        appendChild(c) { this.children.push(c); return c; },
        get firstChild() { return this.children[0]; },
        remove() {},
        addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
        querySelector() { return null; },
        closest() { return null; },
        scrollIntoView() {},
    };
    return el;
}

function createSandbox(opts) {
    const isMZ = !!(opts && opts.isMZ);
    const isDS = !!(opts && opts.isDS);
    const tmpApp = (opts && opts.tmpApp) || fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-cheat-test-'));
    fs.mkdirSync(tmpApp, { recursive: true });
    if (opts && opts.preSettings) {
        fs.writeFileSync(path.join(tmpApp, 'pocketmz.json'), JSON.stringify(opts.preSettings), 'utf8');
    }
    const saveDir = path.join(tmpApp, isMZ ? 'save' : 'www', isMZ ? '' : 'save');
    fs.mkdirSync(saveDir, { recursive: true });
    fs.writeFileSync(path.join(saveDir, isMZ ? 'file0.rmmzsave' : 'file1.rpgsave'), '{"test":1}', 'utf8');

    const listeners = {};
    const doc = {
        head: makeElement('head'),
        body: makeElement('body'),
        createElement: makeElement,
    };

    function Game_Battler() {}
    Game_Battler.prototype.isActor = function() { return !!this._actor; };
    Game_Battler.prototype.isEnemy = function() { return !this._actor; };
    Game_Battler.prototype.deathStateId = function() { return 1; };
    Game_Battler.prototype.gainHp = function(v) { this.hp = Math.max(0, Math.min(this.mhp, this.hp + v)); };
    Game_Battler.prototype.addState = function(id) { this._states.push(id); };
    Game_Battler.prototype.gainMp = function(v) { this.mp = Math.max(0, Math.min(this.mmp, this.mp + v)); };

    function Game_BattlerBase() {}
    Game_BattlerBase.prototype.isActor = function() { return !!this._actor; };
    Game_BattlerBase.prototype.skillMpCost = function(s) { return (s && s.mpCost) || 0; };
    Game_BattlerBase.prototype.paySkillCost = function(s) { this._mp -= this.skillMpCost(s); };

    function Game_Action(subject) { this._subject = subject; }
    Game_Action.prototype.subject = function() { return this._subject; };
    Game_Action.prototype.executeDamage = function(target, value) {
        target.gainHp(-value);
    };

    function Game_Troop() {}
    Game_Troop.prototype.expTotal = function() { return 100; };
    Game_Troop.prototype.goldTotal = function() { return 50; };

    function Game_Player() { this._baseSpeed = 4; }
    Game_Player.prototype.isThrough = function() { return false; };
    Game_Player.prototype.realMoveSpeed = function() { return this._baseSpeed; };
    Game_Player.prototype.canEncounter = function() { return true; };

    function Window_Message() {
        this._showFast = false;
        this.pause = false;
        this._choiceWindow = { active: false };
        this._numberWindow = { active: false };
        this._itemWindow = { active: false };
    }
    if (isMZ) {
        Window_Message.prototype.updateShowFast = function() {};
    } else {
        Window_Message.prototype.updateMessage = function() {};
    }
    Window_Message.prototype.isTriggered = function() { return false; };

    function Scene_Title() {}
    Scene_Title.prototype.start = function() {};
    let refreshCount = 0;
    function Scene_Map() {
        this._goldWindow = { refresh() { refreshCount++; } };
        this._statusWindow = { refresh() { refreshCount++; } };
    }
    function Scene_Save() {}
    function Scene_Debug() {}

    let sceneUpdates = 0;
    let inputUpdates = 0;
    let sceneChanging = false;
    let onUpdateHook = null;

    const SceneManager = {
        _scene: new Scene_Map(),
        _sceneChanging: false,
        isSceneChanging() { return sceneChanging || this._sceneChanging; },
        goto(cls) { this._scene = new cls(); },
        push(cls) { this._pushed = cls; },
        updateScene() {
            sceneUpdates++;
            if (onUpdateHook) onUpdateHook(sceneUpdates);
        },
        updateInputData() { inputUpdates++; },
    };
    if (isMZ) {
        SceneManager.determineRepeatNumber = function() { return 1; };
    }

    const $gameMessage = {
        _choice: false,
        _number: false,
        _item: false,
        isChoice() { return this._choice; },
        isNumberInput() { return this._number; },
        isItemChoice() { return this._item; },
    };

    let mapRefreshCount = 0;
    const $gameMap = { requestRefresh() { mapRefreshCount++; } };
    const varData = {};
    const $gameVariables = {
        value(id) { return varData[id] || 0; },
        setValue(id, v) { varData[id] = v; },
    };
    const swData = {};
    const $gameSwitches = {
        value(id) { return !!swData[id]; },
        setValue(id, v) { swData[id] = !!v; },
    };
    const $dataSystem = {
        gameTitle: 'TestGame',
        variables: [null, '所持金', '', '雑魚フラグ', '好感度'],
        switches: [null, 'デバッグ', '', 'クリア済み'],
    };

    function Game_Party() {}
    Game_Party.prototype.maxGold = function() { return 99999999; };
    Game_Party.prototype.members = function() { return this._members; };
    Game_Party.prototype.allMembers = function() { return this._allMembers || this._members; };
    Game_Party.prototype.gold = function() { return this._gold; };
    Game_Party.prototype.gainGold = function(v) { this._gold = Math.max(0, Math.min(this.maxGold(), this._gold + v)); };
    Game_Party.prototype.inBattle = function() { return false; };
    Game_Party.prototype.maxItems = function() { return 9999; };
    Game_Party.prototype.numItems = function(it) { return (this._counts && this._counts[it.id]) || 0; };
    Game_Party.prototype.gainItem = function(it, qty) {
        this._gained.push({ id: it.id, name: it.name, qty });
        if (!this._counts) this._counts = {};
        this._counts[it.id] = Math.max(0, (this._counts[it.id] || 0) + qty);
    };

    const mkActor = (name, lv) => ({
        _name: name,
        level: lv,
        hp: 100,
        mp: 20,
        _params: [100, 20, 15, 10, 12, 10, 14, 8],
        name() { return this._name; },
        maxLevel() { return 99; },
        changeLevel(newLv) { this.level = newLv; },
        param(pid) { return this._params[pid] || 0; },
        addParam(pid, delta) { this._params[pid] = (this._params[pid] || 0) + delta; },
        setHp(v) { this.hp = v; },
        setMp(v) { this.mp = v; },
        recoverAll() { this._recovered = true; },
    });

    const $gameParty = new Game_Party();
    $gameParty._gold = 100;
    $gameParty._members = [mkActor('Hero', 3), mkActor('Mage', 5)];
    $gameParty._gained = [];
    $gameParty._counts = {};

    const sandbox = {
        console,
        Buffer,
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        process: {
            env: {
                POCKETMZ_APPDIR: tmpApp,
                POCKETMZ_SAVEDIR: saveDir,
                POCKETMZ_HANDHELD_HOTKEYS: '0',
                PMZ_DUAL_SCREEN: isDS ? '1' : '0',
                LANG: 'zh_CN.UTF-8',
            },
            exit() {},
        },
        require(id) {
            if (id === 'fs' || id === 'path') return require(id);
            return null;
        },
        navigator: { language: 'zh-CN' },
        document: doc,
        ConfigManager: { gkdFrameRate: 60, save() {} },
        AudioManager: { _volume: 100 },
        Input: { clear() {} },
        SceneManager,
        Scene_Title,
        Scene_Map,
        Scene_Save,
        Scene_Debug,
        Game_Battler,
        Game_BattlerBase,
        Game_Action,
        Game_Troop,
        Game_Player,
        Game_Party,
        Window_Message,
        $gameMessage,
        $gameParty,
        $gameMap,
        $gameSwitches,
        $gameVariables,
        $dataSystem,
        getMapRefreshCount: () => mapRefreshCount,
        resetMapRefreshCount: () => { mapRefreshCount = 0; },
        getRefreshCount: () => refreshCount,
        resetRefreshCount: () => { refreshCount = 0; },
        $dataItems: [
            null,
            { id: 1, name: 'Potion', itypeId: 1 },
            { id: 2, name: '', itypeId: 1 },
            { id: 3, name: '   ', itypeId: 1 },
            { id: 4, name: 'KeyItem', itypeId: 2 },
            { id: 5, name: 'Ether', itypeId: 1 },
        ],
        $dataWeapons: [
            null,
            { id: 1, name: 'Sword' },
            { id: 2, name: '' },
        ],
        $dataArmors: [
            null,
            { id: 1, name: '   ' },
            { id: 2, name: 'Shield' },
        ],
        Utils: isMZ ? { RPGMAKER_NAME: 'MZ' } : { RPGMAKER_NAME: 'MV' },
        addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
        removeEventListener() {},
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;

    vm.createContext(sandbox);
    vm.runInContext(MENU_SRC, sandbox, { filename: 'PocketMZ_Menu.js' });

    return {
        sandbox,
        tmpApp,
        saveDir,
        listeners,
        getSceneUpdates: () => sceneUpdates,
        resetSceneUpdates: () => { sceneUpdates = 0; },
        getInputUpdates: () => inputUpdates,
        resetInputUpdates: () => { inputUpdates = 0; },
        setSceneChanging: v => { sceneChanging = v; },
        setOnUpdateHook: fn => { onUpdateHook = fn; },
        cleanup: () => { fs.rmSync(tmpApp, { recursive: true, force: true }); },
    };
}

function testBattleExploreAndItems(isMZ) {
    const ctx = createSandbox({ isMZ });
    try {
        const { sandbox } = ctx;
        const { PMZ_CHEATS, Game_Battler, Game_BattlerBase, Game_Action, Game_Troop, Game_Player } = sandbox;
        const c = PMZ_CHEATS.state;

        // 1. godMode: actor immune to damage & states; enemy takes normal damage & states
        const actor = new Game_Battler();
        actor._actor = true; actor.hp = 100; actor.mhp = 100; actor._states = [];
        const enemy = new Game_Battler();
        enemy._actor = false; enemy.hp = 100; enemy.mhp = 100; enemy._states = [];

        c.godMode = true;
        actor.gainHp(-50);
        actor.addState(actor.deathStateId());
        assert.strictEqual(actor.hp, 100, 'godMode should prevent actor HP loss');
        assert.strictEqual(actor._states.length, 0, 'godMode should prevent death state on actor');

        enemy.gainHp(-30);
        enemy.addState(enemy.deathStateId());
        assert.strictEqual(enemy.hp, 70, 'godMode must not protect enemy');
        assert.deepStrictEqual(enemy._states, [1], 'godMode must allow death state on enemy');

        // 2. infMp: actor MP cost skipped, enemy pays MP
        const actorBase = new Game_BattlerBase();
        actorBase._actor = true; actorBase._mp = 50;
        const enemyBase = new Game_BattlerBase();
        enemyBase._actor = false; enemyBase._mp = 50;
        c.infMp = true;
        actorBase.paySkillCost({ mpCost: 15 });
        enemyBase.paySkillCost({ mpCost: 15 });
        assert.strictEqual(actorBase._mp, 50, 'infMp should prevent actor MP consumption');
        assert.strictEqual(enemyBase._mp, 35, 'infMp must not apply to enemy');

        // 3. dmgMult & one-hit kill (actor -> enemy positive damage only)
        const actFromActor = new Game_Action(actor);
        const actFromEnemy = new Game_Action(enemy);
        c.godMode = false;
        c.dmgMult = 5;
        enemy.hp = 100;
        actFromActor.executeDamage(enemy, 10);
        assert.strictEqual(enemy.hp, 50, '5x damage should multiply actor->enemy damage');

        actor.hp = 100;
        actFromEnemy.executeDamage(actor, 10);
        assert.strictEqual(actor.hp, 90, 'dmgMult must not amplify enemy->actor damage');

        // Healing (negative damage) must not be amplified
        enemy.hp = 50;
        actFromActor.executeDamage(enemy, -10);
        assert.strictEqual(enemy.hp, 60, 'dmgMult must not amplify healing');

        // One-hit kill
        c.dmgMult = 999999;
        enemy.hp = 5000; enemy.mhp = 5000;
        actFromActor.executeDamage(enemy, 1);
        assert.strictEqual(enemy.hp, 0, 'one-hit kill should drop enemy HP to 0');

        // 4. expMult & goldMult
        const troop = new Game_Troop();
        c.expMult = 5;
        c.goldMult = 10;
        assert.strictEqual(troop.expTotal(), 500);
        assert.strictEqual(troop.goldTotal(), 500);

        // 5. noclip, noEncounter, moveBoost clamped <= 6
        const player = new Game_Player();
        c.noclip = true;
        c.noEncounter = true;
        c.moveBoost = 2;
        assert.strictEqual(player.isThrough(), true);
        assert.strictEqual(player.canEncounter(), false);
        assert.strictEqual(player.realMoveSpeed(), 6);
        player._baseSpeed = 5;
        assert.strictEqual(player.realMoveSpeed(), 6, 'realMoveSpeed must clamp <= 6');

        // 6. grantConsumables & grantEquips filter empty placeholders & non-consumables
        const cntC = PMZ_CHEATS.actions.grantConsumables(10);
        const cntE = PMZ_CHEATS.actions.grantEquips(1);
        assert.strictEqual(cntC, 2, 'Only Potion & Ether should be granted');
        assert.strictEqual(cntE, 2, 'Only Sword & Shield should be granted');
        assert.deepStrictEqual(
            sandbox.$gameParty._gained.map(g => g.name),
            ['Potion', 'Ether', 'Sword', 'Shield']
        );
    } finally {
        ctx.cleanup();
    }
}

function testLogicSpeedMV() {
    const ctx = createSandbox({ isMZ: false });
    try {
        const { sandbox } = ctx;
        const { PMZ_CHEATS, PMZ_MENU, SceneManager } = sandbox;

        PMZ_CHEATS.setSpeed(3);
        ctx.resetSceneUpdates();
        SceneManager.updateScene();
        assert.strictEqual(ctx.getSceneUpdates(), 3, 'MV 3x speed should updateScene 3 times');

        // Menu open pauses updateScene & updateInputData
        PMZ_MENU.show();
        ctx.resetSceneUpdates();
        ctx.resetInputUpdates();
        SceneManager.updateScene();
        SceneManager.updateInputData();
        assert.strictEqual(ctx.getSceneUpdates(), 0, 'MV speed must pause while menu is open');
        assert.strictEqual(ctx.getInputUpdates(), 0, 'MV input must pause while menu is open');
        PMZ_MENU.hide();

        // Mid-loop scene change aborts remaining steps safely
        ctx.resetSceneUpdates();
        ctx.setOnUpdateHook(n => { if (n === 1) ctx.setSceneChanging(true); });
        SceneManager.updateScene();
        assert.strictEqual(ctx.getSceneUpdates(), 1, 'MV speed loop must abort when scene starts changing');

        // Null _scene aborts safely
        ctx.setSceneChanging(false);
        ctx.setOnUpdateHook(n => { if (n === 2) SceneManager._scene = null; });
        ctx.resetSceneUpdates();
        SceneManager.updateScene();
        assert.strictEqual(ctx.getSceneUpdates(), 2, 'MV speed loop must abort when _scene becomes null');
    } finally {
        ctx.cleanup();
    }
}

function testLogicSpeedMZ() {
    const ctx = createSandbox({ isMZ: true });
    try {
        const { sandbox } = ctx;
        const { PMZ_CHEATS, PMZ_MENU, SceneManager, Scene_Map } = sandbox;

        PMZ_CHEATS.setSpeed(4);
        assert.strictEqual(SceneManager.determineRepeatNumber(), 4, 'MZ 4x speed should return 4 repeat steps');

        PMZ_MENU.show();
        assert.strictEqual(SceneManager.determineRepeatNumber(), 0, 'MZ speed must pause while menu is open');
        PMZ_MENU.hide();

        // Boot/transition frame with _scene === null must pass through base repeat (>= 1) so changeScene() runs!
        SceneManager._scene = null;
        assert.strictEqual(SceneManager.determineRepeatNumber(), 1, 'MZ must pass through base repeat when _scene is null (1x/4x)');
        PMZ_CHEATS.setSpeed(1);
        assert.strictEqual(SceneManager.determineRepeatNumber(), 1, 'MZ must pass through base repeat when _scene is null (1x)');

        // Simulate real MZ updateMain loop: determineRepeatNumber -> changeScene -> updateScene
        let booted = false;
        let nextScene = function Scene_Boot() { booted = true; };
        const updateMain = () => {
            const n = SceneManager.determineRepeatNumber();
            for (let i = 0; i < n; i++) {
                if (nextScene) {
                    SceneManager._scene = new nextScene();
                    nextScene = null;
                }
                SceneManager.updateScene();
            }
        };
        PMZ_CHEATS.setSpeed(4);
        updateMain();
        assert.strictEqual(booted, true, 'MZ updateMain must instantiate Scene_Boot even at 4x');
        assert.ok(SceneManager._scene, 'MZ _scene must be non-null after first updateMain');
        SceneManager._scene = new Scene_Map();
        assert.strictEqual(SceneManager.determineRepeatNumber(), 4);
    } finally {
        ctx.cleanup();
    }
}

function testDialogueFastForward(isMZ) {
    const ctx = createSandbox({ isMZ });
    try {
        const { sandbox } = ctx;
        const { PMZ_CHEATS, Window_Message, $gameMessage } = sandbox;
        const wm = new Window_Message();
        wm.pause = true;
        PMZ_CHEATS.state.fastForward = true;

        // Normal message advances
        if (isMZ) wm.updateShowFast(); else wm.updateMessage();
        assert.strictEqual(wm._showFast, true);
        assert.strictEqual(wm.isTriggered(), true);

        // ChoiceList active stops fast-forward
        wm._showFast = false;
        wm._choiceWindow.active = true;
        if (isMZ) wm.updateShowFast(); else wm.updateMessage();
        assert.strictEqual(wm._showFast, false);
        assert.strictEqual(wm.isTriggered(), false);

        // NumberInput active stops fast-forward
        wm._choiceWindow.active = false;
        wm._numberWindow.active = true;
        if (isMZ) wm.updateShowFast(); else wm.updateMessage();
        assert.strictEqual(wm._showFast, false);
        assert.strictEqual(wm.isTriggered(), false);

        // $gameMessage.isChoice() stops fast-forward even before choiceWindow activates
        wm._numberWindow.active = false;
        $gameMessage._choice = true;
        if (isMZ) wm.updateShowFast(); else wm.updateMessage();
        assert.strictEqual(wm._showFast, false);
        assert.strictEqual(wm.isTriggered(), false);
    } finally {
        ctx.cleanup();
    }
}

async function testPreCheatSnapshot() {
    const ctx = createSandbox({ isMZ: true });
    try {
        const { sandbox, tmpApp } = ctx;
        const { PMZ_CHEATS } = sandbox;
        let snapCount = 0;
        let lastDir = null;
        await new Promise(resolve => {
            PMZ_CHEATS._onPreCheat = dir => {
                snapCount++;
                lastDir = dir;
                resolve();
            };
            PMZ_CHEATS.actions.addGold(10000);
        });
        assert.strictEqual(snapCount, 1);
        assert.ok(lastDir && lastDir.endsWith('-pre-cheat'));
        assert.strictEqual(PMZ_CHEATS.isPreCheatDone(), true);
        assert.ok(fs.existsSync(path.join(lastDir, 'file0.rmmzsave')), 'pre-cheat snapshot should copy save files');

        // Repeated mutations must NOT create another pre-cheat snapshot
        PMZ_CHEATS.actions.addPartyLevel(1);
        PMZ_CHEATS.actions.grantConsumables(10);
        await new Promise(r => setTimeout(r, 30));
        assert.strictEqual(snapCount, 1, 'pre-cheat snapshot must trigger only once per session');
        const dirs = fs.readdirSync(path.join(tmpApp, 'save-backups'));
        assert.strictEqual(dirs.length, 1);
    } finally {
        ctx.cleanup();
    }
}

function testMenuCheatSubmenuNavigation() {
    const ctx = createSandbox({ isMZ: false, preSettings: { showCheats: true } });
    try {
        const { sandbox, listeners } = ctx;
        const sendKey = k => {
            for (const fn of (listeners.keydown || [])) {
                fn({ key: k, type: 'keydown', preventDefault() {}, stopImmediatePropagation() {} });
            }
        };
        sandbox.PMZ_MENU.show();
        assert.strictEqual(sandbox.PMZ_MENU.state().open, true);
        // Move down to "cheats" (index 1) and enter -> Tab 0 is now Resources!
        sendKey('ArrowDown');
        sendKey('Enter');
        assert.strictEqual(sandbox.PMZ_MENU.state().page, 'cheats');
        assert.strictEqual(sandbox.PMZ_MENU.state().cheatTab, 0);

        // Open custom gold numpad (index 1 in Tab 0)
        sendKey('ArrowDown');
        sendKey('Enter');
        assert.strictEqual(sandbox.PMZ_MENU.state().page, 'numpad');
        // Test numpad input: 5, 00, x10k -> 5,000,000 -> backspace -> 500,000 -> clear -> 5 -> x100m -> 500,000,000
        sandbox.PMZ_MENU.numpad.press('5');
        sandbox.PMZ_MENU.numpad.press('00');
        assert.strictEqual(sandbox.PMZ_MENU.numpad.value(), 500);
        sandbox.PMZ_MENU.numpad.press('x10k');
        assert.strictEqual(sandbox.PMZ_MENU.numpad.value(), 5000000);
        sandbox.PMZ_MENU.numpad.press('back');
        assert.strictEqual(sandbox.PMZ_MENU.numpad.value(), 500000);
        sandbox.PMZ_MENU.numpad.press('clear');
        assert.strictEqual(sandbox.PMZ_MENU.numpad.value(), 0);
        sandbox.PMZ_MENU.numpad.press('5');
        sandbox.PMZ_MENU.numpad.press('x100m');
        assert.strictEqual(sandbox.PMZ_MENU.numpad.value(), 500000000);
        // Overflow clamp to 999,999,999,999
        sandbox.PMZ_MENU.numpad.press('x10k');
        assert.strictEqual(sandbox.PMZ_MENU.numpad.value(), 999999999999);
        // Cancel back to cheats
        sendKey('Escape');
        assert.strictEqual(sandbox.PMZ_MENU.state().page, 'cheats');

        // Switch to Tab 2 (Battle & Survival) via PageDown x2
        sendKey('PageDown');
        sendKey('PageDown');
        assert.strictEqual(sandbox.PMZ_MENU.state().cheatTab, 2);
        // Toggle godMode (tab 2: 0=_tab, 1=fullHeal, 2=godMode)
        sendKey('ArrowDown');
        sendKey('ArrowDown');
        sendKey('Enter');
        assert.strictEqual(sandbox.PMZ_CHEATS.state.godMode, true);
        // Back to main then close
        sendKey('Escape');
        assert.strictEqual(sandbox.PMZ_MENU.state().page, 'main');
        sendKey('Escape');
        assert.strictEqual(sandbox.PMZ_MENU.state().open, false);
    } finally {
        ctx.cleanup();
    }
}

function testLargeGoldAndWindowRefresh() {
    const ctx = createSandbox({ isMZ: false });
    try {
        const { sandbox } = ctx;
        const { PMZ_CHEATS, $gameParty, SceneManager, Scene_Debug } = sandbox;
        sandbox.resetRefreshCount();

        // 500,000,000 exceeds default maxGold (99,999,999) and must not be truncated
        PMZ_CHEATS.actions.setGold(500000000);
        assert.strictEqual($gameParty.gold(), 500000000, 'setGold must bypass 99,999,999 maxGold');
        assert.ok(sandbox.getRefreshCount() >= 2, 'Scene windows must be refreshed after gold edit');

        // 999,999,999,999 via addGold
        PMZ_CHEATS.actions.setGold(0);
        PMZ_CHEATS.actions.addGold(999999999999);
        assert.strictEqual($gameParty.gold(), 999999999999, 'addGold must support 12-digit cap');

        // Fallback to allMembers() when members() is empty
        $gameParty._allMembers = [$gameParty._members[0]];
        $gameParty._members = [];
        const okLv = PMZ_CHEATS.actions.addPartyLevel(2);
        assert.strictEqual(okLv, true, 'addPartyLevel must fall back to allMembers()');
        assert.strictEqual($gameParty._allMembers[0].level, 5);

        // Custom variable currency game can jump to Scene_Debug
        assert.strictEqual(PMZ_CHEATS.actions.openDebug(), true);
        assert.strictEqual(SceneManager._pushed, Scene_Debug);
    } finally {
        ctx.cleanup();
    }
}

function testOverlayAndDualscreenNumpad() {
    const ctx = createSandbox({ isMZ: false, preSettings: { showCheats: true } });
    try {
        const { sandbox } = ctx;
        const { document: doc, PMZ_MENU, $gameParty } = sandbox;
        doc.getElementById = id => (doc.body.children || []).find(c => c.id === id) || null;
        doc.createElement = tag => {
            if (String(tag).toLowerCase() === 'canvas') {
                const drawnTexts = [];
                const cctx = {
                    font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: 'left', textBaseline: 'middle', globalAlpha: 1,
                    beginPath() {}, roundRect() {}, rect() {}, clip() {}, save() {}, restore() {},
                    fill() {}, stroke() {}, fillRect() {}, strokeRect() {}, clearRect() {},
                    measureText: t => ({ width: String(t || '').length * 8 }),
                    fillText(t) { drawnTexts.push(String(t)); },
                    _drawnTexts: drawnTexts,
                };
                return { width: 640, height: 480, getContext: () => cctx, _ctx: cctx };
            }
            return makeElement(tag);
        };

        const overlayMod = require(path.join(REPO, 'beta', 'overlay.js'));
        const ov = overlayMod.create({ doc, W: 640, H: 480 });

        // Open menu -> cheats (Tab 0 = Resources) -> customGold (index 1) -> numpad
        PMZ_MENU.show();
        const sendKey = k => {
            for (const fn of (ctx.listeners.keydown || [])) {
                fn({ key: k, type: 'keydown', preventDefault() {}, stopImmediatePropagation() {} });
            }
        };
        sendKey('ArrowDown');
        sendKey('Enter');
        sendKey('ArrowDown');
        sendKey('Enter');
        assert.strictEqual(PMZ_MENU.state().page, 'numpad');

        // 1. Verify Beta single-screen overlay.js renders numpad & collects hitTargets
        const res = ov.update();
        assert.strictEqual(res, 'draw');
        const ovTexts = ov.canvas._ctx._drawnTexts;
        assert.ok(ovTexts.some(t => t.includes('100')), 'overlay must draw current gold');
        for (const label of ['1', '00', '×1万', '×1亿', '退格', '清空', '增加 (+)', '设为 (=)', '取消']) {
            assert.ok(ovTexts.includes(label), 'overlay must draw numpad key ' + label);
        }
        assert.strictEqual(ov.hitTargets.length, 18, 'overlay must expose 18 clickable numpad hitTargets');

        // Simulate touch/click via overlay hitTargets: 5 -> x1亿 -> 设为 (=)
        const clickLabel = lbl => {
            const idx = ov.hitTargets.findIndex(h => h.el && h.el.textContent === lbl);
            assert.ok(idx >= 0, 'hitTarget missing for ' + lbl);
            ov.hitTargets[idx].el.click();
        };
        // Patch makeElement.click() support if not present
        for (const h of ov.hitTargets) {
            if (typeof h.el.click !== 'function') h.el.click = () => { if (h.el.onclick) h.el.onclick({}); };
        }
        clickLabel('5');
        clickLabel('×1亿');
        clickLabel('设为 (=)');
        assert.strictEqual($gameParty.gold(), 500000000, 'overlay hitTarget click must set gold to 500,000,000');
        assert.strictEqual(PMZ_MENU.state().page, 'cheats');

        // 2. Verify BananaOS Mode D (45-dualscreen.js) parses, draws, and handles touch on numpad
        sendKey('Enter'); // re-enter numpad
        assert.strictEqual(PMZ_MENU.state().page, 'numpad');
        const dsSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '45-dualscreen.js'), 'utf8');
        const dsTexts = [];
        const dsSandbox = {
            DUAL_W: 1024, DUAL_PANEL_H: 768, DUAL_TOUCH_DEADZONE_PX: 12,
            doc, window: sandbox,
            isMenuOpen: () => PMZ_MENU.state().open,
            nowMs: () => 1000,
            fireKey: (t, code) => {
                if (t !== 'keydown') return;
                const map = { 13: 'Enter', 27: 'Escape', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown' };
                if (map[code]) sendKey(map[code]);
            },
            dualState: {
                active: true, mode: 'D1', menuWasOpen: true, menuRows: [], menuScroll: 0,
                dirty: false, forceFrames: 0,
                ctx: {
                    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: 'left',
                    clearRect() {}, fillRect() {}, strokeRect() {},
                    fillText(t) { dsTexts.push(String(t)); },
                },
            },
            dualSetMode() {},
        };
        const fnExtract = (name) => {
            const re = new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`);
            const m = re.exec(dsSrc);
            assert.ok(m, 'missing function ' + name + ' in 45-dualscreen.js');
            return m[0];
        };
        vm.createContext(dsSandbox);
        vm.runInContext(
            [fnExtract('dualReadDomText'), fnExtract('dualParseMenuDom'), fnExtract('dualMenuTapKey'), fnExtract('dualHandleMenuTouch'), fnExtract('dualRedrawCanvas')].join('\n'),
            dsSandbox
        );
        const parsed = dsSandbox.dualParseMenuDom();
        assert.strictEqual(parsed.numbtns.length, 18, 'dualParseMenuDom must parse 18 numpad buttons');
        dsSandbox.dualRedrawCanvas();
        assert.ok(dsTexts.includes('×1万') && dsTexts.includes('设为 (=)'), 'dualRedrawCanvas must draw numpad grid');

        // Tap cell (0,0)='1', (1,5)='00', (0,5)='×1万', (2,4)='设为 (=)' -> 100 * 10000 = 1,000,000
        const tapCell = (row, col) => {
            const cols = 6, gap = 10, x0 = 20, y0 = 194, cellW = Math.floor((1024 - 40 - gap * (cols - 1)) / cols), cellH = 112;
            const cx = x0 + col * (cellW + gap) + 20, cy = y0 + row * (cellH + gap) + 20;
            dsSandbox.dualHandleMenuTouch({ type: 'touchstart', x: cx, y: cy });
            dsSandbox.dualHandleMenuTouch({ type: 'touchend', x: cx, y: cy });
        };
        tapCell(0, 0);
        tapCell(1, 5);
        tapCell(0, 5);
        tapCell(2, 4);
        assert.strictEqual($gameParty.gold(), 1000000, 'Mode D touch on numpad must set gold to 1,000,000');
        assert.strictEqual(PMZ_MENU.state().page, 'cheats');
    } finally {
        ctx.cleanup();
    }
}

function testPhase2EditorsAndDualQuickBar() {
    const ctx = createSandbox({ isMZ: false, preSettings: { showCheats: true, dsQuickBar: true } });
    try {
        const { sandbox, listeners } = ctx;
        const { PMZ_MENU, PMZ_CHEATS, $gameVariables, $gameSwitches, $gameParty, $dataItems } = sandbox;
        const sendKey = k => {
            for (const fn of (listeners.keydown || [])) {
                fn({ key: k, type: 'keydown', preventDefault() {}, stopImmediatePropagation() {} });
            }
        };

        // 1. Variable editor: select "所持金" (#1), set to 500,000,000 via generic numpad + verify pre-cheat & map refresh
        sandbox.resetMapRefreshCount();
        PMZ_MENU.show();
        sendKey('ArrowDown'); // cheats
        sendKey('Enter');
        sendKey('ArrowDown'); // customGold (1)
        sendKey('ArrowDown'); // favs (2)
        sendKey('ArrowDown'); // varEdit (3)
        sendKey('Enter');
        assert.strictEqual(PMZ_MENU.state().page, 'vars');
        assert.strictEqual(PMZ_MENU.state().varFilter, 'common');
        sendKey('ArrowDown'); // _page (1)
        sendKey('ArrowDown'); // #1 所持金 (2)
        sendKey('Enter');
        assert.strictEqual(PMZ_MENU.state().page, 'numpad');
        PMZ_MENU.numpad.press('5');
        PMZ_MENU.numpad.press('x100m');
        PMZ_MENU.numpad.press('set');
        assert.strictEqual($gameVariables.value(1), 500000000, 'variable #1 所持金 must be set to 500,000,000');
        assert.ok(sandbox.getMapRefreshCount() >= 1, 'setVariable must call $gameMap.requestRefresh()');
        assert.strictEqual(PMZ_MENU.state().page, 'vars');
        sendKey('Escape'); // back to cheats

        // 2. Switch editor: toggle #1 デバッグ ON, filter to "ON only"
        sendKey('ArrowDown'); // swEdit (3)
        sendKey('Enter');
        assert.strictEqual(PMZ_MENU.state().page, 'switches');
        sendKey('ArrowDown'); // _page (1)
        sendKey('ArrowDown'); // #1 デバッグ (2)
        sendKey('Enter');
        assert.strictEqual($gameSwitches.value(1), true, 'switch #1 must toggle ON');
        sendKey('ArrowUp');
        sendKey('ArrowUp'); // _filter (0)
        sendKey('Enter');
        assert.strictEqual(PMZ_MENU.state().swFilter, 'on', 'switch filter must switch to ON only');
        sendKey('Escape'); // back to cheats

        // 3. Item editor: add 5 Potion (#1) then set to 0 to remove
        sendKey('ArrowDown'); // itemEdit (4)
        sendKey('Enter');
        assert.strictEqual(PMZ_MENU.state().page, 'items');
        sendKey('ArrowDown'); // _page (1)
        sendKey('ArrowDown'); // #1 Potion (2)
        sendKey('Enter');
        assert.strictEqual(PMZ_MENU.state().page, 'numpad');
        PMZ_MENU.numpad.press('5');
        PMZ_MENU.numpad.press('add');
        assert.strictEqual($gameParty.numItems($dataItems[1]), 5, 'Potion count must be 5');
        sendKey('Enter'); // re-open numpad for #1 Potion
        PMZ_MENU.numpad.press('clear');
        PMZ_MENU.numpad.press('set');
        assert.strictEqual($gameParty.numItems($dataItems[1]), 0, 'setting item count to 0 must remove all items');
        sendKey('Escape'); // back to cheats

        // 4. Actor stats editor: set Hero level=50 & ATK=999 via addParam delta
        sendKey('ArrowDown'); // actorEdit (5)
        sendKey('Enter');
        assert.strictEqual(PMZ_MENU.state().page, 'actors');
        sendKey('Enter'); // Hero
        assert.strictEqual(PMZ_MENU.state().page, 'actorParams');
        sendKey('Enter'); // Level
        PMZ_MENU.numpad.press('5');
        PMZ_MENU.numpad.press('0');
        PMZ_MENU.numpad.press('set');
        assert.strictEqual($gameParty.allMembers()[0].level, 50);
        sendKey('ArrowDown'); // MHP (1)
        sendKey('ArrowDown'); // MMP (2)
        sendKey('ArrowDown'); // ATK (3)
        sendKey('Enter');
        PMZ_MENU.numpad.press('9');
        PMZ_MENU.numpad.press('9');
        PMZ_MENU.numpad.press('9');
        PMZ_MENU.numpad.press('set');
        assert.strictEqual($gameParty.allMembers()[0].param(2), 999, 'ATK must be set to 999 via addParam delta');
        PMZ_MENU.hide();

        // 5. Dualscreen Mode A quick bar (45-dualscreen.js)
        const dsSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '45-dualscreen.js'), 'utf8');
        const dsSandbox = {
            DUAL_W: 1024, DUAL_PANEL_H: 768,
            DUAL_BTN_COUNT: 5, DUAL_BTN_PAD: 16, DUAL_BTN_GAP: 12, DUAL_BTN_W: 190,
            DUAL_BAR_Y: 768 - 124, DUAL_QUICK_Y: 768 - 124 - 78, DUAL_QUICK_H: 64,
            PMZ_CHEATS,
            dualState: { speed: 1, dirty: false, forceFrames: 0 },
        };
        const fnExtract = name => {
            const re = new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`);
            const m = re.exec(dsSrc);
            assert.ok(m, 'missing ' + name);
            return m[0];
        };
        vm.createContext(dsSandbox);
        vm.runInContext([fnExtract('dualHitQuickA'), fnExtract('dualTriggerQuickA')].join('\n'), dsSandbox);
        assert.strictEqual(dsSandbox.dualHitQuickA(50, dsSandbox.DUAL_QUICK_Y + 20), 0);
        dsSandbox.dualTriggerQuickA(0); // 1x -> 2x
        assert.strictEqual(PMZ_CHEATS.getSpeed(), 2);
        dsSandbox.dualTriggerQuickA(1); // fastForward on
        assert.strictEqual(PMZ_CHEATS.state.fastForward, true);
        dsSandbox.dualTriggerQuickA(2); // godMode on
        assert.strictEqual(PMZ_CHEATS.state.godMode, true);
        dsSandbox.dualTriggerQuickA(3); // noclip on
        assert.strictEqual(PMZ_CHEATS.state.noclip, true);
        $gameParty.allMembers()[0]._recovered = false;
        dsSandbox.dualTriggerQuickA(4); // fullHeal
        assert.strictEqual($gameParty.allMembers()[0]._recovered, true);
    } finally {
        ctx.cleanup();
    }
}

function testShowCheatsAndDsLiveSplit() {
    // 1. Default showCheats=false hides cheats entry & non-DS hides dsQuickBar/dsLiveSplit
    const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-persist-test-'));
    try {
        const ctx1 = createSandbox({ isMZ: false, isDS: false, tmpApp: sharedDir });
        const { sandbox: s1, listeners: l1 } = ctx1;
        s1.PMZ_MENU.show();
        const box1 = s1.document.body.children.find(c => c.id === 'pmzMenu').children[0];
        const rowLabels1 = [];
        const collectLabels = el => {
            if (!el) return;
            if (el.className && String(el.className).includes('row')) {
                rowLabels1.push(el.children && el.children[0] ? el.children[0].textContent : '');
            }
            for (const ch of (el.children || [])) collectLabels(ch);
        };
        collectLabels(box1);
        assert.ok(!rowLabels1.includes('辅助 / 金手指'), 'cheats must be hidden by default when showCheats=false');
        assert.ok(rowLabels1.includes('显示金手指'), 'showCheats toggle must appear in main menu');
        assert.ok(!rowLabels1.includes('下屏快捷栏') && !rowLabels1.includes('双屏金手指同显'), 'DS options must not appear on non-DS');

        // Toggle showCheats ON and verify persistence across reload
        const scIdx = rowLabels1.indexOf('显示金手指');
        assert.ok(scIdx >= 0);
        const sendKey1 = k => { for (const fn of (l1.keydown || [])) fn({ key: k, type: 'keydown', preventDefault() {}, stopImmediatePropagation() {} }); };
        for (let i = 0; i < scIdx; i++) sendKey1('ArrowDown');
        sendKey1('Enter');
        assert.strictEqual(s1.PMZ_MENU.settings.showCheats, true);
        s1.PMZ_MENU.hide();

        // Reload in DS mode with same pocketmz.json
        const ctx2 = createSandbox({ isMZ: false, isDS: true, tmpApp: sharedDir });
        const { sandbox: s2, listeners: l2 } = ctx2;
        assert.strictEqual(s2.PMZ_MENU.settings.showCheats, true, 'showCheats must persist across restarts');
        s2.PMZ_MENU.show();
        const box2 = s2.document.body.children.find(c => c.id === 'pmzMenu').children[0];
        const rowLabels2 = [];
        const collectLabels2 = el => {
            if (!el) return;
            if (el.className && String(el.className).includes('row')) rowLabels2.push(el.children && el.children[0] ? el.children[0].textContent : '');
            for (const ch of (el.children || [])) collectLabels2(ch);
        };
        collectLabels2(box2);
        assert.ok(rowLabels2.includes('辅助 / 金手指'), 'cheats must show when showCheats=true');
        assert.ok(rowLabels2.includes('下屏快捷栏') && rowLabels2.includes('双屏金手指同显'), 'DS options must appear on DS');

        // Enable dsLiveSplit
        const sendKey2 = k => { for (const fn of (l2.keydown || [])) fn({ key: k, type: 'keydown', preventDefault() {}, stopImmediatePropagation() {} }); };
        const lsIdx = rowLabels2.indexOf('双屏金手指同显');
        for (let i = 0; i < lsIdx; i++) sendKey2('ArrowDown');
        sendKey2('Enter');
        assert.strictEqual(s2.PMZ_MENU.settings.dsLiveSplit, true);

        // Navigate back to cheats (index 1) and enter -> liveSplitActive=true, focus='cheat'
        for (let i = 0; i < lsIdx - 1; i++) sendKey2('ArrowUp');
        sendKey2('Enter');
        assert.strictEqual(s2.PMZ_MENU.state().liveSplitActive, true);
        assert.strictEqual(s2.PMZ_MENU.state().liveSplitFocus, 'cheat');

        // Game must NOT pause while liveSplitActive=true (both 'cheat' and 'game' focus)
        ctx2.resetSceneUpdates();
        s2.SceneManager.updateScene();
        assert.strictEqual(ctx2.getSceneUpdates(), 1, 'MV game loop must NOT pause during DS live split');

        // In 'cheat' focus, keydown is consumed by menu (preventDefault called)
        let defPrev = false;
        for (const fn of (l2.keydown || [])) fn({ key: 'ArrowDown', type: 'keydown', preventDefault() { defPrev = true; }, stopImmediatePropagation() {} });
        assert.strictEqual(defPrev, true, 'cheat focus must consume keys');

        // Pressing Escape on root cheats page switches focus to 'game' instead of closing
        sendKey2('Escape');
        assert.strictEqual(s2.PMZ_MENU.state().liveSplitActive, true);
        assert.strictEqual(s2.PMZ_MENU.state().liveSplitFocus, 'game');

        // In 'game' focus, keydown is NOT consumed by menu (passes through to game), and game loop still runs
        defPrev = false;
        for (const fn of (l2.keydown || [])) fn({ key: 'ArrowDown', type: 'keydown', preventDefault() { defPrev = true; }, stopImmediatePropagation() {} });
        assert.strictEqual(defPrev, false, 'game focus must pass keys through to game');

        // Instant touch on bottom menu in 'game' focus executes action & keeps focus='game'
        s2.PMZ_MENU.touchRowInGameFocus(7); // gold10k in Tab 0
        assert.strictEqual(s2.$gameParty.gold(), 10100);
        assert.strictEqual(s2.PMZ_MENU.state().liveSplitFocus, 'game', 'instant touch must keep game focus');

        // Toggle focus back to 'cheat' and exitLiveSplit
        s2.PMZ_MENU.toggleLiveSplitFocus();
        assert.strictEqual(s2.PMZ_MENU.state().liveSplitFocus, 'cheat');
        s2.PMZ_MENU.exitLiveSplit();
        assert.strictEqual(s2.PMZ_MENU.state().liveSplitActive, false);
        assert.strictEqual(s2.PMZ_MENU.state().open, false);

        // Verify MZ game loop also does NOT pause during DS live split
        const ctxMz = createSandbox({ isMZ: true, isDS: true, preSettings: { showCheats: true, dsLiveSplit: true } });
        try {
            ctxMz.sandbox.PMZ_MENU.show();
            for (const fn of (ctxMz.listeners.keydown || [])) fn({ key: 'ArrowDown', type: 'keydown', preventDefault() {}, stopImmediatePropagation() {} });
            for (const fn of (ctxMz.listeners.keydown || [])) fn({ key: 'Enter', type: 'keydown', preventDefault() {}, stopImmediatePropagation() {} });
            assert.strictEqual(ctxMz.sandbox.PMZ_MENU.state().liveSplitActive, true);
            assert.strictEqual(ctxMz.sandbox.SceneManager.determineRepeatNumber(), 1, 'MZ determineRepeatNumber must not pause during live split');
        } finally {
            ctxMz.cleanup();
        }
    } finally {
        fs.rmSync(sharedDir, { recursive: true, force: true });
    }
}

function testViewportLayoutZeroClipping() {
    const ctx = createSandbox({ isMZ: false, isDS: true, preSettings: { showCheats: true, dsLiveSplit: true } });
    try {
        const { sandbox, listeners } = ctx;
        const { PMZ_MENU, $dataItems, $dataSystem, $gameParty } = sandbox;
        // Ensure >= 26 items, variables, switches so paged lists render full PAGE_SIZE=8 data rows + 2 header rows = 10 rows (4 pages)
        for (let i = 2; i <= 26; i++) {
            if (!$dataItems[i]) $dataItems[i] = { id: i, name: 'TestItem' + i, iconIndex: 0 };
            if (!$dataSystem.variables[i]) $dataSystem.variables[i] = 'Var' + i;
            if (!$dataSystem.switches[i]) $dataSystem.switches[i] = 'Sw' + i;
        }

        const doc = sandbox.document;
        const origCreate = doc.createElement;
        doc.createElement = tag => {
            if (tag === 'canvas') {
                const drawnTexts = [];
                const cctx = {
                    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: 'left', textBaseline: 'alphabetic',
                    globalAlpha: 1, shadowColor: '', shadowBlur: 0,
                    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, closePath() {},
                    moveTo() {}, lineTo() {}, quadraticCurveTo() {}, arc() {}, fill() {}, stroke() {},
                    clearRect() {}, fillRect() {}, strokeRect() {},
                    measureText: t => ({ width: String(t || '').length * 8 }),
                    fillText(t) { drawnTexts.push(String(t)); },
                    _drawnTexts: drawnTexts,
                };
                return { width: 640, height: 480, getContext: () => cctx, _ctx: cctx };
            }
            return origCreate(tag);
        };

        const overlayMod = require(path.join(REPO, 'beta', 'overlay.js'));
        const ov = overlayMod.create({ doc, W: 640, H: 480 });

        const sendKey = k => {
            for (const fn of (listeners.keydown || [])) {
                fn({ key: k, type: 'keydown', preventDefault() {}, stopImmediatePropagation() {} });
            }
        };

        const dsSrc = fs.readFileSync(path.join(REPO, 'beta', 'src', '45-dualscreen.js'), 'utf8');
        const fnExtract = name => {
            const re = new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`);
            const m = re.exec(dsSrc);
            assert.ok(m, 'missing function ' + name + ' in 45-dualscreen.js');
            return m[0];
        };
        const dsCards = [];
        const dsSandbox = {
            DUAL_W: 1024, DUAL_PANEL_H: 768, DUAL_TOUCH_DEADZONE_PX: 12,
            doc, window: sandbox,
            isMenuOpen: () => PMZ_MENU.state().open,
            nowMs: () => 2000,
            fireKey: (t, code) => {
                if (t !== 'keydown') return;
                const map = { 13: 'Enter', 27: 'Escape', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown' };
                if (map[code]) sendKey(map[code]);
            },
            dualState: {
                active: true, mode: 'D1', menuWasOpen: true, menuRows: [], menuScroll: 0,
                dirty: false, forceFrames: 0,
                ctx: {
                    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: 'left',
                    clearRect() {},
                    fillRect(x, y, w, h) {
                        if (x === 24 && w === 1024 - 48 && h === 52) dsCards.push({ x, y, w, h });
                    },
                    strokeRect() {},
                    fillText() {},
                },
            },
            dualSetMode() {},
        };
        vm.createContext(dsSandbox);
        vm.runInContext(
            [
                fnExtract('dualReadDomText'),
                fnExtract('dualParseMenuDom'),
                fnExtract('dualGetMenuLayout'),
                fnExtract('dualMenuTapKey'),
                fnExtract('dualHandleMenuTouch'),
                fnExtract('dualRedrawCanvas'),
            ].join('\n'),
            dsSandbox
        );

        const verifyBothViewports = (label, expectedRows) => {
            // A. DS Bottom Screen (1024x768, dsLiveSplit=true)
            const parsed = dsSandbox.dualParseMenuDom();
            assert.strictEqual(parsed.rows.length, expectedRows, `${label}: expected ${expectedRows} rows`);
            const lay = dsSandbox.dualGetMenuLayout(parsed);
            assert.ok(lay.maxVis >= expectedRows, `${label}: DS maxVis (${lay.maxVis}) must fit all ${expectedRows} rows`);
            dsCards.length = 0;
            dsSandbox.dualState.menuScroll = 0;
            dsSandbox.dualRedrawCanvas();
            assert.strictEqual(dsCards.length, expectedRows, `${label}: DS must draw all ${expectedRows} cards without clipping`);
            for (const c of dsCards) {
                assert.ok(c.y >= lay.listY0 && c.y + c.h <= lay.listBottom && c.y + lay.rowH <= lay.barY,
                    `${label}: DS card (${c.y}..${c.y + c.h}) must stay above listBottom=${lay.listBottom} & barY=${lay.barY}`);
            }

            // B. Single-screen 640x480 (beta/overlay.js)
            const ovRes = ov.update();
            assert.strictEqual(ovRes, 'draw', `${label}: overlay must draw`);
            const rowHits = ov.hitTargets.filter(h => h.el && String(h.el.className || '').includes('row'));
            assert.strictEqual(rowHits.length, expectedRows, `${label}: 640x480 overlay must expose all ${expectedRows} clickable rows`);
            for (const h of rowHits) {
                assert.ok(h.y + h.h <= 460.8, `${label}: 640x480 row hit (${h.y}+${h.h}) must not clip past 460.8`);
            }
        };

        // 1. Open cheats Tab 0 (10 rows) in DS live-split mode
        PMZ_MENU.show();
        const mainParsed = dsSandbox.dualParseMenuDom();
        const mainLay = dsSandbox.dualGetMenuLayout(mainParsed);
        assert.strictEqual(mainLay.maxVis, 9, 'main menu with notes must have maxVis=9');
        sendKey('ArrowDown'); // 辅助 / 金手指
        sendKey('Enter');
        assert.strictEqual(PMZ_MENU.state().liveSplitActive, true);
        assert.strictEqual(PMZ_MENU.state().page, 'cheats');
        verifyBothViewports('cheats Tab 0', 10);

        // Touch the 10th row (index 9: items10) on DS bottom screen & verify hit executes
        const layTab0 = dsSandbox.dualGetMenuLayout(dsSandbox.dualParseMenuDom());
        const lastRowCy = layTab0.listY0 + 9 * layTab0.rowH + 26;
        assert.ok(lastRowCy < layTab0.listBottom);
        const beforePotion = $gameParty.numItems($dataItems[1]);
        dsSandbox.dualHandleMenuTouch({ type: 'touchstart', x: 200, y: lastRowCy });
        dsSandbox.dualHandleMenuTouch({ type: 'touchend', x: 200, y: lastRowCy });
        assert.strictEqual($gameParty.numItems($dataItems[1]), beforePotion + 10, 'tapping 10th row on DS bottom must trigger items10');

        // 2. Variable editor (vars: 2 header + 8 data = 10 rows)
        PMZ_MENU.show();
        sendKey('ArrowDown'); sendKey('Enter'); // cheats
        sendKey('ArrowDown'); sendKey('ArrowDown'); sendKey('ArrowDown'); sendKey('Enter'); // varEdit (3)
        assert.strictEqual(PMZ_MENU.state().page, 'vars');
        verifyBothViewports('vars page', 10);
        sendKey('Escape');

        // 3. Switch editor (switches: 2 header + 8 data = 10 rows)
        sendKey('ArrowDown'); sendKey('Enter'); // swEdit (4)
        assert.strictEqual(PMZ_MENU.state().page, 'switches');
        verifyBothViewports('switches page', 10);
        sendKey('Escape');

        // 4. Item editor (items: 2 header + 8 data = 10 rows) & tap 10th row (index 9 = 8th data item)
        sendKey('ArrowDown'); sendKey('Enter'); // itemEdit (5)
        assert.strictEqual(PMZ_MENU.state().page, 'items');
        verifyBothViewports('items page', 10);
        const layItems = dsSandbox.dualGetMenuLayout(dsSandbox.dualParseMenuDom());
        const item10Cy = layItems.listY0 + 9 * layItems.rowH + 26;
        dsSandbox.dualHandleMenuTouch({ type: 'touchstart', x: 200, y: item10Cy });
        dsSandbox.dualHandleMenuTouch({ type: 'touchend', x: 200, y: item10Cy });
        assert.strictEqual(PMZ_MENU.state().page, 'numpad', 'tapping 10th row (8th data item) must open numpad');
        PMZ_MENU.numpad.press('cancel');
        sendKey('Escape');

        // 5. Actor params editor (actorParams: 9 rows)
        sendKey('ArrowDown'); sendKey('Enter'); // actorEdit (6) -> actors
        sendKey('Enter'); // Hero -> actorParams
        assert.strictEqual(PMZ_MENU.state().page, 'actorParams');
        verifyBothViewports('actorParams page', 9);
    } finally {
        ctx.cleanup();
    }
}

async function testFavoritesLongPressAndJumpPage() {
    const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-fav-test-'));
    try {
        // 1. Game A: add variable, switch, and page bookmark favorites
        const ctxA = createSandbox({ isMZ: false, isDS: true, tmpApp: sharedDir, preSettings: { showCheats: true, dsLiveSplit: true } });
        const sA = ctxA.sandbox, lA = ctxA.listeners;
        sA.$dataSystem.gameTitle = 'GameA_Title';
        for (let i = 2; i <= 26; i++) {
            sA.$dataSystem.variables[i] = 'Var' + i;
            sA.$dataSystem.switches[i] = 'Sw' + i;
            sA.$dataItems[i] = { id: i, name: 'Item' + i, iconIndex: 0 };
        }
        const sendKeyA = (k, type = 'keydown', repeat = false) => {
            for (const fn of (lA[type] || [])) {
                fn({ key: k, type, repeat, preventDefault() {}, stopImmediatePropagation() {} });
            }
        };

        sA.PMZ_MENU.show();
        sendKeyA('ArrowDown'); sendKeyA('Enter'); // cheats
        sendKeyA('ArrowDown'); sendKeyA('ArrowDown'); sendKeyA('ArrowDown'); sendKeyA('Enter'); // varEdit (3)
        assert.strictEqual(sA.PMZ_MENU.state().page, 'vars');

        // Favorite variable #1 via Y key (cursor on row index 2)
        sendKeyA('ArrowDown'); sendKeyA('ArrowDown');
        sendKeyA('y');
        assert.strictEqual(sA.PMZ_MENU.state().favCount, 1, 'Y key must favorite var #1');

        // Long-press R1 (PageDown) -> immediate + repeat pages, stops cleanly on keyup
        const pageBeforeHold = sA.PMZ_MENU.state().epage;
        sendKeyA('PageDown', 'keydown', false);
        assert.strictEqual(sA.PMZ_MENU.state().epage, (pageBeforeHold + 1) % 4, 'PageDown press must flip 1 page immediately');
        await new Promise(r => setTimeout(r, 620));
        sendKeyA('PageDown', 'keyup', false);
        const pageAfterRelease = sA.PMZ_MENU.state().epage;
        assert.ok(pageAfterRelease !== (pageBeforeHold + 1) % 4, 'holding PageDown >350ms must auto-repeat pages');
        await new Promise(r => setTimeout(r, 250));
        assert.strictEqual(sA.PMZ_MENU.state().epage, pageAfterRelease, 'releasing PageDown must stop page repeat immediately');

        // Direct page jump via X key + clamp overflow (9 -> 4)
        sendKeyA('x');
        assert.strictEqual(sA.PMZ_MENU.state().page, 'numpad', 'X key on paged list must open jump page numpad');
        sA.PMZ_MENU.numpad.press('9');
        sA.PMZ_MENU.numpad.press('set');
        assert.strictEqual(sA.PMZ_MENU.state().page, 'vars');
        assert.strictEqual(sA.PMZ_MENU.state().epage, 3, 'jumping to 9 on 4-page list must clamp to page 4 (index 3)');

        // Touch/API openJumpPage -> jump to page 2 (index 1)
        sA.PMZ_MENU.openJumpPage();
        assert.strictEqual(sA.PMZ_MENU.state().page, 'numpad');
        sA.PMZ_MENU.numpad.press('2');
        sA.PMZ_MENU.numpad.press('set');
        assert.strictEqual(sA.PMZ_MENU.state().epage, 1, 'openJumpPage must jump to page 2 (index 1)');

        // Favorite current page bookmark in items (page 2)
        sendKeyA('Escape');
        sendKeyA('ArrowDown'); sendKeyA('ArrowDown'); sendKeyA('Enter'); // itemEdit (5)
        sendKeyA('PageDown', 'keydown', false); sendKeyA('PageDown', 'keyup', false); // page 2 (epage=1)
        assert.strictEqual(sA.PMZ_MENU.state().epage, 1);
        sendKeyA('ArrowDown'); // _page row (index 1)
        sendKeyA('y'); // bookmark items page 2
        assert.strictEqual(sA.PMZ_MENU.state().favCount, 2, 'Y on _page row must bookmark page');

        // Favorite switch #1 via toggleRowFav (touch star button)
        sendKeyA('Escape');
        sendKeyA('ArrowUp'); sendKeyA('Enter'); // swEdit (4)
        sA.PMZ_MENU.toggleRowFav(2);
        assert.strictEqual(sA.PMZ_MENU.state().favCount, 3, 'toggleRowFav must add switch #1');

        // Open Favorites (index 2 in Tab 0) and verify execution + Y removal
        sendKeyA('Escape');
        sendKeyA('ArrowUp'); sendKeyA('ArrowUp'); // favs (2)
        sendKeyA('Enter');
        assert.strictEqual(sA.PMZ_MENU.state().page, 'favs');

        // Row 1 is var #1 -> click opens numpad, set 777
        sendKeyA('ArrowDown');
        sendKeyA('Enter');
        assert.strictEqual(sA.PMZ_MENU.state().page, 'numpad');
        sA.PMZ_MENU.numpad.press('7'); sA.PMZ_MENU.numpad.press('7'); sA.PMZ_MENU.numpad.press('7');
        sA.PMZ_MENU.numpad.press('set');
        assert.strictEqual(sA.$gameVariables.value(1), 777, 'clicking var favorite must edit variable directly');
        assert.strictEqual(sA.PMZ_MENU.state().page, 'favs');

        // Row 2 is items page 2 bookmark -> click jumps straight to items page 2
        sendKeyA('ArrowDown');
        sendKeyA('Enter');
        assert.strictEqual(sA.PMZ_MENU.state().page, 'items');
        assert.strictEqual(sA.PMZ_MENU.state().epage, 1, 'clicking page bookmark must jump to items page 2');

        // Back to favs and remove switch #1 (row 3) via Y key
        sendKeyA('Escape');
        sendKeyA('ArrowUp'); sendKeyA('ArrowUp'); sendKeyA('ArrowUp'); sendKeyA('Enter'); // favs
        sendKeyA('ArrowDown'); sendKeyA('ArrowDown'); sendKeyA('ArrowDown'); // row 3
        sendKeyA('y');
        assert.strictEqual(sA.PMZ_MENU.state().favCount, 2, 'Y key in favs must remove selected favorite');
        sA.PMZ_MENU.hide();

        // 2. Game B sharing same pocketmz.json must have isolated empty favorites
        const ctxB = createSandbox({ isMZ: false, isDS: true, tmpApp: sharedDir, preSettings: { showCheats: true } });
        ctxB.sandbox.$dataSystem.gameTitle = 'GameB_Different';
        assert.strictEqual(ctxB.sandbox.PMZ_MENU.state().favCount, 0, 'favorites must be isolated per gameKey');

        // 3. Reload Game A and confirm 2 favorites persisted
        const ctxA2 = createSandbox({ isMZ: false, isDS: true, tmpApp: sharedDir, preSettings: { showCheats: true } });
        ctxA2.sandbox.$dataSystem.gameTitle = 'GameA_Title';
        assert.strictEqual(ctxA2.sandbox.PMZ_MENU.state().favCount, 2, 'Game A favorites must persist across reload');
    } finally {
        fs.rmSync(sharedDir, { recursive: true, force: true });
    }
}

(async function main() {
    testBattleExploreAndItems(false);
    testBattleExploreAndItems(true);
    testLogicSpeedMV();
    testLogicSpeedMZ();
    testDialogueFastForward(false);
    testDialogueFastForward(true);
    await testPreCheatSnapshot();
    testMenuCheatSubmenuNavigation();
    testLargeGoldAndWindowRefresh();
    testOverlayAndDualscreenNumpad();
    testPhase2EditorsAndDualQuickBar();
    testShowCheatsAndDsLiveSplit();
    testViewportLayoutZeroClipping();
    await testFavoritesLongPressAndJumpPage();
    console.log('[test-cheats-speed] ALL PASS (MV + MZ cheats, speed, dialogue fast-forward, pre-cheat snapshot, Phase 2 editors, showCheats, DS live split, viewport layout, favorites, long-press & jump page)');
})();
