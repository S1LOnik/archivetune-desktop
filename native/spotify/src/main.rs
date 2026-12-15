use std::{
    io::{self, Read, Seek, SeekFrom},
    sync::{Arc, Mutex, RwLock},
    time::Duration,
};

use axum::{
    Router,
    body::{Body, Bytes},
    extract::{Path, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use librespot_audio::{AudioDecrypt, AudioFile};
use librespot_core::{Session, SessionConfig, SpotifyUri, authentication::Credentials};
use librespot_metadata::{Metadata, Track, audio::file::AudioFileFormat};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::{Semaphore, mpsc},
    time::timeout,
};
use tokio_stream::wrappers::ReceiverStream;
use uuid::Uuid;

// Same service metadata page offset used by the upstream Vorbis player.
const OGG_OFFSET: u64 = 0xa7;
const MEDIA_LIMIT: usize = 32;
type MediaCache = Arc<RwLock<Vec<(Uuid, Arc<Media>)>>>;

struct Media {
    reader: Mutex<AudioDecrypt<AudioFile>>,
    length: u64,
    readers: Arc<Semaphore>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    request_id: u64,
    token: String,
    uri: Option<String>,
    #[serde(default)]
    warmup: bool,
}

#[derive(Default)]
struct Engine {
    session: Option<(String, Session)>,
}

impl Engine {
    async fn session(&mut self, token: &str) -> Result<Session, &'static str> {
        if token.is_empty() {
            return Err("SignIn");
        }
        if let Some((current, session)) = &self.session {
            if current == token && !session.is_invalid() {
                return Ok(session.clone());
            }
        }
        if let Some((_, session)) = self.session.take() {
            session.shutdown();
        }
        let session = Session::new(
            SessionConfig {
                ap_port: Some(443),
                ..Default::default()
            },
            None,
        );
        match timeout(
            Duration::from_secs(6),
            session.connect(Credentials::with_access_token(token), false),
        )
        .await
        {
            Ok(Ok(())) => {}
            Ok(Err(_)) => {
                session.shutdown();
                return Err("SessionRejected");
            }
            Err(_) => {
                session.shutdown();
                return Err("Timeout");
            }
        }
        self.session = Some((token.to_owned(), session.clone()));
        Ok(session)
    }

    async fn open(&mut self, request: &Request) -> Result<Option<Media>, &'static str> {
        let session = self.session(&request.token).await?;
        // The access point can accept a session that Login5 rejects. Check
        // the cached token used by metadata before advertising a ready session.
        if let Err(error) = session.login5().auth_token().await {
            if error.kind == librespot_core::error::ErrorKind::FailedPrecondition {
                self.session.take();
                session.shutdown();
                return Err("SessionRejected");
            }
            return Err("TokenUnavailable");
        }
        if request.warmup {
            return Ok(None);
        }
        let uri = request
            .uri
            .as_deref()
            .and_then(|uri| SpotifyUri::from_uri(uri).ok())
            .ok_or("InvalidTrack")?;
        let SpotifyUri::Track { id: track_id } = uri else {
            return Err("InvalidTrack");
        };
        let track = Track::get(&session, &uri)
            .await
            .map_err(|_| "TrackUnavailable")?;
        if track.id != uri {
            return Err("TrackUnavailable");
        }
        let file_id = *track
            .files
            .get(&AudioFileFormat::OGG_VORBIS_320)
            .ok_or("VorbisUnavailable")?;
        let key = session
            .audio_key()
            .request(track_id, file_id)
            .await
            .map_err(|_| "AudioKeyDenied")?;
        let encrypted = AudioFile::open(&session, file_id, 40_000)
            .await
            .map_err(|_| "AudioUnavailable")?;
        let length = encrypted
            .get_stream_loader_controller()
            .map_err(|_| "AudioUnavailable")?
            .len() as u64;
        let length = length
            .checked_sub(OGG_OFFSET)
            .filter(|length| *length >= 35)
            .ok_or("AudioUnavailable")?;
        let reader = tokio::task::spawn_blocking(move || {
            let mut reader = AudioDecrypt::new(Some(key), encrypted);
            reader
                .seek(SeekFrom::Start(OGG_OFFSET))
                .map_err(|_| "AudioUnavailable")?;
            let mut header = [0; 35];
            reader
                .read_exact(&mut header)
                .map_err(|_| "AudioUnavailable")?;
            if !header.starts_with(b"OggS") || !header[28..].starts_with(b"\x01vorbis") {
                return Err("AudioUnavailable");
            }
            Ok(reader)
        })
        .await
        .map_err(|_| "AudioUnavailable")??;
        Ok(Some(Media {
            reader: Mutex::new(reader),
            length,
            readers: Arc::new(Semaphore::new(8)),
        }))
    }
}

fn range(header: Option<&str>, length: u64) -> Option<(u64, u64)> {
    let Some(header) = header else {
        return Some((0, length - 1));
    };
    let (start, end) = header.strip_prefix("bytes=")?.split_once('-')?;
    if start.is_empty() {
        let suffix: u64 = end.parse().ok()?;
        return (suffix > 0).then_some((length.saturating_sub(suffix), length - 1));
    }
    let start: u64 = start.parse().ok()?;
    let end = if end.is_empty() {
        length - 1
    } else {
        end.parse::<u64>().ok()?.min(length - 1)
    };
    (start <= end).then_some((start, end))
}

async fn serve(
    Path(id): Path<String>,
    State(cache): State<MediaCache>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    let Ok(id) = Uuid::parse_str(&id) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let media = cache
        .read()
        .unwrap()
        .iter()
        .find(|(key, _)| *key == id)
        .map(|(_, media)| media.clone());
    let Some(media) = media else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let length = media.length;
    let requested = headers.get(header::RANGE);
    let Some((start, end)) = range(requested.map(|value| value.to_str().unwrap_or("")), length)
    else {
        return (
            StatusCode::RANGE_NOT_SATISFIABLE,
            [(header::CONTENT_RANGE, format!("bytes */{length}"))],
        )
            .into_response();
    };
    let amount = end - start + 1;
    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, "audio/ogg")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, amount);
    if requested.is_some() {
        response = response.status(StatusCode::PARTIAL_CONTENT).header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{end}/{length}"),
        );
    }
    if method == Method::HEAD {
        return response.body(Body::empty()).unwrap();
    }
    let Ok(permit) = media.readers.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let (tx, rx) = mpsc::channel::<io::Result<Bytes>>(2);
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let mut position = start;
        while position <= end && !tx.is_closed() {
            let chunk_size = (end - position + 1).min(64 * 1024) as usize;
            let mut chunk = vec![0; chunk_size];
            let result = {
                let mut reader = media.reader.lock().unwrap();
                reader
                    .seek(SeekFrom::Start(OGG_OFFSET + position))
                    .and_then(|_| reader.read_exact(&mut chunk))
            };
            let failed = result.is_err();
            if tx
                .blocking_send(result.map(|()| Bytes::from(chunk)))
                .is_err()
                || failed
            {
                break;
            }
            position += chunk_size as u64;
        }
    });
    response
        .body(Body::from_stream(ReceiverStream::new(rx)))
        .unwrap()
}

fn reply(request_id: u64, result: Result<Option<String>, &str>) -> Value {
    match result {
        Ok(url) => {
            json!({ "protocol": 1, "requestId": request_id, "ok": true, "url": url, "codec": "vorbis", "bitrate": 320 })
        }
        Err(code) => json!({ "protocol": 1, "requestId": request_id, "ok": false, "code": code }),
    }
}

#[tokio::main]
async fn main() -> io::Result<()> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let address = listener.local_addr()?;
    let cache: MediaCache = Default::default();
    let router = Router::new()
        .route("/{id}", get(serve))
        .with_state(cache.clone());
    tokio::spawn(async move {
        if axum::serve(listener, router).await.is_err() {
            std::process::exit(1);
        }
    });
    let mut engine = Engine::default();
    let mut input = BufReader::new(tokio::io::stdin()).lines();
    let mut output = tokio::io::stdout();
    while let Some(line) = input.next_line().await? {
        let Ok(request) = serde_json::from_str::<Request>(&line) else {
            continue;
        };
        let result = timeout(Duration::from_secs(11), engine.open(&request))
            .await
            .unwrap_or(Err("Timeout"));
        let response = reply(
            request.request_id,
            result.map(|media| {
                media.map(|media| {
                    let id = Uuid::new_v4();
                    let mut entries = cache.write().unwrap();
                    if entries.len() == MEDIA_LIMIT {
                        entries.remove(0);
                    }
                    entries.push((id, Arc::new(media)));
                    format!("http://{address}/{id}")
                })
            }),
        );
        output.write_all(format!("{response}\n").as_bytes()).await?;
        output.flush().await?;
    }
    // Exit on parent EOF even if an upstream blocking read has stalled.
    std::process::exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_cover_seeking_and_reject_invalid_bounds() {
        for (request, expected) in [
            (None, Some((0, 99))),
            (Some("bytes=75-"), Some((75, 99))),
            (Some("bytes=1-3"), Some((1, 3))),
            (Some("bytes=99-120"), Some((99, 99))),
            (Some("bytes=-5"), Some((95, 99))),
            (Some("bytes=-500"), Some((0, 99))),
            (Some("bytes=-0"), None),
            (Some("bytes=100-"), None),
            (Some("bytes=20-10"), None),
            (Some("bytes=0-1,5-9"), None),
            (Some("items=0-1"), None),
        ] {
            assert_eq!(range(request, 100), expected);
        }
    }

    #[tokio::test]
    async fn warmup_requires_metadata_auth_even_for_a_cached_session() {
        // An empty credential store makes Login5 fail locally without network I/O.
        let request = Request {
            request_id: 8,
            token: "cached".into(),
            uri: None,
            warmup: true,
        };
        let mut engine = Engine {
            session: Some((
                request.token.clone(),
                Session::new(SessionConfig::default(), None),
            )),
        };
        assert!(matches!(
            engine.open(&request).await,
            Err("TokenUnavailable")
        ));
    }

    #[tokio::test]
    async fn missing_credentials_fail_before_connecting() {
        let request = Request {
            request_id: 7,
            token: String::new(),
            uri: None,
            warmup: true,
        };
        let mut engine = Engine::default();
        assert!(matches!(engine.open(&request).await, Err("SignIn")));
        assert_eq!(
            reply(7, Err("SignIn")),
            json!({"requestId":7,"protocol":1,"ok":false,"code":"SignIn"})
        );
    }
}
