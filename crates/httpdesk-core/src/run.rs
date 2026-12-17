//! Runs: sending a selection of requests in order with the Session carried from
//! each to the next (GLOSSARY "Run"). Each request goes through [`send::send`], the
//! same flow as a single send.
//!
//! A request in a run **fails** on a network error, a script error, a failed test or
//! assert, or a blocked send. An HTTP error status alone is not a failure. A failure
//! doesn't stop the run unless it's asked to stop on the first one.
//!
//! When it ends, a run reports each of its requests ([`RunReport`]), which [`export`]
//! turns into JSON or JUnit XML.
//!
//! A user's Run records nothing in History; a Terminal run records each send it makes,
//! marked with its Terminal ([`run_from_terminal`], GLOSSARY "History").

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::Notify;

use crate::exec::{ExecError, HttpResponse, SentRequest};
use crate::history::{self, Finished, MaskedSendError, NewEntry, Origin, Pending};
use crate::send::{self, Attempt, Outgoing, SendContext, Sent};
use crate::vars::MaskedValues;

pub mod export;
mod report;

pub use report::{Failure, Outcome, Reason, RequestReport};

/// What a run reports when it ends: whether it was stopped, and each of its requests
/// in order, those it never reached included.
#[derive(Debug, Clone)]
pub struct RunReport {
    pub cancelled: bool,
    pub requests: Vec<RequestReport>,
}

/// What a run reports about one of its requests, in this order: `Sending`, then one of
/// the others. A request the run never reached reports nothing.
pub enum RunEvent {
    /// It's being sent.
    Sending,
    /// It got a response; `failed` when a test or assert failed or a script errored.
    /// For a Terminal run, `masked_request` is the request as sent, masked as History
    /// masks it: what a Terminal's program is told it sent (ADR-0016).
    Sent { sent: Box<Sent>, failed: bool, masked_request: Option<SentRequest> },
    /// It got no response: it was blocked or the network failed. Always a failure.
    /// `masked` is why, masked as History masks it: what is said of it outside the
    /// window (`httpdesk response`, a Terminal run's row).
    Failed { error: ExecError, masked: Option<MaskedSendError> },
    /// The run was stopped while it was being sent.
    Cancelled,
}

/// Whether a request that got `response` failed: a test or assert failed, or a
/// script errored (reported as a failed test). Its status doesn't count.
pub fn failed(response: &HttpResponse) -> bool {
    response.tests.iter().any(|t| !t.passed)
}

/// Stops a run, including the request in flight. Clones share the signal.
#[derive(Clone, Default)]
pub struct Cancel(Arc<CancelState>);

#[derive(Default)]
struct CancelState {
    cancelled: AtomicBool,
    notify: Notify,
}

impl Cancel {
    pub fn cancel(&self) {
        self.0.cancelled.store(true, Ordering::SeqCst);
        self.0.notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.cancelled.load(Ordering::SeqCst)
    }

    /// Resolves once the run is cancelled.
    async fn cancelled(&self) {
        loop {
            // Created before checking, so a cancel in between still wakes it.
            let notified = self.0.notify.notified();
            if self.is_cancelled() {
                return;
            }
            notified.await;
        }
    }
}

/// How a run goes.
#[derive(Debug, Clone, Copy, Default)]
pub struct RunOptions {
    /// How long to wait between one request's end and the next one's start (for
    /// rate limits). Stop doesn't wait for it.
    pub delay: Duration,
    /// End the run after the first request that fails; the rest aren't sent.
    pub stop_on_failure: bool,
}

/// Sends `requests` in order in `ctx`, reporting each one's progress to `on_event`
/// with its index. Stops when `cancel` fires, the request in flight or the delay
/// included, or (with `options.stop_on_failure`) after a request fails. Returns
/// what happened to each request.
pub async fn run(
    ctx: &SendContext,
    requests: Vec<Outgoing>,
    options: RunOptions,
    cancel: &Cancel,
    on_event: impl FnMut(usize, RunEvent),
) -> RunReport {
    run_as(ctx, requests, options, cancel, None, on_event).await
}

/// A Terminal run (`httpdesk run`, ADR-0016): the Terminal it was started for, and how
/// its sends are recorded in History, as a Terminal send's are: each marked with that
/// Terminal, the request as sent masked as History masks it, none for a request marked
/// `# @no-log` or one blocked before anything went out.
pub struct TerminalRun<'a> {
    /// The Terminal the run was started for.
    pub origin: Origin,
    /// Whether History's switch is on now; asked as each request starts and again
    /// before its entry is kept.
    pub history_on: &'a (dyn Fn() -> bool + Sync),
    /// Keeps an entry in History.
    pub record: &'a mut (dyn FnMut(NewEntry) + Send),
}

impl TerminalRun<'_> {
    /// The History entry a send of `out` starts, if History's switch is on.
    fn begin(&self, root: Option<&std::path::Path>, out: &Outgoing) -> Option<Pending> {
        (self.history_on)()
            .then(|| Pending::begin(root, out))
            .flatten()
            .map(|p| p.from_terminal(Some(self.origin.clone())))
    }

    /// Keeps `pending`'s entry once its send has `finished`, if History's switch is still on.
    fn keep(&mut self, pending: Option<Pending>, attempt: &Attempt, finished: Finished<'_>) {
        if let Some(entry) = pending.filter(|_| (self.history_on)()).and_then(|p| p.finish(attempt, finished)) {
            (self.record)(entry);
        }
    }
}

/// [`run`] as a Terminal run: its sends are recorded in History and each request as
/// sent is reported masked ([`RunEvent::Sent`]). (Its sends are a Terminal's: `ctx`'s
/// sender says so.)
pub async fn run_from_terminal(
    ctx: &SendContext,
    requests: Vec<Outgoing>,
    options: RunOptions,
    cancel: &Cancel,
    terminal: TerminalRun<'_>,
    on_event: impl FnMut(usize, RunEvent),
) -> RunReport {
    run_as(ctx, requests, options, cancel, Some(terminal), on_event).await
}

/// [`run`], as a Terminal run when `terminal` says which.
async fn run_as(
    ctx: &SendContext,
    requests: Vec<Outgoing>,
    options: RunOptions,
    cancel: &Cancel,
    mut terminal: Option<TerminalRun<'_>>,
    mut on_event: impl FnMut(usize, RunEvent),
) -> RunReport {
    let root = ctx.root.as_deref();
    let mut reports: Vec<RequestReport> = requests.iter().map(|out| RequestReport::not_run(root, out)).collect();
    for (index, out) in requests.into_iter().enumerate() {
        if index > 0 && !options.delay.is_zero() {
            tokio::select! {
                _ = tokio::time::sleep(options.delay) => {}
                _ = cancel.cancelled() => return RunReport { cancelled: true, requests: reports },
            }
        }
        if cancel.is_cancelled() {
            return RunReport { cancelled: true, requests: reports };
        }
        on_event(index, RunEvent::Sending);
        let scope = send::scope(root, ctx.environment.as_deref(), &ctx.session, &out);
        let secrets = MaskedValues::for_run_export(scope.as_ref().ok());
        let pending = terminal.as_ref().and_then(|t| t.begin(root, &out));
        // Each send notes what to mask, for why it failed told outside the window; a
        // Terminal run's keeps its body too, so its request as sent is masked whole
        // before it is cut (`history::masked_request`), recorded or not.
        let attempt = if terminal.is_some() { Attempt::for_history() } else { Attempt::masking() };
        let result = tokio::select! {
            result = send::send_attempt(ctx, out, |_| {}, &attempt) => result,
            _ = cancel.cancelled() => {
                if let Some(terminal) = terminal.as_mut() {
                    terminal.keep(pending, &attempt, Finished::Cancelled);
                }
                reports[index].cancelled();
                on_event(index, RunEvent::Cancelled);
                return RunReport { cancelled: true, requests: reports };
            }
        };
        // A token the send acquired is masked like a Secret, wherever the request has it.
        let secrets = secrets.with(ctx.session.acquired_tokens().values());
        // (Before the History entry takes what the attempt kept.)
        let masked_request = result.as_ref().ok().and_then(|sent| history::masked_request(&attempt, Some(sent)));
        let masked_error = result.as_ref().err().and_then(|e| history::masked_error(&attempt, e));
        if let Some(terminal) = terminal.as_mut() {
            let finished = match &result {
                Ok(sent) => Finished::Sent(sent),
                Err(e) => Finished::Failed(e),
            };
            terminal.keep(pending, &attempt, finished);
        }
        let event = match result {
            Ok(sent) => {
                let failing = failed(&sent.response);
                reports[index].sent(&sent.response, failing, &secrets);
                RunEvent::Sent { sent: Box::new(sent), failed: failing, masked_request }
            }
            Err(error) => {
                reports[index].failed(&error, &secrets);
                RunEvent::Failed { error, masked: masked_error }
            }
        };
        let ends_run =
            options.stop_on_failure && matches!(event, RunEvent::Sent { failed: true, .. } | RunEvent::Failed { .. });
        on_event(index, event);
        if ends_run {
            break;
        }
    }
    RunReport { cancelled: cancel.is_cancelled(), requests: reports }
}
