//! What the OAuth tests share (`oauth_*.rs`, each starting with `mod oauth;`): a
//! workspace in a temp dir with environment files, a `SendContext` over a real
//! Session, a mock server playing both the API and the identity provider, and what
//! each of them received. Not a test crate of its own.

// Each test crate compiles its own copy and uses only some of these.
#![allow(dead_code)]

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use base64::Engine;
use httpdesk_core::auth::AuthHost;
use httpdesk_core::exec::{ClientPool, ExecError, ExecSettings};
use httpdesk_core::send::{self, Outgoing, Scripts, SendContext, Sent};
use httpdesk_core::session::Session;
use serde_json::{json, Value};
use wiremock::matchers::{any, method, path};
use wiremock::{Mock, MockServer, Request as Received, ResponseTemplate};

/// The identity provider's token endpoint on the mock server.
pub const TOKEN_PATH: &str = "/token";

/// The identity provider's authorization endpoint on the mock server (see [`sign_in_server`]).
pub const AUTHORIZE_PATH: &str = "/authorize";

/// A workspace: a temp dir whose environment files tests write.
pub struct Workspace(tempfile::TempDir);

impl Workspace {
    pub fn new() -> Workspace {
        Workspace(tempfile::tempdir().unwrap())
    }

    pub fn root(&self) -> &Path {
        self.0.path()
    }

    /// Writes the shared environment file of folder `dir` (`""` for the root).
    pub fn public_env(&self, dir: &str, json: Value) -> &Workspace {
        self.write(dir, httpdesk_core::env::ENV_FILE, json)
    }

    /// Writes the private environment file of folder `dir` (`""` for the root).
    pub fn private_env(&self, dir: &str, json: Value) -> &Workspace {
        self.write(dir, httpdesk_core::env::PRIVATE_ENV_FILE, json)
    }

    fn write(&self, dir: &str, file: &str, json: Value) -> &Workspace {
        let folder = self.root().join(dir);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join(file), serde_json::to_string_pretty(&json).unwrap()).unwrap();
        self
    }

    /// Where a `.http` file at `rel` is (it needn't exist: a send takes its text).
    pub fn file(&self, rel: &str) -> PathBuf {
        self.root().join(rel)
    }
}

/// A client-credentials Auth configuration whose token endpoint is at `provider`
/// (a server's URI), with the client secret in `{{clientSecret}}`.
pub fn client_credentials(provider: &str) -> Value {
    json!({
        "Type": "OAuth2",
        "Grant Type": "Client Credentials",
        "Token URL": format!("{provider}{TOKEN_PATH}"),
        "Client ID": "my-client",
        "Client Secret": "{{clientSecret}}",
        "Scope": "read write"
    })
}

/// An environment's entry in the shared file holding Auth configuration `name`.
pub fn with_auth(name: &str, configuration: Value) -> Value {
    json!({ "Security": { "Auth": { name: configuration } } })
}

/// A send context for `root` with `environment` selected, in `session`.
pub fn context(root: &Path, environment: Option<&str>, session: &Arc<Session>) -> SendContext {
    SendContext {
        root: Some(root.to_path_buf()),
        environment: environment.map(str::to_string),
        settings: ExecSettings::default(),
        scripts: Scripts::Run,
        session: session.clone(),
        clients: ClientPool::default(),
        auth: AuthHost::default(),
    }
}

/// Request `index` of `text`, the file at `file`, as a tab sends it.
pub fn outgoing(file: &Path, text: &str, index: usize) -> Outgoing {
    let mut out = Outgoing::all_in(file, &httpdesk_core::parse(text)).remove(index);
    out.request_key = Some(format!("{}#{index}", file.display()));
    out
}

/// Sends request `index` of `text`, the file at `file`, in `ctx`.
pub async fn send_one(ctx: &SendContext, file: &Path, text: &str, index: usize) -> Result<Sent, ExecError> {
    send::send(ctx, outgoing(file, text, index), |_| {}).await
}

/// A mock server playing the API (200 to anything) and the identity provider, whose
/// token endpoint answers each request with the next of `tokens` (see [`provider`]).
pub async fn server(tokens: &[Value]) -> MockServer {
    let server = MockServer::start().await;
    provider(&server, tokens).await;
    Mock::given(any()).respond_with(ResponseTemplate::new(200).set_body_string("API")).mount(&server).await;
    server
}

/// Mounts the identity provider on `server`: each token request gets the next of
/// `responses` (a token response body, with 200), and the last one from then on.
pub async fn provider(server: &MockServer, responses: &[Value]) {
    for (i, body) in responses.iter().enumerate() {
        let mock = Mock::given(method("POST"))
            .and(path(TOKEN_PATH))
            .respond_with(ResponseTemplate::new(200).set_body_json(body));
        // Mounted in order: a request goes to the first mock that still accepts it.
        let mock = if i + 1 < responses.len() { mock.up_to_n_times(1) } else { mock };
        mock.mount(server).await;
    }
}

/// A token response for `token` that says nothing about expiry.
pub fn token(token: &str) -> Value {
    json!({ "access_token": token, "token_type": "Bearer" })
}

/// A token response for `token` valid for `expires_in` seconds.
pub fn expiring(token: &str, expires_in: u64) -> Value {
    json!({ "access_token": token, "token_type": "Bearer", "expires_in": expires_in })
}

/// The requests `server` received at path `at`, in order.
pub async fn received(server: &MockServer, at: &str) -> Vec<Received> {
    server.received_requests().await.unwrap().into_iter().filter(|r| r.url.path() == at).collect()
}

/// The token requests `server`'s identity provider received, in order.
pub async fn token_requests(server: &MockServer) -> Vec<Received> {
    received(server, TOKEN_PATH).await
}

pub fn header(r: &Received, name: &str) -> Option<String> {
    r.headers.get(name).map(|v| v.to_str().unwrap().to_string())
}

/// The fields of `r`'s form body, decoded, in order.
pub fn form(r: &Received) -> Vec<(String, String)> {
    url::form_urlencoded::parse(&r.body).into_owned().collect()
}

/// An identity provider over HTTPS with a self-signed certificate, which answers any
/// request with a token response for `token`. Returns its URI.
pub async fn self_signed_provider(token: &str) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let key = rcgen::KeyPair::generate().unwrap();
    let params = rcgen::CertificateParams::new(vec!["127.0.0.1".to_string()]).unwrap();
    let cert = params.self_signed(&key).unwrap();
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![cert.der().clone()], rustls::pki_types::PrivateKeyDer::Pkcs8(key.serialize_der().into()))
        .unwrap();
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let body = self::token(token).to_string();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let (acceptor, body) = (acceptor.clone(), body.clone());
            tokio::spawn(async move {
                let Ok(mut stream) = acceptor.accept(stream).await else { return };
                // The head and the short form body arrive together: one read is the request.
                let mut request = [0u8; 4096];
                let _ = stream.read(&mut request).await;
                let head = "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close";
                let answer = format!("{head}\r\ncontent-length: {}\r\n\r\n{body}", body.len());
                let _ = stream.write_all(answer.as_bytes()).await;
                let _ = stream.shutdown().await;
            });
        }
    });
    format!("https://{addr}")
}

/// A port on the loopback address that nothing is listening on, for a `Redirect URL`.
/// Tests run in parallel: each sign-in needs its own.
pub fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

/// An authorization-code Auth configuration for a public client of the identity
/// provider at `provider` (a server's URI), whose `Redirect URL` is `/callback` on
/// loopback port `port`.
pub fn authorization_code(provider: &str, port: u16) -> Value {
    json!({
        "Type": "OAuth2",
        "Grant Type": "Authorization Code",
        "Auth URL": format!("{provider}{AUTHORIZE_PATH}"),
        "Token URL": format!("{provider}{TOKEN_PATH}"),
        "Redirect URL": format!("http://localhost:{port}/callback"),
        "Client ID": "my-client",
        "Scope": "read write"
    })
}

/// `configuration` with `key` set to `value`.
pub fn with_key(mut configuration: Value, key: &str, value: Value) -> Value {
    configuration[key] = value;
    configuration
}

/// The query parameters of `url`, decoded. A repeated name keeps its last value.
pub fn query(url: &str) -> HashMap<String, String> {
    url::Url::parse(url).unwrap().query_pairs().into_owned().collect()
}

/// Mounts the identity provider's authorization endpoint on `server`: it redirects
/// the browser to the `redirect_uri` it was given, with the query `answer` makes from
/// the authorization request's parameters.
pub async fn authorize(
    server: &MockServer,
    answer: impl Fn(&HashMap<String, String>) -> String + Send + Sync + 'static,
) {
    Mock::given(method("GET"))
        .and(path(AUTHORIZE_PATH))
        .respond_with(move |request: &Received| {
            let asked = query(request.url.as_str());
            ResponseTemplate::new(302)
                .insert_header("Location", format!("{}?{}", asked["redirect_uri"], answer(&asked)))
        })
        .mount(server)
        .await;
}

/// A mock server like [`server`] whose identity provider also signs the user in: its
/// authorization endpoint redirects back with code `the-code` and the `state` it was given.
pub async fn sign_in_server(tokens: &[Value]) -> MockServer {
    let server = MockServer::start().await;
    authorize(&server, |asked| format!("code=the-code&state={}", asked["state"])).await;
    provider(&server, tokens).await;
    Mock::given(any()).respond_with(ResponseTemplate::new(200).set_body_string("API")).mount(&server).await;
    server
}

/// What the stand-in browser did: the URLs it was asked to open and the pages it ended
/// on (status and body of what the redirect led to), in order.
#[derive(Clone, Default)]
pub struct Browser {
    opened: Arc<Mutex<Vec<String>>>,
    pages: Arc<Mutex<Vec<(u16, String)>>>,
}

impl Browser {
    /// The URLs it was asked to open.
    pub fn opened(&self) -> Vec<String> {
        self.opened.lock().unwrap().clone()
    }

    /// The pages it ended on.
    pub fn pages(&self) -> Vec<(u16, String)> {
        self.pages.lock().unwrap().clone()
    }

    /// The URLs it was asked to open, once there are `count` of them.
    pub async fn opened_after(&self, count: usize) -> Vec<String> {
        eventually(|| Some(self.opened()).filter(|opened| opened.len() >= count)).await
    }

    /// The pages it ended on, once there are `count` of them.
    pub async fn pages_after(&self, count: usize) -> Vec<(u16, String)> {
        eventually(|| Some(self.pages()).filter(|pages| pages.len() >= count)).await
    }

    /// The stand-in for "open the browser" of a user who signs in at once: it requests
    /// the URL from the identity provider and follows its redirect, which is to the
    /// sign-in's loopback listener.
    pub fn signing_in(&self) -> AuthHost {
        self.visiting(|url| url)
    }

    /// Like [`Self::signing_in`], but the redirect the identity provider answers with
    /// is changed by `tamper` before the browser follows it.
    pub fn visiting(&self, tamper: impl Fn(String) -> String + Send + Sync + 'static) -> AuthHost {
        let browser = self.clone();
        let tamper = Arc::new(tamper);
        self.host(move |url| {
            let (browser, tamper, url) = (browser.clone(), tamper.clone(), url.to_string());
            tokio::spawn(async move {
                let redirect = redirect_of(&url).await;
                let page = get(&tamper(redirect)).await;
                browser.pages.lock().unwrap().push(page);
            });
        })
    }

    /// The stand-in for a user who never finishes signing in: the URL is only noted.
    pub fn idle(&self) -> AuthHost {
        self.host(|_| {})
    }

    fn host(&self, visit: impl Fn(&str) + Send + Sync + 'static) -> AuthHost {
        let opened = self.opened.clone();
        AuthHost {
            open_url: Some(Arc::new(move |url: &str| {
                opened.lock().unwrap().push(url.to_string());
                visit(url);
                Ok(())
            })),
            ..AuthHost::default()
        }
    }
}

/// What `look` finds, as soon as it finds something: for what another task is about to
/// do. Panics if it hasn't within ten seconds.
pub async fn eventually<T>(look: impl Fn() -> Option<T>) -> T {
    for _ in 0..1000 {
        if let Some(found) = look() {
            return found;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    panic!("it never happened");
}

/// Whether something is listening on loopback port `port`.
pub fn listening(port: u16) -> bool {
    std::net::TcpStream::connect(("127.0.0.1", port)).is_ok()
}

/// Where the identity provider redirects a browser that asks for `url`.
pub async fn redirect_of(url: &str) -> String {
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).no_proxy().build().unwrap();
    let response = client.get(url).send().await.unwrap();
    response.headers()["location"].to_str().unwrap().to_string()
}

/// The status and body a browser gets for `url`; status 0 when nothing answers there.
pub async fn get(url: &str) -> (u16, String) {
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    match client.get(url).send().await {
        Ok(response) => (response.status().as_u16(), response.text().await.unwrap_or_default()),
        Err(_) => (0, String::new()),
    }
}

/// [`context`] whose sends may sign in with `host`.
pub fn signing_in(root: &Path, environment: Option<&str>, session: &Arc<Session>, host: AuthHost) -> SendContext {
    SendContext { auth: host, ..context(root, environment, session) }
}

/// The user and password of `r`'s HTTP Basic `Authorization` header.
pub fn basic(r: &Received) -> Option<(String, String)> {
    let value = header(r, "authorization")?;
    let decoded = base64::engine::general_purpose::STANDARD.decode(value.strip_prefix("Basic ")?).ok()?;
    let text = String::from_utf8(decoded).ok()?;
    text.split_once(':').map(|(user, password)| (user.to_string(), password.to_string()))
}

/// The explicit Acquire action for Auth configuration `name`, as a request in the
/// workspace root of `ctx` names it: a new token is asked for whatever is held.
pub async fn acquire_now(ctx: &SendContext, name: &str) -> Result<String, httpdesk_core::auth::AuthError> {
    use httpdesk_core::auth::{self, Acquire, Acquirer};
    use httpdesk_core::env;
    let (root, environment) = (ctx.root.as_deref().unwrap(), ctx.environment.as_deref().unwrap());
    let variables = env::variables(&env::load_for(root, root).unwrap(), Some(environment));
    let configuration = auth::configurations(root, root, environment).resolve(name, &variables)?;
    let ssl = env::ssl_config(root, root, environment);
    Acquirer::new(ctx, &ssl).acquire(&configuration, Acquire::Force).await
}

/// The value of field `name` in `r`'s form body; the last, when it is repeated.
pub fn form_field(r: &Received, name: &str) -> Option<String> {
    form(r).into_iter().filter(|(n, _)| n == name).map(|(_, value)| value).next_back()
}
