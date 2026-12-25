import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const load = Module._load;
Module._load = function (name, ...args) {
  if (name === 'electron') return { app: { getPath: () => '/tmp', on() {} }, ipcMain: { handle() {} } };
  return load.call(this, name, ...args);
};
const { parseYtmusicSearchSections } = require('../dist/main/ytmusic.js');
Module._load = load;

const browseItem = (id, title, subtitle, pageType) => ({
  musicResponsiveListItemRenderer: {
    navigationEndpoint: {
      browseEndpoint: {
        browseId: id,
        browseEndpointContextSupportedConfigs: {
          browseEndpointContextMusicConfig: { pageType },
        },
      },
    },
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: title }] } } },
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: subtitle }] } } },
    ],
  },
});

const songItem = (videoId, title, artist) => ({
  musicResponsiveListItemRenderer: {
    playlistItemData: { videoId },
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: title }] } } },
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: artist }] } } },
    ],
  },
});

test('parseYtmusicSearchSections handles new itemSectionRenderer format with deduping and USER_CHANNEL filtering', () => {
  const data = {
    contents: {
      tabbedSearchResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              content: {
                sectionListRenderer: {
                  contents: [
                    {
                      musicCardShelfRenderer: {
                        title: {
                          runs: [
                            {
                              text: 'The Cranberries',
                              navigationEndpoint: {
                                browseEndpoint: {
                                  browseId: 'UCartist1',
                                  browseEndpointContextSupportedConfigs: {
                                    browseEndpointContextMusicConfig: { pageType: 'MUSIC_PAGE_TYPE_ARTIST' },
                                  },
                                },
                              },
                            },
                          ],
                        },
                        subtitle: { runs: [{ text: 'Artist • 10M monthly audience' }] },
                      },
                    },
                    {
                      itemSectionRenderer: {
                        contents: [
                          songItem('vid12345678', 'Zombie', 'The Cranberries'),
                          songItem('vid12345678', 'Zombie (Dup)', 'The Cranberries'),
                          browseItem('MPREalbum1', 'No Need to Argue', 'Album • The Cranberries', 'MUSIC_PAGE_TYPE_ALBUM'),
                          browseItem('MPREalbum1', 'No Need to Argue', 'Album • The Cranberries', 'MUSIC_PAGE_TYPE_ALBUM'),
                          browseItem('UCartist1', 'The Cranberries', 'Artist', 'MUSIC_PAGE_TYPE_ARTIST'),
                          browseItem('UCuser1', 'Random User', 'Profile • @user', 'MUSIC_PAGE_TYPE_USER_CHANNEL'),
                          browseItem('UCuser2', 'Another User', 'Profile • 5 playlists', 'MUSIC_PAGE_TYPE_UNKNOWN'),
                          browseItem('VLplaylist1', '90s Rock Classics', 'Playlist • YouTube Music', 'MUSIC_PAGE_TYPE_PLAYLIST'),
                          // Subtitle fallback when pageType is omitted.
                          {
                            musicTwoRowItemRenderer: {
                              navigationEndpoint: { browseEndpoint: { browseId: 'VLplaylist2' } },
                              title: { runs: [{ text: 'Alt Rock Mix' }] },
                              subtitle: { runs: [{ text: 'Playlist • 50 songs' }] },
                            },
                          },
                          // Nested musicCardShelfRenderer inside itemSectionRenderer.
                          {
                            musicCardShelfRenderer: {
                              navigationEndpoint: { browseEndpoint: { browseId: 'MPREalbum2' } },
                              title: { runs: [{ text: 'To the Faithful Departed' }] },
                              subtitle: { runs: [{ text: 'Album • The Cranberries' }] },
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  };

  const result = parseYtmusicSearchSections(data, [
    { id: 'vid12345678', source: 'youtube', title: 'Zombie', artist: 'The Cranberries', duration: 306 },
    { id: 'vid87654321', source: 'youtube', title: 'Linger', artist: 'The Cranberries', duration: 274 },
  ]);

  assert.deepEqual(result.songs.map(s => s.id), ['vid12345678', 'vid87654321']);
  assert.deepEqual(result.artists.map(a => a.id), ['UCartist1']);
  assert.deepEqual(result.albums.map(a => a.id), ['MPREalbum1', 'MPREalbum2']);
  assert.deepEqual(result.playlists.map(p => p.id), ['VLplaylist1', 'VLplaylist2']);
});

test('parseYtmusicSearchSections preserves legacy musicShelfRenderer parsing', () => {
  const data = {
    contents: {
      tabbedSearchResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              content: {
                sectionListRenderer: {
                  contents: [
                    {
                      musicShelfRenderer: {
                        title: { runs: [{ text: 'Albums' }] },
                        contents: [
                          browseItem('MPRElegacy1', 'Legacy Album', 'Album • Artist', 'MUSIC_PAGE_TYPE_ALBUM'),
                        ],
                      },
                    },
                    {
                      musicShelfRenderer: {
                        title: { runs: [{ text: 'Artists' }] },
                        contents: [
                          browseItem('UClegacy1', 'Legacy Artist', 'Artist', 'MUSIC_PAGE_TYPE_ARTIST'),
                        ],
                      },
                    },
                    {
                      musicShelfRenderer: {
                        title: { runs: [{ text: 'Community playlists' }] },
                        contents: [
                          browseItem('VLlegacy1', 'Legacy Playlist', 'Playlist', 'MUSIC_PAGE_TYPE_PLAYLIST'),
                        ],
                      },
                    },
                    {
                      musicShelfRenderer: {
                        title: { runs: [{ text: 'Songs' }] },
                        contents: [songItem('legacysong1', 'Song One', 'Legacy Artist')],
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  };

  const result = parseYtmusicSearchSections(data);
  assert.deepEqual(result.songs.map(s => s.id), ['legacysong1']);
  assert.deepEqual(result.albums.map(a => a.id), ['MPRElegacy1']);
  assert.deepEqual(result.artists.map(a => a.id), ['UClegacy1']);
  assert.deepEqual(result.playlists.map(p => p.id), ['VLlegacy1']);
});
