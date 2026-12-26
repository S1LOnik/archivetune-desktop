import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const React = require('react');

function loadModalErrorBoundary() {
  const source = fs.readFileSync(
    path.resolve('src/renderer/components/ModalErrorBoundary.tsx'),
    'utf8'
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  });
  const module = { exports: {} };
  runInNewContext(outputText, {
    module,
    exports: module.exports,
    console,
    require: (name) => {
      if (name === 'react') return React;
      throw new Error(`Unexpected require in ModalErrorBoundary: ${name}`);
    },
  });
  return module.exports.ModalErrorBoundary;
}

test('App lazy-loads NowPlayingOverlay inside Suspense and isolates global overlays inside ModalErrorBoundary', () => {
  const appSource = fs.readFileSync(path.resolve('src/renderer/App.tsx'), 'utf8');

  assert.match(appSource, /const\s+NowPlayingOverlay\s*=\s*lazy\(\s*\(\)\s*=>\s*import\(\s*['"]\.\/components\/NowPlayingOverlay['"]\s*\)\s*\)/);
  assert.match(appSource, /<ModalErrorBoundary[\s\S]*label="NowPlayingOverlay"[\s\S]*resetKey=\{showNowPlaying\}[\s\S]*<Suspense\b/);
  assert.match(appSource, /setShowNowPlaying\(false\)/);
  assert.match(appSource, /<ModalErrorBoundary[\s\S]*label="QuickSearchModal"[\s\S]*<Suspense\b/);
  assert.match(appSource, /<ModalErrorBoundary[\s\S]*label="TrackContextMenu"[\s\S]*<Suspense\b/);
  assert.match(appSource, /<ModalErrorBoundary[\s\S]*label="SourceSwitcherModal"[\s\S]*<Suspense\b/);
  assert.match(appSource, /<ModalErrorBoundary[\s\S]*label="AcousticAuditModal"[\s\S]*<Suspense\b/);
  assert.match(appSource, /<ModalErrorBoundary[\s\S]*label="TagEditorModal"[\s\S]*<Suspense\b/);
});

test('NowPlayingOverlay guards optional electronAPI bridges and missing track source labels', () => {
  const overlaySource = fs.readFileSync(
    path.resolve('src/renderer/components/NowPlayingOverlay.tsx'),
    'utf8'
  );

  assert.doesNotMatch(overlaySource, /window\.electronAPI\.desktop\.updateLyrics/);
  assert.doesNotMatch(overlaySource, /window\.electronAPI\?\.lyrics\s*\.\s*get/);
  assert.doesNotMatch(overlaySource, /window\.electronAPI\?\.canvas\s*\.\s*get/);
  assert.doesNotMatch(overlaySource, /currentTrack\.source\.toUpperCase\(\)/);
  assert.match(overlaySource, /const sourceLabel = \(resolvedSourceBadge \|\| currentTrack\.source \|\| 'UNKNOWN'\)\.toUpperCase\(\)/);
});

test('ModalErrorBoundary catches render errors, triggers recovery callback, and resets when resetKey or children change', () => {
  const ModalErrorBoundary = loadModalErrorBoundary();
  const childA = React.createElement('div', null, 'NowPlaying');
  const childB = React.createElement('div', null, 'Closed');

  let resetCalls = 0;
  const logged = [];
  const origError = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  try {
    const boundary = new ModalErrorBoundary({
      children: childA,
      resetKey: true,
      label: 'NowPlayingOverlay',
      onReset: () => {
        resetCalls += 1;
      },
    });
    boundary.setState = (next) => {
      Object.assign(boundary.state, typeof next === 'function' ? next(boundary.state) : next);
    };

    assert.equal(boundary.render(), childA);

    Object.assign(boundary.state, ModalErrorBoundary.getDerivedStateFromError());
    assert.equal(boundary.state.hasError, true);
    assert.equal(boundary.render(), null);

    boundary.componentDidCatch(new Error('boom'));
    assert.equal(resetCalls, 1);
    assert.match(logged[0], /\[ModalErrorBoundary:NowPlayingOverlay\]/);

    const prevProps = boundary.props;
    boundary.props = { ...boundary.props, children: childB, resetKey: false };
    boundary.componentDidUpdate(prevProps);
    assert.equal(boundary.state.hasError, false);
    assert.equal(boundary.render(), childB);
  } finally {
    console.error = origError;
  }
});
