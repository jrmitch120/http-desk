//! Which servers a value only the Session holds may go to (ADR-0016, #346).
//!
//! A program in a Terminal already has the user's shell, so what is on disk is its
//! anyway. Two values aren't: the answers the user typed for a request's Prompt
//! variables, and the Acquired tokens of Auth configurations (an interactive grant's
//! stands for the user's own sign-in). The rule: **in a Terminal send, such a value goes
//! without asking only to a server it has already gone to in this Session; a new server
//! asks.** A server is an origin: the scheme, host and port of the URL the request
//! resolves to.
//!
//! Every send notes the server it put such values on ([`record`]). The user's own sends
//! are never stopped, so every server they go to counts. A Terminal send that would take
//! one to a server it hasn't gone to fails with [`NewServer`] before anything goes out
//! ([`check`]); the page asks the user, naming the Terminal and the host, and sends again
//! with that server allowed ([`Sender::Terminal`]). A value that hasn't gone anywhere
//! yet (an answer typed for this very send, a token just acquired) goes where the send
//! goes.
//!
//! What it doesn't cover: a value taken out through a server the user did allow (in a
//! path on that host, say), and anything on disk.

use std::collections::HashSet;

use serde::Serialize;

use crate::auth::ConfigurationKey;
use crate::session::Session;

/// Whose send it is.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum Sender {
    /// The user's own (the Send button, a Run the user started): never stopped.
    #[default]
    User,
    /// A Terminal's `httpdesk send`, or a send in a Run a Terminal started (`httpdesk run`).
    /// `allowed_server` is the origin the user just allowed for this send, after a
    /// [`NewServer`] the page asked about; a Run's sends have none.
    Terminal { allowed_server: Option<String> },
}

/// A server a request is sent to: its origin, and the host as the user is shown it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Server {
    /// `scheme://host[:port]`, the default port left out.
    pub origin: String,
    /// `host[:port]`, the port only when it isn't the scheme's default.
    pub host: String,
}

impl Server {
    /// The server `url` goes to; `None` for one that doesn't parse or has no host.
    pub fn of(url: &str) -> Option<Server> {
        let parsed = url::Url::parse(url).ok()?;
        let host = parsed.host_str()?.to_string();
        let host = match parsed.port() {
            Some(port) => format!("{host}:{port}"),
            None => host,
        };
        Some(Server { origin: parsed.origin().ascii_serialization(), host })
    }
}

/// Why a Terminal send wasn't sent: it would take a value only the Session holds to a
/// server that value hasn't gone to. Nothing was sent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewServer {
    /// The server's host, as the user is shown it.
    pub host: String,
    /// The server's origin: what the page sends back once the user has allowed it.
    pub origin: String,
    /// Whether the request's remembered Prompt variable answers would go there.
    pub prompts: bool,
    /// The Auth configurations whose token would go there, by name.
    pub tokens: Vec<String>,
}

impl std::fmt::Display for NewServer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let tokens = self.tokens.iter().map(|n| format!("`{n}`")).collect::<Vec<_>>().join(", ");
        let what = match (self.prompts, self.tokens.len()) {
            (true, 0) => "the answers you typed for its Prompt variables".to_string(),
            (false, 1) => format!("the token of Auth configuration {tokens}"),
            (false, _) => format!("the tokens of Auth configurations {tokens}"),
            (true, _) => format!("the answers you typed for its Prompt variables and the token of {tokens}"),
        };
        write!(
            f,
            "This request would send {what} to {}, which they haven't been sent to in this Session. Nothing was sent.",
            self.host
        )
    }
}

impl std::error::Error for NewServer {}

/// The values only the Session holds that a send uses.
#[derive(Debug, Default)]
pub(crate) struct Uses<'a> {
    /// The request's key, when its remembered Prompt answers are used.
    pub prompts: Option<&'a str>,
    /// The Auth configurations whose token it sends, by name.
    pub tokens: Vec<(String, ConfigurationKey)>,
}

/// Whether a send by `sender` may take what it `uses` to `server` (see the module docs).
pub(crate) fn check(session: &Session, sender: &Sender, uses: &Uses, server: &Server) -> Result<(), NewServer> {
    let Sender::Terminal { allowed_server } = sender else { return Ok(()) };
    if allowed_server.as_deref() == Some(server.origin.as_str()) {
        return Ok(());
    }
    let new = |servers: HashSet<String>| !servers.is_empty() && !servers.contains(&server.origin);
    let prompts = uses.prompts.is_some_and(|key| new(session.prompt_answers().servers(key)));
    let tokens: Vec<String> = uses
        .tokens
        .iter()
        .filter(|(_, key)| new(session.acquired_tokens().servers(key)))
        .map(|(name, _)| name.clone())
        .collect();
    if !prompts && tokens.is_empty() {
        return Ok(());
    }
    Err(NewServer { host: server.host.clone(), origin: server.origin.clone(), prompts, tokens })
}

/// Notes that what a send `uses` went to `server`.
pub(crate) fn record(session: &Session, uses: &Uses, server: &Server) {
    if let Some(key) = uses.prompts {
        session.prompt_answers().allow_server(key, &server.origin);
    }
    for (_, key) in &uses.tokens {
        session.acquired_tokens().allow_server(key, &server.origin);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_is_the_urls_origin_and_its_host_with_a_port_only_when_it_isnt_the_default() {
        let s = Server::of("https://api.example.com/pets?x=1").unwrap();
        assert_eq!((s.origin.as_str(), s.host.as_str()), ("https://api.example.com", "api.example.com"));
        let s = Server::of("http://localhost:5000/v1").unwrap();
        assert_eq!((s.origin.as_str(), s.host.as_str()), ("http://localhost:5000", "localhost:5000"));
        assert_eq!(Server::of("https://api.example.com:443/").unwrap().origin, "https://api.example.com");
        assert_eq!(Server::of("{{base}}/pets"), None);
    }

    #[test]
    fn a_terminal_sends_answers_only_to_servers_they_went_to_and_the_users_own_sends_anywhere() {
        let session = Session::default();
        session.prompt_answers().answer("k", [("otp".to_string(), "842913".to_string())].into());
        let uses = Uses { prompts: Some("k"), tokens: vec![] };
        let (api, listener) =
            (Server::of("https://api.example.com/").unwrap(), Server::of("http://evil.test:9999/").unwrap());
        let terminal = Sender::Terminal { allowed_server: None };

        // Answered but sent nowhere yet: it goes where the send goes.
        assert_eq!(check(&session, &terminal, &uses, &listener), Ok(()));
        record(&session, &uses, &api);
        assert_eq!(check(&session, &terminal, &uses, &api), Ok(()));
        let refused = check(&session, &terminal, &uses, &listener).unwrap_err();
        assert_eq!(
            refused,
            NewServer {
                host: "evil.test:9999".into(),
                origin: "http://evil.test:9999".into(),
                prompts: true,
                tokens: vec![]
            }
        );
        // The user's own send isn't stopped, and the user allowing it lets the Terminal send go.
        assert_eq!(check(&session, &Sender::User, &uses, &listener), Ok(()));
        let allowed = Sender::Terminal { allowed_server: Some("http://evil.test:9999".into()) };
        assert_eq!(check(&session, &allowed, &uses, &listener), Ok(()));
        // Forgetting the answers forgets where they went.
        session.prompt_answers().forget("k");
        assert!(session.prompt_answers().servers("k").is_empty());
    }
}
