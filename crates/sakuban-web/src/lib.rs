use std::rc::Rc;

use sakuban_core::{ApiError, Request};
use sakuban_ui::{Backend, Capabilities, HostRequest, Inbound, Inbox, Ticket};

struct Browser {
    inbox: Inbox,
}

impl Backend for Browser {
    fn capabilities(&self) -> Capabilities {
        Capabilities::BROWSER
    }

    fn send(&self, ticket: Ticket, _request: Request) {
        self.inbox.push(Inbound::Reply { ticket, result: Err(ApiError::Unsupported("Not built yet.".into())) });
    }

    fn host(&self, _request: HostRequest) {}

    fn preference(&self, _key: &str) -> Option<String> {
        None
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(start))]
pub fn start() {
    let inbox = Inbox::default();
    sakuban_ui::app(Rc::new(Browser { inbox: inbox.clone() }), inbox).run();
}
