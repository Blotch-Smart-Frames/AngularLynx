#!/usr/bin/env node
// The `dolan` command. It lives outside dist/ so npm can link it, and make it
// executable, when it installs the workspace, before dist/ is built: see
// src/bin.test.ts.
import '../dist/index.js';
