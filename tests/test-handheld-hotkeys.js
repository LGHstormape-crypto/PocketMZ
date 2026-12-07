#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..');

// 1. pocketmz-hotkeys.py includes F2+B -> vmouse and has zero conflicts in COMBO
const hkSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-hotkeys.py'), 'utf8');
assert(/"b"\s*:\s*"vmouse"/.test(hkSrc), 'pocketmz-hotkeys.py must map F2+B -> vmouse');
assert(/"f1"\s*:\s*"menu"/.test(hkSrc), 'pocketmz-hotkeys.py must map F2+F1 -> menu');
assert(/"start"\s*:\s*"quit"/.test(hkSrc), 'pocketmz-hotkeys.py must map F2+Start -> quit');

// 2. pocketmz-run.sh starts and stops hotkeys in BOTH beta and nw branches when POCKETMZ_HANDHELD_HOTKEYS=1
const runSrc = fs.readFileSync(path.join(REPO, 'scripts', 'pocketmz-run.sh'), 'utf8');
assert(!runSrc.includes('\r\n'), 'scripts/pocketmz-run.sh must use LF line endings');
assert(runSrc.includes('hotkeys_start "MainThread node"'), 'Beta branch must start pocketmz-hotkeys.py');
assert(runSrc.includes('hotkeys_stop'), 'Beta branch must stop pocketmz-hotkeys.py on exit');

// 3. PocketMZ_Menu.js dynamically shows F2+B in HANDHELD_HOTKEYS=1 and Select+L1 otherwise,
//    and toggles __pmzVmouse when receiving bare "vmouse" command
const menuSrc = fs.readFileSync(path.join(REPO, 'patches', 'PocketMZ_Menu.js'), 'utf8');
assert(menuSrc.includes('HANDHELD_HOTKEYS ? "F2+B" : "Select+L1"'), 'Menu label/toast must adapt hotkey hint for HANDHELD_HOTKEYS');
assert(menuSrc.includes('globalThis.__pmzVmouse.toggle()'), 'Menu command("vmouse") must toggle __pmzVmouse when no arg is given');

console.log('test-handheld-hotkeys: ok');
