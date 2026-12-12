# Desktop Spotify audio bridge

Run `npm run build:native-spotify` with the stable Rust toolchain. Cargo builds the locked librespot 0.8.0 dependencies and stages the executable in `native/.spotify-resources`. Electron includes it as a resource for the target platform. Run `npm run test:native-spotify` for the Rust unit tests.

In ArchiveTune, open **Integrations → Spotify**, sign in, and select **Verify and Enable** in the native engine panel. The engine uses the current Spotify OAuth access token from the app's sign-in. It sends credentials on stdin, connects to Spotify over port 443, and serves the original 320 kbps Ogg Vorbis stream on a loopback URL with byte-range support.

Verification requires Spotify to grant the account and track access to an audio key. Upstream librespot documents a [Spotify-side audio key restriction](https://github.com/librespot-org/librespot#readme) that can affect Premium accounts. If access fails, the app displays the error in English and the resolver can use a version-matched fallback. A successful local build or signed-out smoke test does not establish account eligibility.
