import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');

function loadTsModule(relPath, mocks = {}) {
  const fullPath = path.join(ROOT, relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;

  const module = { exports: {} };
  const fn = runInNewContext(
    `(function(require, module, exports, window, console) {\n${transpiled}\n})`,
    { URL },
    { filename: fullPath },
  );
  const mockRequire = (id) => {
    if (id in mocks) return mocks[id];
    return require(id);
  };
  fn(mockRequire, module, module.exports, mocks.__window, mocks.__console ?? console);
  return module.exports;
}

function walkTsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function findElements(node, predicate, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const item of node) findElements(item, predicate, acc);
    return acc;
  }
  if (predicate(node)) acc.push(node);
  if (node.props?.children) findElements(node.props.children, predicate, acc);
  return acc;
}

test('App.tsx eliminates React.lazy across all routes and wraps Routes in RouteErrorBoundary', () => {
  const appSource = fs.readFileSync(path.join(ROOT, 'src/renderer/App.tsx'), 'utf8');

  assert.equal(/\bReact\.lazy\s*\(/.test(appSource), false, 'React.lazy must not exist in App.tsx');
  assert.equal(/\blazy\s*\(/.test(appSource), false, 'lazy() must not exist in App.tsx');
  assert.equal(/<Suspense\b/.test(appSource), false, 'Suspense route wrapper must be removed from App.tsx');

  const staticPages = [
    'ExplorePage',
    'AlbumPage',
    'ArtistPage',
    'PlaylistDetailPage',
    'SearchPage',
    'IntegrationsPage',
    'LibraryPage',
    'TogetherPage',
    'StatsPage',
    'SettingsPage',
  ];
  for (const page of staticPages) {
    assert.match(
      appSource,
      new RegExp(`import\\s+${page}\\s+from\\s+['"]\\./pages/${page}['"]`),
      `${page} must be statically imported`,
    );
  }

  assert.match(
    appSource,
    /<RouteErrorBoundary\b[^>]*resetKey=\{location\.pathname\}[^>]*>[\s\S]*?<Routes\b[\s\S]*?<\/Routes>[\s\S]*?<\/RouteErrorBoundary>/,
    'Routes must be mounted inside RouteErrorBoundary with resetKey={location.pathname}',
  );

  // Verify no React.lazy / lazy() exists anywhere under src/renderer
  for (const file of walkTsFiles(path.join(ROOT, 'src/renderer'))) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(
      /\b(?:React\.)?lazy\s*\(/.test(content),
      false,
      `Found forbidden lazy() import in ${path.relative(ROOT, file)}`,
    );
  }
});

test('RouteErrorBoundary catches route errors, renders Go Home / Reload recovery UI, and resets on navigation or action', () => {
  class FakeComponent {
    constructor(props) {
      this.props = props;
      this.state = {};
    }
    setState(updater) {
      const next = typeof updater === 'function' ? updater(this.state) : updater;
      this.state = { ...this.state, ...next };
    }
  }

  const fakeReact = {
    Component: FakeComponent,
    createElement(type, props, ...children) {
      return { type, props: { ...(props || {}), children } };
    },
  };

  const logged = [];
  const { RouteErrorBoundary } = loadTsModule('src/renderer/components/RouteErrorBoundary.tsx', {
    react: fakeReact,
    __console: {
      error(...args) {
        logged.push(args);
      },
    },
  });

  let wentHome = 0;
  let reloaded = 0;
  const child = { type: 'div', props: { children: ['Library content'] } };
  const boundary = new RouteErrorBoundary({
    children: child,
    resetKey: '/library',
    onGoHome: () => { wentHome += 1; },
    onReload: () => { reloaded += 1; },
  });

  assert.equal(boundary.render(), child);

  boundary.setState(RouteErrorBoundary.getDerivedStateFromError(new Error('Chunk fetch failed')));
  boundary.componentDidCatch(new Error('Chunk fetch failed'), { componentStack: '\n  at LibraryPage' });

  assert.equal(logged.length, 1);
  assert.match(String(logged[0][0]), /\[RouteErrorBoundary\]/);

  // Re-rendering with a new children object reference on the same route must NOT wipe out the recovery UI
  boundary.componentDidUpdate({ children: { type: 'div', props: {} }, resetKey: '/library' });
  const alertTree = boundary.render();
  assert.equal(alertTree.props.role, 'alert');

  const headings = findElements(alertTree, (el) => el.type === 'h2');
  assert.equal(headings[0].props.children.join(''), 'Something went wrong in this view');

  const buttons = findElements(alertTree, (el) => el.type === 'button');
  const goHomeBtn = buttons.find((b) => b.props.children.join('') === 'Go Home');
  const reloadBtn = buttons.find((b) => b.props.children.join('') === 'Reload');
  assert.ok(goHomeBtn, 'Go Home button must be rendered');
  assert.ok(reloadBtn, 'Reload button must be rendered');

  goHomeBtn.props.onClick();
  assert.equal(wentHome, 1);
  assert.equal(boundary.state.hasError, false);
  assert.equal(boundary.render(), child);

  // Trigger error again and test Reload + route change reset
  boundary.setState(RouteErrorBoundary.getDerivedStateFromError('Boom'));
  assert.equal(boundary.render().props.role, 'alert');
  reloadBtn.props.onClick();
  assert.equal(reloaded, 1);
  assert.equal(boundary.state.hasError, false);

  boundary.setState(RouteErrorBoundary.getDerivedStateFromError(new Error('Route crash')));
  boundary.props = { ...boundary.props, resetKey: '/explore' };
  boundary.componentDidUpdate({ children: child, resetKey: '/library' });
  assert.equal(boundary.state.hasError, false);
  assert.equal(boundary.render(), child);
});

test('libraryResilience safely normalizes malformed store data and filters tracks/playlists without throwing', () => {
  const {
    sanitizeArray,
    sanitizeTracks,
    sanitizePlaylists,
    filterLibraryTracks,
    filterLibraryPlaylists,
    getPlaylistTrackCount,
    getPlaylistSourceLabel,
  } = loadTsModule('src/renderer/lib/libraryResilience.ts');

  assert.deepEqual([...sanitizeArray(undefined)], []);
  assert.deepEqual([...sanitizeArray([null, 'a', undefined, 'b'])], ['a', 'b']);

  const dirtyTracks = [
    null,
    undefined,
    { id: 't1', path: '/music/song.flac' },
    { id: 't2', title: 'Midnight', artist: 'Archive', album: 'Vault', source: 'spotify' },
  ];
  const cleanTracks = sanitizeTracks(dirtyTracks);
  assert.equal(cleanTracks.length, 2);
  assert.equal(cleanTracks[0].title, 'Unknown Title');
  assert.equal(cleanTracks[0].artist, 'Unknown Artist');
  assert.equal(cleanTracks[0].source, 'local');

  assert.equal(filterLibraryTracks(dirtyTracks, 'vault').length, 1);
  assert.equal(filterLibraryTracks(undefined, 'anything').length, 0);

  const dirtyPlaylists = [
    null,
    { id: 'pl-incomplete' },
    { id: 'pl-good', name: 'Night Drive', source: 'spotify', tracks: dirtyTracks, tags: ['chill', null] },
  ];
  const cleanPlaylists = sanitizePlaylists(dirtyPlaylists);
  assert.equal(cleanPlaylists.length, 2);
  assert.equal(cleanPlaylists[0].name, 'Untitled Playlist');
  assert.equal(cleanPlaylists[0].source, 'local');
  assert.deepEqual([...cleanPlaylists[0].tracks], []);
  assert.equal(getPlaylistTrackCount(cleanPlaylists[0]), 0);
  assert.equal(getPlaylistTrackCount({ tracks: undefined, trackCount: 12 }), 12);
  assert.equal(getPlaylistSourceLabel({}), 'local');
  assert.equal(getPlaylistSourceLabel(cleanPlaylists[1]), 'spotify');

  const matchingPlaylists = filterLibraryPlaylists(dirtyPlaylists, 'spotify', 'chill', 'night');
  assert.equal(matchingPlaylists.length, 1);
  assert.equal(matchingPlaylists[0].id, 'pl-good');

  // Verify LibraryPage uses the resilience helpers instead of unguarded property reads
  const librarySource = fs.readFileSync(path.join(ROOT, 'src/renderer/pages/LibraryPage.tsx'), 'utf8');
  assert.match(librarySource, /sanitizeTracks\(/);
  assert.match(librarySource, /sanitizePlaylists\(/);
  assert.match(librarySource, /filterLibraryTracks\(/);
  assert.match(librarySource, /filterLibraryPlaylists\(/);
  assert.match(librarySource, /getPlaylistTrackCount\(/);
  assert.match(librarySource, /getPlaylistSourceLabel\(/);
});
