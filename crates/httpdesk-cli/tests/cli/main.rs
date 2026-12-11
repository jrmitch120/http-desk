//! `httpdesk`, run as a process against fixture workspaces (see `support`).

mod all_environments;
mod broken_environments;
mod check;
#[cfg(unix)]
mod connected;
mod environments;
#[cfg(unix)]
mod fake_app;
mod guide;
mod help;
#[cfg(unix)]
mod live;
#[cfg(unix)]
mod open;
mod panel;
mod portability;
#[cfg(unix)]
mod problems;
#[cfg(unix)]
mod send;
mod support;
