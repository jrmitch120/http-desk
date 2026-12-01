//! The token acquirer: given a resolved Auth configuration and the Session, leave a
//! valid Acquired token in the Session, or say why not (ADR-0014).
//!
//! It hides the validity check, the token request, the sign-in of the authorization
//! code grant ([`super::sign_in`]) and storing the result. The token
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

use super::config::{AuthorizationCode, Configuration, Grant};
use super::sign_in;
use super::tokens::TokenRequestRecord;
use super::AuthError;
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
    /// Acquire a new one whatever is held.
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

    /// The access token of `configuration`, left in the Session as its Acquired token:
    /// the one held, if `how` allows and it is still valid, else a new one from its
    /// identity provider. For the authorization code grant that means the user signs
    /// in (see [`sign_in`]), which this waits for.
    pub async fn acquire(&self, configuration: &Configuration, how: Acquire) -> Result<String, AuthError> {
        let tokens = self.session.acquired_tokens();
        // Nothing to ask anyone for: the configuration's own tokens, as it has them now.
        if let Grant::Mock { token, id_token } = &configuration.grant {
            tokens.hold_mock(configuration, token.clone(), id_token.clone());
            return Ok(token.clone());
        }
        if let (Acquire::OrRefresh, Some(token)) = (how, tokens.valid(configuration)) {
            return Ok(token);
        }
        let name = &configuration.key.name;
        let (request, secrets) = match &configuration.grant {
            Grant::ClientCredentials { token_url, client_id, client_secret, scope } => (
                self.client_credentials_request(token_url, client_id, client_secret, scope.as_deref()),
                MaskedValues::new(vec![client_secret.clone()]),
            ),
            Grant::AuthorizationCode(grant) => return sign_in::acquire(self, configuration, grant).await,
            Grant::Mock { token, .. } => return Ok(token.clone()),
        };
        let (answer, record) = self.token_request(name, request, &secrets).await;
        tokens.record_request(&configuration.key, record);
        let TokenResponse { access_token, expires_in } = answer?;
        tokens.hold(configuration, access_token.clone(), expires_in);
        Ok(access_token)
    }

    /// The token request of the client credentials grant (RFC 6749 §4.4.2), with the
    /// client's ID and secret as HTTP Basic: the JetBrains default placement.
    fn client_credentials_request(
        &self,
        token_url: &str,
        client_id: &str,
        client_secret: &str,
        scope: Option<&str>,
    ) -> PreparedRequest {
        let mut form = url::form_urlencoded::Serializer::new(String::new());
        form.append_pair("grant_type", "client_credentials");
        if let Some(scope) = scope {
            form.append_pair("scope", scope);
        }
        // As written, like any HTTP Basic credentials (and as curl and Postman send
        // them): not form-encoded first, which many identity providers don't undo.
        let credentials = base64::engine::general_purpose::STANDARD.encode(format!("{client_id}:{client_secret}"));
        self.form_post(token_url, vec![("Authorization".into(), format!("Basic {credentials}"))], form.finish())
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
    ) -> Result<String, AuthError> {
        let request = self.code_request(grant, code, verifier);
        // The code and the verifier are spent by this request, but they are credentials until then.
        let secrets = [grant.client_secret.as_deref(), Some(code), verifier].into_iter().flatten();
        let secrets = MaskedValues::new(secrets.map(str::to_string).collect());
        let tokens = self.session.acquired_tokens();
        let (answer, record) = self.token_request(&configuration.key.name, request, &secrets).await;
        tokens.record_request(&configuration.key, record);
        let TokenResponse { access_token, expires_in } = answer?;
        tokens.hold(configuration, access_token.clone(), expires_in);
        Ok(access_token)
    }

    /// The token request of the authorization code grant (RFC 6749 §4.1.3). A client
    /// with a secret authenticates with HTTP Basic. One without is a public client: its
    /// ID goes in the body and no `Authorization` header is sent.
    fn code_request(&self, grant: &AuthorizationCode, code: &str, verifier: Option<&str>) -> PreparedRequest {
        let mut form = url::form_urlencoded::Serializer::new(String::new());
        form.append_pair("grant_type", "authorization_code");
        form.append_pair("code", code);
        form.append_pair("redirect_uri", &grant.redirect.url);
        if let Some(verifier) = verifier {
            form.append_pair("code_verifier", verifier);
        }
        let mut headers = Vec::new();
        match &grant.client_secret {
            Some(secret) => {
                let credentials =
                    base64::engine::general_purpose::STANDARD.encode(format!("{}:{secret}", grant.client_id));
                headers.push(("Authorization".to_string(), format!("Basic {credentials}")));
            }
            None => {
                form.append_pair("client_id", &grant.client_id);
            }
        }
        for parameter in grant.parameters.iter().filter(|p| p.to.in_token_request()) {
            form.append_pair(&parameter.name, &parameter.value);
        }
        self.form_post(&grant.token_url, headers, form.finish())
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
            follow_redirects: false,
            timeout_ms: self.settings.timeout_ms,
            connect_timeout_ms: self.settings.connect_timeout_ms,
            no_cookie_jar: true,
            warnings: Vec::new(),
        }
    }

    /// Sends token request `request` for configuration `name` and reads the answer.
    /// Also returns the record of it to keep, with `secrets` and the credentials masked.
    async fn token_request(
        &self,
        name: &str,
        request: PreparedRequest,
        secrets: &MaskedValues,
    ) -> (Result<TokenResponse, AuthError>, TokenRequestRecord) {
        let url = request.url.clone();
        let shown = masked(SentRequest::of(&request), secrets);
        let failed = |message: String| AuthError::TokenRequest { name: name.to_string(), url: url.clone(), message };
        let outcome = match self.clients.checkout(&request, self.settings, self.ssl) {
            Ok(client) => exec::execute_on(&client, request, self.settings, None, |_| {}).await,
            Err(e) => Err(e),
        };
        let outcome = match outcome {
            Ok(outcome) => outcome,
            Err(e) => {
                let error = failed(e.to_string());
                let record = TokenRequestRecord { status: None, request: shown, error: Some(e.to_string()) };
                return (Err(error), record);
            }
        };
        let status = outcome.response.status;
        let content_type = outcome.response.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case("content-type"));
        let body = exec::text_lossy(&outcome.body, content_type.map(|(_, v)| v.as_str()));
        let answer = if (200..300).contains(&status) {
            TokenResponse::read(&body).map_err(|reason| AuthError::InvalidResponse { name: name.to_string(), reason })
        } else {
            Err(AuthError::Provider { name: name.to_string(), status, body: body.clone() })
        };
        // A successful answer is the token: it isn't kept with the request.
        let error = match &answer {
            Ok(_) => None,
            Err(AuthError::InvalidResponse { reason, .. }) => Some(reason.clone()),
            Err(_) => Some(body),
        };
        (answer, TokenRequestRecord { status: Some(status), request: shown, error })
    }
}

/// `request` as the user may see it: its `Authorization` header and every one of
/// `secrets`, wherever it appears, replaced by the mask.
fn masked(mut request: SentRequest, secrets: &MaskedValues) -> SentRequest {
    request.url = secrets.mask(&request.url);
    for (name, value) in &mut request.headers {
        *value = if name.eq_ignore_ascii_case("authorization") { MASK.to_string() } else { secrets.mask(value) };
    }
    request.body_preview = request.body_preview.map(|body| secrets.mask(&body));
    request
}

/// What a token response gives (RFC 6749 §5.1).
struct TokenResponse {
    access_token: String,
    /// How long the token lasts, when the identity provider says.
    expires_in: Option<Duration>,
}

impl TokenResponse {
    /// Reads a successful token response; `Err` says why it holds no token.
    fn read(body: &str) -> Result<TokenResponse, String> {
        let json: Value = serde_json::from_str(body).map_err(|_| "it isn't JSON.".to_string())?;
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
        Ok(TokenResponse { access_token, expires_in: expires_in.map(Duration::from_secs) })
    }
}
