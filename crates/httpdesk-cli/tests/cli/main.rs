//! `httpdesk`, run as a process against fixture workspaces (see `support`).

mod all_environments;
mod broken_environments;
mod check;
#[cfg(unix)]
mod connected;
mod environments;
mod fake_app;
mod guide;
mod help;
mod live;
mod open;
mod panel;
mod portability;
mod problems;
mod send;
mod support;
