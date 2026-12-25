#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Editing {
    Section { reference: String },
    FirstCard,
    Chapter { key: String, base_hash: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EditSession {
    pub what: Editing,
}
