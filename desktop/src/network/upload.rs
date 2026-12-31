//! Request bodies on their way out. reqwest's `read_timeout` also counts while a body is being
//! sent, so a large file on a slow line would never finish, and a body handed over whole keeps
//! going out after its request is dropped. Here a body goes out in chunks, which tell whether it
//! still moves and stop with the request.

use bytes::Bytes;
use http_body::{Body, Frame, SizeHint};
use std::convert::Infallible;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::sync::Notify;

const CHUNK_BYTES: usize = 64 * 1024;
/// Bodies up to this size go out whole, which lets a redirect send them again.
const WHOLE_BODY_BYTES: usize = 256 * 1024;
/// What the system may still hold of a body after taking it from the app.
const MAX_BUFFERED_BYTES: usize = 4 * 1024 * 1024;
/// The slowest line whose buffered bytes are waited for.
const SLOWEST_BYTES_PER_SECOND: usize = 32 * 1024;

/// How much of a request's body the connection has taken.
#[derive(Default)]
pub struct UploadProgress {
    taken: AtomicUsize,
    moved: Notify,
}

impl UploadProgress {
    fn advance(&self, bytes: usize) {
        self.taken.fetch_add(bytes, Ordering::Relaxed);
        self.moved.notify_one();
    }

    /// The time the bytes already taken may still need to leave the machine.
    fn drain_time(&self) -> Duration {
        let buffered = self.taken.load(Ordering::Relaxed).min(MAX_BUFFERED_BYTES);
        Duration::from_secs(buffered.div_ceil(SLOWEST_BYTES_PER_SECOND) as u64)
    }
}

struct ChunkedBody {
    rest: Bytes,
    progress: Arc<UploadProgress>,
}

impl Body for ChunkedBody {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(
        self: Pin<&mut Self>,
        _: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        let body = self.get_mut();
        if body.rest.is_empty() {
            return Poll::Ready(None);
        }
        let chunk = body.rest.split_to(body.rest.len().min(CHUNK_BYTES));
        body.progress.advance(chunk.len());
        Poll::Ready(Some(Ok(Frame::data(chunk))))
    }

    fn is_end_stream(&self) -> bool {
        self.rest.is_empty()
    }

    // An exact size sends a Content-Length, which presigned uploads require.
    fn size_hint(&self) -> SizeHint {
        SizeHint::with_exact(self.rest.len() as u64)
    }
}

/// A request body that reports to `progress` as it goes out.
pub fn upload_body(bytes: Vec<u8>, progress: &Arc<UploadProgress>) -> reqwest::Body {
    if bytes.len() <= WHOLE_BODY_BYTES {
        progress.advance(bytes.len());
        return bytes.into();
    }
    reqwest::Body::wrap(ChunkedBody {
        rest: bytes.into(),
        progress: progress.clone(),
    })
}

/// What `response` resolves to, or nothing once neither the body moved nor an answer came for
/// `idle`, after the time the bytes on their way may need.
pub async fn unless_stalled<F: Future>(
    response: F,
    progress: &UploadProgress,
    idle: Duration,
) -> Option<F::Output> {
    tokio::pin!(response);
    loop {
        tokio::select! {
            answer = &mut response => return Some(answer),
            () = progress.moved.notified() => {}
            () = tokio::time::sleep(idle + progress.drain_time()) => return None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::mpsc;
    use std::thread;

    const BODY_BYTES: usize = 16 * 1024 * 1024;

    fn serve(handle: impl FnOnce(TcpStream) + Send + 'static) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        thread::spawn(move || handle(listener.accept().unwrap().0));
        url
    }

    fn put(url: String, progress: &Arc<UploadProgress>) -> reqwest::RequestBuilder {
        reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .put(url)
            .body(upload_body(vec![7; BODY_BYTES], progress))
    }

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap()
    }

    #[test]
    fn an_upload_outlasts_the_idle_limit_while_it_moves() {
        let (seen, received) = mpsc::channel();
        let url = serve(move |mut stream| {
            let mut request = Vec::new();
            let mut buffer = vec![0; 1024 * 1024];
            let head = loop {
                let count = stream.read(&mut buffer).unwrap();
                request.extend_from_slice(&buffer[..count]);
                if let Some(end) = request.windows(4).position(|bytes| bytes == b"\r\n\r\n") {
                    break end + 4;
                }
            };
            let mut body = request.len() - head;
            while body < BODY_BYTES {
                thread::sleep(Duration::from_millis(40));
                body += stream.read(&mut buffer).unwrap();
            }
            seen.send(String::from_utf8_lossy(&request[..head]).to_lowercase())
                .unwrap();
            stream
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n")
                .unwrap();
        });
        runtime().block_on(async {
            let progress = Arc::new(UploadProgress::default());
            let started = std::time::Instant::now();
            let idle = Duration::from_millis(300);
            let response = unless_stalled(put(url, &progress).send(), &progress, idle).await;
            assert_eq!(response.unwrap().unwrap().status(), 200);
            assert!(started.elapsed() > idle);
        });
        let head = received.recv().unwrap();
        assert!(head.contains(&format!("content-length: {BODY_BYTES}")));
        assert!(!head.contains("transfer-encoding"));
    }

    #[test]
    fn a_dropped_upload_stops_going_out() {
        let (seen, received) = mpsc::channel();
        let (resume, resumed) = mpsc::channel::<()>();
        let url = serve(move |mut stream| {
            resumed.recv().unwrap();
            let mut buffer = vec![0; 1024 * 1024];
            let mut total = 0;
            while let Ok(count @ 1..) = stream.read(&mut buffer) {
                total += count;
            }
            seen.send(total).unwrap();
        });
        runtime().block_on(async {
            let progress = Arc::new(UploadProgress::default());
            let request = put(url, &progress).send();
            assert!(tokio::time::timeout(Duration::from_millis(300), request)
                .await
                .is_err());
            resume.send(()).unwrap();
            let total = tokio::task::spawn_blocking(move || received.recv().unwrap())
                .await
                .unwrap();
            assert!(total < BODY_BYTES, "{total} bytes went out");
        });
    }

    #[test]
    fn a_request_nobody_answers_ends() {
        runtime().block_on(async {
            let progress = UploadProgress::default();
            let answer = unless_stalled(
                std::future::pending::<()>(),
                &progress,
                Duration::from_millis(20),
            );
            assert!(answer.await.is_none());
        });
    }
}
