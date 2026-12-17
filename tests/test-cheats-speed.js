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
    const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmz-cheat-test-'));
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

    function Game_Party() {}
    Game_Party.prototype.maxGold = function() { return 99999999; };
    Game_Party.prototype.members = function() { return this._members; };
    Game_Party.prototype.allMembers = function() { return this._allMembers || this._members; };
    Game_Party.prototype.gold = function() { return this._gold; };
    Game_Party.prototype.gainGold = function(v) { this._gold = Math.max(0, Math.min(this.maxGold(), this._gold + v)); };
    Game_Party.prototype.inBattle = function() { return false; };
    Game_Party.prototype.gainItem = function(it, qty) { this._gained.push({ id: it.id, name: it.name, qty }); };

    const $gameParty = new Game_Party();
    $gameParty._gold = 100;
    $gameParty._members = [
        { level: 3, maxLevel() { return 99; }, changeLevel(lv) { this.level = lv; }, recoverAll() { this._recovered = true; } },
        { level: 5, maxLevel() { return 99; }, changeLevel(lv) { this.level = lv; }, recoverAll() { this._recovered = true; } },
    ];
    $gameParty._gained = [];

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
        $gameSwitches: {},
        $gameVariables: {},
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
    const ctx = createSandbox({ isMZ: false });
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
    console.log('[test-cheats-speed] ALL PASS (MV + MZ cheats, speed, dialogue fast-forward, pre-cheat snapshot, menu nav, numpad & large gold)');
})();
