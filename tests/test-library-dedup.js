#!/usr/bin/env node
'use strict';

const path = require('path');
const { execFileSync } = require('child_process');

function findPython() {
  const candidates = [process.env.PYTHON, 'python3', 'python'].filter(Boolean);
  for (const cmd of candidates) {
    try {
      execFileSync(cmd, ['--version'], { stdio: 'ignore' });
      return cmd;
    } catch (_) {}
  }
  throw new Error('python3/python not found in PATH');
}

const py = findPython();
execFileSync(py, [path.join(__dirname, 'test_library_dedup.py')], { stdio: 'inherit' });
