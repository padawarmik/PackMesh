//! Stateright model of one operation on one device, from request to final result.
//!
//! Run every check: `cargo test --locked --manifest-path model/Cargo.toml`
//!
//! It mirrors `src/bin/fleet/operations.rs` (`enqueue`, `claim`, `expire`, `finish`) and
//! the poll loop in `src/bin/packmesh-agent.rs`. It is a separate description, not the
//! code itself: change both together. `tests/fleet.py` checks the real server.
//!
//! What the model covers:
//! - Messages stay in the network forever, so each one can arrive late, repeatedly, in
//!   any order or never.
//! - The agent can stop at any point. It keeps no operation ID, so it claims again.
//! - Time is not measured: an open operation can expire at any moment.
//! - A finished uninstall queues the next package of its batch.
//!
//! Limits:
//! - One device, up to `OPERATIONS` operations and `RUNS` agent runs.
//! - Every server request is one atomic step. This relies on PostgreSQL row locks.
//! - "Transaction" means all package work of one operation. The package manager, its lock
//!   and an installer that outlives the agent are not modelled.
//! - Rollouts, revoked access, profile changes and plan checks are left out.
//! - Only safety is checked, not that every operation ends.
#![cfg(test)]

use stateright::{Checker, Model, Property};
use std::collections::BTreeSet;

const OPERATIONS: usize = 3;
const RUNS: u8 = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
enum Status {
    Queued,
    Running,
    Ok,
    Failed,
    Expired,
    Timeout,
}
use Status::*;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct Operation {
    status: Status,
    /// Packages of the same batch that still wait.
    next: u8,
    // The rest only observes the run. No rule reads it.
    transactions: u8,
    left_final: bool,
    started_closed: bool,
}

impl Operation {
    fn new(status: Status, next: u8) -> Self {
        Self {
            status,
            next,
            transactions: 0,
            left_final: false,
            started_closed: false,
        }
    }
    fn open(&self) -> bool {
        matches!(self.status, Queued | Running)
    }
    fn set(&mut self, status: Status) {
        self.left_final |= !self.open() && status != self.status;
        self.status = status;
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
enum Message {
    Claim {
        run: u8,
    },
    /// The answer belongs to the connection of one agent run.
    Claimed {
        run: u8,
        id: usize,
    },
    Result {
        id: usize,
        status: Status,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Agent {
    Idle,
    Waiting,
    Claimed(usize),
    Working(usize),
    Reported(usize),
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct State {
    operations: Vec<Operation>,
    network: BTreeSet<Message>,
    agent: Agent,
    run: u8,
}

#[derive(Clone, Debug, PartialEq)]
enum Action {
    /// An admin asks for a sync (0) or a batch with this many further packages.
    Request {
        next: u8,
    },
    Expire(usize),
    Deliver(Message),
    /// A claim without a queued request when the regular sync is due.
    DeliverDue {
        run: u8,
    },
    Poll,
    Start,
    Finish(Status),
    /// The answer to the report was lost, so the agent also sends a failure.
    ReportFailure,
    Restart,
}

/// `false` removes one condition from the SQL, to prove that the checks notice.
struct Lifecycle {
    claim_needs_queued: bool,
    finish_needs_running: bool,
}

impl Model for Lifecycle {
    type State = State;
    type Action = Action;

    fn init_states(&self) -> Vec<State> {
        vec![State {
            operations: vec![],
            network: BTreeSet::new(),
            agent: Agent::Idle,
            run: 0,
        }]
    }

    fn actions(&self, s: &State, actions: &mut Vec<Action>) {
        actions.extend([0, 1].map(|next| Action::Request { next }));
        actions.extend((0..s.operations.len()).map(Action::Expire));
        for &message in &s.network {
            actions.push(Action::Deliver(message));
            if let Message::Claim { run } = message {
                actions.push(Action::DeliverDue { run });
            }
        }
        match s.agent {
            Agent::Idle => actions.push(Action::Poll),
            Agent::Waiting => (),
            Agent::Claimed(_) => actions.push(Action::Start),
            Agent::Working(_) => actions.extend([Ok, Failed].map(Action::Finish)),
            Agent::Reported(_) => actions.push(Action::ReportFailure),
        }
        actions.push(Action::Restart);
    }

    // `None` means that nothing changes.
    fn next_state(&self, last: &State, action: Action) -> Option<State> {
        let mut s = last.clone();
        // The unique index one_sync_per_device.
        let free = s.operations.len() < OPERATIONS && !s.operations.iter().any(Operation::open);
        match action {
            Action::Request { next } if free => s.operations.push(Operation::new(Queued, next)),
            Action::Expire(id) => {
                let status = match s.operations[id].status {
                    Queued => Expired,
                    Running => Timeout,
                    _ => return None,
                };
                s.operations[id].set(status);
            }
            Action::Deliver(Message::Claim { run }) => {
                let id = s.operations.iter().position(|o| {
                    o.status == Queued || (!self.claim_needs_queued && o.status == Running)
                })?;
                s.operations[id].set(Running);
                s.network.insert(Message::Claimed { run, id });
            }
            Action::DeliverDue { run } if free => {
                s.operations.push(Operation::new(Running, 0));
                let id = s.operations.len() - 1;
                s.network.insert(Message::Claimed { run, id });
            }
            Action::Deliver(Message::Claimed { run, id })
                if run == s.run && s.agent == Agent::Waiting =>
            {
                s.agent = Agent::Claimed(id);
            }
            Action::Deliver(Message::Result { id, status }) => {
                if self.finish_needs_running && s.operations[id].status != Running {
                    return None;
                }
                s.operations[id].set(status);
                let next = s.operations[id].next;
                // The index also guards this insert.
                if next > 0
                    && s.operations.len() < OPERATIONS
                    && !s.operations.iter().any(Operation::open)
                {
                    s.operations.push(Operation::new(Queued, next - 1));
                }
            }
            Action::Poll if s.run < RUNS => {
                s.run += 1;
                s.agent = Agent::Waiting;
                s.network.insert(Message::Claim { run: s.run });
            }
            Action::Start => {
                let Agent::Claimed(id) = s.agent else {
                    return None;
                };
                let operation = &mut s.operations[id];
                operation.transactions += 1;
                operation.started_closed |= !operation.open();
                s.agent = Agent::Working(id);
            }
            Action::Finish(status) => {
                let Agent::Working(id) = s.agent else {
                    return None;
                };
                s.network.insert(Message::Result { id, status });
                s.agent = Agent::Reported(id);
            }
            Action::ReportFailure => {
                let Agent::Reported(id) = s.agent else {
                    return None;
                };
                let status = Failed;
                s.network.insert(Message::Result { id, status });
                s.agent = Agent::Idle;
            }
            Action::Restart => s.agent = Agent::Idle,
            _ => return None,
        }
        (s != *last).then_some(s)
    }

    fn properties(&self) -> Vec<Property<Self>> {
        fn any(s: &State, test: fn(&Operation) -> bool) -> bool {
            s.operations.iter().any(test)
        }
        vec![
            Property::always(ONE_TRANSACTION, |_, s| !any(s, |o| o.transactions > 1)),
            Property::always(FINAL, |_, s| !any(s, |o| o.left_final)),
            Property::always("one open operation", |_, s: &State| {
                s.operations.iter().filter(|o| o.open()).count() <= 1
            }),
            // Without these the checks above could pass on a model that does nothing.
            Property::sometimes("success", |_, s| any(s, |o| o.status == Ok)),
            Property::sometimes("batch continues", |_, s: &State| {
                s.operations.len() == 2
                    && s.operations[0].next == 1
                    && s.operations[1].transactions == 1
            }),
            // Known gap: the server closes an operation after an hour, but the agent does
            // not check that before it starts, for example after a suspend.
            Property::sometimes(LATE_START, |_, s| any(s, |o| o.started_closed)),
        ]
    }
}

const ONE_TRANSACTION: &str = "at most one transaction per operation";
const FINAL: &str = "a final result never changes";
const LATE_START: &str = "a transaction starts after the server closed the operation";

fn check(claim_needs_queued: bool, finish_needs_running: bool) -> impl Checker<Lifecycle> {
    let model = Lifecycle {
        claim_needs_queued,
        finish_needs_running,
    };
    model.checker().spawn_bfs().join()
}

/// One run claims operation 0 and goes on to its package work.
const CLAIM: [Action; 4] = [
    Action::Request { next: 0 },
    Action::Poll,
    Action::Deliver(Message::Claim { run: 1 }),
    Action::Deliver(Message::Claimed { run: 1, id: 0 }),
];

#[test]
fn lifecycle_holds() {
    let checker = check(true, true);
    println!("{} states", checker.unique_state_count());
    checker.assert_properties();
    let late = [Action::Expire(0), Action::Start];
    checker.assert_discovery(LATE_START, [&CLAIM[..], &late].concat());
}

#[test]
fn a_claim_that_ignores_the_status_is_caught() {
    let again = [
        Action::Start,
        Action::Restart,
        Action::Poll,
        Action::Deliver(Message::Claim { run: 2 }),
        Action::Deliver(Message::Claimed { run: 2, id: 0 }),
        Action::Start,
    ];
    check(false, true).assert_discovery(ONE_TRANSACTION, [&CLAIM[..], &again].concat());
}

#[test]
fn a_result_that_ignores_the_status_is_caught() {
    let late = [
        Action::Start,
        Action::Expire(0),
        Action::Finish(Ok),
        Action::Deliver(Message::Result { id: 0, status: Ok }),
    ];
    check(true, false).assert_discovery(FINAL, [&CLAIM[..], &late].concat());
}
