use std::rc::Rc;

use sakuban_core::{ApiError, Request};
use sakuban_ui::{Backend, Capabilities, HostRequest, Inbound, Inbox, Opening, Ticket};

struct Desktop {
    inbox: Inbox,
}

impl Backend for Desktop {
    fn capabilities(&self) -> Capabilities {
        Capabilities::DESKTOP
    }

    fn send(&self, _opening: Opening, ticket: Ticket, _request: Request) {
        self.inbox.push(Inbound::Reply { ticket, result: Err(ApiError::Unsupported("Not built yet.".into())) });
    }

    fn host(&self, _request: HostRequest) {}

    fn preference(&self, _key: &str) -> Option<String> {
        None
    }
}

fn main() {
    let inbox = Inbox::default();
    sakuban_ui::app(Rc::new(Desktop { inbox: inbox.clone() }), inbox).run();
}
