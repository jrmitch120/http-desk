//! The token acquirer: given a resolved Auth configuration and the Session, leave a
//! valid Acquired token in the Session, or say why not (ADR-0014).
//!
//! It hides the validity check, the token request, the refresh and the sign-in of the
//! authorization code grant ([`super::sign_in`]) and storing the result. The token
//! request goes out through the same clients as a send, with the send's TLS settings,
//! proxy and `SSLConfiguration`, but it is not an Exchange: it never passes through
//! History or the Session's exchanges, sends no cookies and keeps none. Only its latest
//! attempt per configuration is kept, masked, in the Session ([`TokenRequestRecord`]).
//!
//! Its callers are the send path ([`super::tokens_for_send`]) and the explicit Acquire
//! actions. Nothing that only looks at a request (a preview, a hover card) calls it.

use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use serde_json::Value;

use super::config::{AuthorizationCode, Configuration, Grant, Placement, TokenEndpoint};
use super::sign_in;
use super::tokens::{Acquired, Granted, Since, TokenRequestRecord};
use super::{AuthError, AuthProblem};
use crate::env::SslConfig;
use crate::exec::{self, ClientPool, ExecSettings, PreparedRequest, SentRequest};
use crate::send::SendContext;
use crate::session::Session;
use crate::vars::{MaskedValues, MASK};

/// Opens a URL in the user's browser. The app passes the system opener; tests a stand-in.
pub type OpenUrl = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;

/// Told when a send starts waiting for the user to sign in, with the identity
/// provider's host, and with `None` when it stops waiting (signed in, failed or cancelled).
pub type SignInObserver = Arc<dyn Fn(Option<&str>) + Send + Sync>;

/// What acquisition needs from whoever sends, carried in the [`SendContext`].
#[derive(Clone)]
pub struct AuthHost {
    /// How a sign-in opens the identity provider's page (ADR-0013). `None`: nothing may
    /// open a browser, as in a Run: a token that needs a sign-in is then a blocked send.
    pub open_url: Option<OpenUrl>,
    /// Who shows that the send is waiting on a sign-in, if anyone does.
    pub on_sign_in: Option<SignInObserver>,
    /// How long a sign-in waits for the user: [`sign_in::SIGN_IN_TIMEOUT`] by default.
    pub sign_in_timeout: Duration,
}

impl Default for AuthHost {
    /// A host that opens no browser.
    fn default() -> Self {
        AuthHost { open_url: None, on_sign_in: None, sign_in_timeout: sign_in::SIGN_IN_TIMEOUT }
    }
}

/// How a token is asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Acquire {
    /// Use the Acquired token if it's still valid, else acquire one: what a send does.
    OrRefresh,
    /// Acquire a new one whatever is held: neither the Acquired token nor its refresh
    /// token is used, so the user signs in again.
    Force,
}

/// Acquires tokens in one Session, sending token requests as a send from one
/// environment would (see the module docs).
pub struct Acquirer<'a> {
    session: &'a Session,
    clients: &'a ClientPool,
    settings: &'a ExecSettings,
    pub(super) ssl: &'a SslConfig,
    /// The send it acquires for: a sign-in takes its Session and its [`AuthHost`] from it.
    pub(super) ctx: &'a SendContext,
}

impl<'a> Acquirer<'a> {
    /// An acquirer for the sends of `ctx`, whose environment's `SSLConfiguration` is `ssl`.
    pub fn new(ctx: &'a SendContext, ssl: &'a SslConfig) -> Self {
        Acquirer { session: &ctx.session, clients: &ctx.clients, settings: &ctx.settings, ssl, ctx }
    }

    /// The tokens of `configuration`, left in the Session as its Acquired token: the
    /// one held, if `how` allows and it is still valid, else a new one from its
    /// identity provider. For the authorization code grant that is by the refresh
    /// token, if one is held and `how` allows, and otherwise by the user signing in
    /// (see [`sign_in`]), which this waits for.
    pub async fn acquire(&self, configuration: &Configuration, how: Acquire) -> Result<Acquired, AuthError> {
        let tokens = self.session.acquired_tokens();
        // The token held, when `how` lets it serve.
        let held = || match how {
            Acquire::OrRefresh => tokens.valid(configuration),
            Acquire::Force => None,
        };
        match &configuration.grant {
            // Nothing to ask anyone for: the configuration's own tokens, as it has them now.
            Grant::Mock { token, id_token } => Ok(tokens.hold_mock(configuration, token.clone(), id_token.clone())),
            Grant::ClientCredentials(endpoint) => match held() {
                Some(acquired) => Ok(acquired),
                None => self.client_credentials(configuration, endpoint).await,
            },
            Grant::AuthorizationCode(grant) => match held() {
                Some(acquired) => Ok(acquired),
                None => sign_in::acquire(self, configuration, grant, how).await,
            },
        }
    }

    /// A new token for `configuration` by the client credentials grant (RFC 6749
    /// §4.4), asked of `endpoint` and left in the Session as its Acquired token.
    async fn client_credentials(
        &self,
        configuration: &Configuration,
        endpoint: &TokenEndpoint,
    ) -> Result<Acquired, AuthError> {
        let tokens = self.session.acquired_tokens();
        let name = &configuration.key.name;
        let since = tokens.now();
        let request = self.client_credentials_request(endpoint);
        let secrets = secrets(configuration, endpoint.client_secret.as_deref());
        let (answer, record) = self.token_request(name, request, &secrets).await;
        tokens.record_request(&configuration.key, record, since);
        // The client's own credentials get a new token whenever one is needed: a
        // refresh token has no use here, and none is kept (RFC 6749 §4.4.3).
        let granted = Granted { refresh_token: None, ..answer? };
        tokens.hold(configuration, granted, since).ok_or_else(|| AuthProblem::SessionCleared.of(name))
    }

    /// A new access token for `configuration` by `refresh_token`, the one held for it
    /// (RFC 6749 §6), left in the Session as its Acquired token. A refresh is a token
    /// request like the code exchange: the client says who it is the same way, and the
    /// `Custom Request Parameters` meant for the token request go with it. `None`
    /// when it got no token, whatever the reason: the refresh token is then forgotten,
    /// and the caller signs the user in instead.
    pub(super) async fn refresh(
        &self,
        configuration: &Configuration,
        grant: &AuthorizationCode,
        refresh_token: &str,
        since: Since,
    ) -> Option<Acquired> {
        let request = self.refresh_request(grant, refresh_token);
        let secrets =
            secrets(configuration, [grant.token.client_secret.as_deref(), Some(refresh_token)].into_iter().flatten());
        let tokens = self.session.acquired_tokens();
        let (answer, record) = self.token_request(&configuration.key.name, request, &secrets).await;
        tokens.record_request(&configuration.key, record, since);
        match answer {
            Ok(granted) => tokens.hold_refreshed(configuration, granted, since),
            Err(_) => {
                tokens.forget_refresh_token(configuration, refresh_token);
                None
            }
        }
    }

    /// Exchanges authorization code `code` for `configuration`'s token at its
    /// `Token URL` (RFC 6749 §4.1.3) and leaves it in the Session as its Acquired
    /// token. `verifier` is the PKCE code verifier of the sign-in, when it used PKCE.
    pub(super) async fn exchange_code(
        &self,
        configuration: &Configuration,
        grant: &AuthorizationCode,
        code: &str,
        verifier: Option<&str>,
        since: Since,
    ) -> Result<Acquired, AuthError> {
        let name = &configuration.key.name;
        let request = self.code_request(grant, code, verifier);
        // The code and the verifier are spent by this request, but they are credentials until then.
        let secrets =
            secrets(configuration, [grant.token.client_secret.as_deref(), Some(code), verifier].into_iter().flatten());
        let tokens = self.session.acquired_tokens();
        let (answer, record) = self.token_request(name, request, &secrets).await;
        tokens.record_request(&configuration.key, record, since);
        tokens.hold(configuration, answer?, since).ok_or_else(|| AuthProblem::SessionCleared.of(name))
    }

    /// The token request of the client credentials grant (RFC 6749 §4.4.2).
    fn client_credentials_request(&self, endpoint: &TokenEndpoint) -> PreparedRequest {
        let mut form = url::form_urlencoded::Serializer::new(String::new());
        form.append_pair("grant_type", "client_credentials");
        if let Some(scope) = &endpoint.scope {
            form.append_pair("scope", scope);
        }
        self.grant_request(endpoint, form, Client::authenticating(endpoint))
    }

    /// The token request of a refresh (RFC 6749 §6). It names no `scope`: the identity
    /// provider then gives the scope the user consented to when signing in.
    fn refresh_request(&self, grant: &AuthorizationCode, refresh_token: &str) -> PreparedRequest {
        let mut form = url::form_urlencoded::Serializer::new(String::new());
        form.append_pair("grant_type", "refresh_token");
        form.append_pair("refresh_token", refresh_token);
        self.grant_request(&grant.token, form, Client::of_sign_in(&grant.token))
    }

    /// The token request of the authorization code grant (RFC 6749 §4.1.3).
    fn code_request(&self, grant: &AuthorizationCode, code: &str, verifier: Option<&str>) -> PreparedRequest {
        let mut form = url::form_urlencoded::Serializer::new(String::new());
        form.append_pair("grant_type", "authorization_code");
        form.append_pair("code", code);
        form.append_pair("redirect_uri", &grant.redirect.url);
        if let Some(verifier) = verifier {
            form.append_pair("code_verifier", verifier);
        }
        self.grant_request(&grant.token, form, Client::of_sign_in(&grant.token))
    }

    /// The token request of either grant, to `endpoint`: `form` holds the grant's own
    /// fields, to which this adds what the two share. `client` goes where `Client
    /// Credentials` says: an HTTP Basic header, the body, or nowhere. A client with no
    /// secret is a public client, which has nothing to place: its ID goes in the body
    /// and no `Authorization` header is sent. Then come the `Custom Request
    /// Parameters` meant for the token request.
    fn grant_request(
        &self,
        endpoint: &TokenEndpoint,
        mut form: url::form_urlencoded::Serializer<'_, String>,
        client: Client,
    ) -> PreparedRequest {
        let mut headers = Vec::new();
        match (client.secret, client.placement) {
            (None, _) => {
                form.append_pair("client_id", client.id);
            }
            (Some(secret), Placement::Basic) => {
                // As written, like any HTTP Basic credentials (and as curl and Postman send
                // them): not form-encoded first, which many identity providers don't undo.
                let credentials = base64::engine::general_purpose::STANDARD.encode(format!("{}:{secret}", client.id));
                headers.push(("Authorization".to_string(), format!("Basic {credentials}")));
            }
            (Some(secret), Placement::InBody) => {
                form.append_pair("client_id", client.id);
                form.append_pair("client_secret", secret);
            }
            (Some(_), Placement::None) => {}
        }
        for parameter in endpoint.parameters.iter().filter(|p| p.to.in_token_request()) {
            form.append_pair(&parameter.name, &parameter.value);
        }
        self.form_post(&endpoint.token_url, headers, form.finish())
    }

    /// A form POST to the identity provider at `url`, with `headers` first. Redirects
    /// aren't followed (a token endpoint has no business redirecting credentials), and
    /// the Session's cookies stay out of it.
    fn form_post(&self, url: &str, mut headers: Vec<(String, String)>, form: String) -> PreparedRequest {
        headers.extend([
            ("Content-Type".to_string(), "application/x-www-form-urlencoded".to_string()),
            ("Accept".to_string(), "application/json".to_string()),
            ("User-Agent".to_string(), concat!("HttpDesk/", env!("CARGO_PKG_VERSION")).to_string()),
        ]);
        PreparedRequest {
            method: "POST".into(),
            url: url.to_string(),
            headers,
            body: Some(form.into_bytes()),
            body_echo: None,
            body_echo_names_a_file: false,
            follow_redirects: false,
            timeout_ms: self.settings.timeout_ms,
            connect_timeout_ms: self.settings.connect_timeout_ms,
            no_cookie_jar: true,
            warnings: Vec::new(),
        }
    }

    /// Sends token request `request` for configuration `name` and reads the answer.
    /// Also returns the record of it to keep. `secrets` and the credentials are masked
    /// in the record and in the error, whose URL, network message and identity
    /// provider's answer may each repeat one.
    async fn token_request(
        &self,
        name: &str,
        request: PreparedRequest,
        secrets: &MaskedValues,
    ) -> (Result<Granted, AuthError>, TokenRequestRecord) {
        let url = secrets.mask(&request.url);
        // A network error names the URL as the client normalised it (a host in lower
        // case or punycode), where a value from a Secret is no longer found.
        let normalised = url::Url::parse(&request.url).ok().map(String::from);
        let shown = masked(SentRequest::of(&request), secrets);
        let outcome = match self.clients.checkout(&request, self.settings, self.ssl) {
            Ok(client) => exec::execute_on(&client, request, self.settings, None, |_| {}).await,
            Err(e) => Err(e),
        };
        let outcome = match outcome {
            Ok(outcome) => outcome,
            Err(e) => {
                let message = e.to_string();
                let message = match &normalised {
                    Some(normalised) => message.replace(normalised.as_str(), &url),
                    None => message,
                };
                let message = secrets.mask(&message);
                let error = AuthProblem::TokenRequest { url, message: message.clone() }.of(name);
                return (Err(error), TokenRequestRecord { status: None, request: shown, error: Some(message) });
            }
        };
        let status = outcome.response.status;
        let content_type = outcome.response.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case("content-type"));
        let body = exec::text_lossy(&outcome.body, content_type.map(|(_, v)| v.as_str()));
        let answer = if (200..300).contains(&status) {
            Granted::read(&body).map_err(|reason| AuthProblem::InvalidResponse { reason }.of(name))
        } else {
            Err(AuthProblem::Provider { status, body: secrets.mask(&body) }.of(name))
        };
        // A successful answer is the token: it isn't kept with the request.
        let error = match &answer {
            Ok(_) => None,
            Err(AuthError { problem: AuthProblem::InvalidResponse { reason }, .. }) => Some(reason.clone()),
            Err(_) => Some(secrets.mask(&body)),
        };
        (answer, TokenRequestRecord { status: Some(status), request: shown, error })
    }
}

/// The client a token request is made for, and where the request says so.
struct Client<'a> {
    id: &'a str,
    /// `None`: a public client.
    secret: Option<&'a str>,
    placement: Placement,
}

impl<'a> Client<'a> {
    /// The client of the client credentials grant, which always authenticates: a
    /// secret that isn't written (only with `Placement::None`) is an empty one, never
    /// a public client's.
    fn authenticating(endpoint: &'a TokenEndpoint) -> Self {
        let secret = endpoint.client_secret.as_deref().unwrap_or_default();
        Client { id: &endpoint.client_id, secret: Some(secret), placement: endpoint.credentials }
    }

    /// The client of the authorization code grant: a public one when it has no secret.
    fn of_sign_in(endpoint: &'a TokenEndpoint) -> Self {
        Client { id: &endpoint.client_id, secret: endpoint.client_secret.as_deref(), placement: endpoint.credentials }
    }
}

/// What is masked wherever a token request of `configuration` is shown: the values
/// its Secrets supplied (a `Client ID` or part of the `Token URL` as much as the
/// client secret) and `credentials`, the request's own, wherever they came from.
fn secrets<'a>(configuration: &Configuration, credentials: impl IntoIterator<Item = &'a str>) -> MaskedValues {
    let credentials = credentials.into_iter().map(str::to_string);
    let values: Vec<String> = configuration.secret_values.iter().cloned().chain(credentials).collect();
    // An identity provider's JSON answer repeats a value escaped (`"`, `\`, and from
    // some a `/` as `\/`): those spellings are masked too.
    let escaped = values.iter().flat_map(|value| {
        let json = serde_json::to_string(value).unwrap_or_default();
        let json = json.trim_matches('"').to_string();
        [json.replace('/', "\\/"), json]
    });
    let escaped: Vec<String> = escaped.filter(|spelling| !values.contains(spelling)).collect();
    MaskedValues::new(values.into_iter().chain(escaped).collect())
}

/// `request` as the user may see it: its `Authorization` header and every one of
/// `secrets`, wherever it appears, replaced by the mask.
fn masked(mut request: SentRequest, secrets: &MaskedValues) -> SentRequest {
    request.url = secrets.mask(&request.url);
    for (name, value) in &mut request.headers {
        *value = if name.eq_ignore_ascii_case("authorization") { MASK.to_string() } else { secrets.mask(value) };
    }
    request.body_preview = request.body_preview.map(|body| secrets.mask(&body));
    request.body_echo = request.body_echo.map(|echo| secrets.mask(&echo));
    request
}

impl Granted {
    /// Reads a successful token response (RFC 6749 §5.1, and OpenID Connect's
    /// `id_token` beside it); `Err` says why it holds no token.
    fn read(body: &str) -> Result<Granted, String> {
        let json: Value = serde_json::from_str(body).map_err(|_| "it isn't JSON.".to_string())?;
        let text = |name: &str| json.get(name).and_then(Value::as_str).filter(|t| !t.is_empty()).map(str::to_string);
        let access_token = json
            .get("access_token")
            .and_then(Value::as_str)
            .filter(|t| !t.is_empty())
            .ok_or_else(|| "it has no \"access_token\".".to_string())?
            .to_string();
        // A number by the RFC; some identity providers send it as text.
        let expires_in = json.get("expires_in").and_then(|v| match v {
            Value::Number(n) => n.as_u64().or_else(|| n.as_f64().filter(|f| *f >= 0.0).map(|f| f as u64)),
            Value::String(s) => s.trim().parse().ok(),
            _ => None,
        });
        Ok(Granted {
            access_token,
            id_token: text("id_token"),
            refresh_token: text("refresh_token"),
            expires_in: expires_in.map(Duration::from_secs),
        })
    }
}
