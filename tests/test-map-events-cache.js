#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..');

function runCacheModule(patchRelPath, rpgName) {
  function Game_Map() {
    this._events = [];
  }
  Game_Map.prototype.events = function() {
    return this._events.filter(Boolean);
  };
  Game_Map.prototype.setup = function() {};
  Game_Map.prototype.setupEvents = function() {};
  Game_Map.prototype.refresh = function() {};

  const sandbox = {
    window: null,
    Utils: { RPGMAKER_NAME: rpgName },
    Game_Map,
    process: { env: {} },
    console,
  };
  sandbox.window = sandbox;

  const src = fs.readFileSync(path.join(REPO, patchRelPath), 'utf8');
  assert.ok(!src.includes('\r\n'), `${patchRelPath} must use LF`);
  vm.runInNewContext(src, sandbox, { filename: patchRelPath });

  const gm = new Game_Map();
  const ev1 = { id: 1, isStarting: () => false };
  const ev2 = { id: 2, isStarting: () => true };
  gm._events = [null, ev1, null, ev2];

  // 1. Initial call: mutate returned array with push() (like MPP_MapLight)
  const first = gm.events();
  assert.strictEqual(first.length, 2);
  assert.strictEqual(first[0], ev1);
  assert.strictEqual(first[1], ev2);
  first.push({ id: 999, notAnEvent: true });

  // 2. Cache hit must NOT include pushed element; also test sort() / pop()
  const second = gm.events();
  assert.strictEqual(second.length, 2, 'cache hit must ignore prior push()');
  assert.strictEqual(second[0], ev1);
  assert.strictEqual(second[1], ev2);
  second.sort((a, b) => b.id - a.id);
  second.pop();

  const third = gm.events();
  assert.strictEqual(third.length, 2, 'cache hit must ignore prior sort()/pop()');
  assert.strictEqual(third[0], ev1);
  assert.strictEqual(third[1], ev2);
  assert.notStrictEqual(second, third, 'each call must return an independent array');
}

runCacheModule(path.join('patches', 'src', 'common', 'map-events-cache.js'), 'MV');
console.log('test-map-events-cache ok');
