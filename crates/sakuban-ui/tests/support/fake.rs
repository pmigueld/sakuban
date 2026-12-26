use std::cell::RefCell;
use std::collections::{BTreeMap, VecDeque};
use std::rc::Rc;

use sakuban_core::*;
use sakuban_ui::{Backend, Capabilities, DraftCopy, HostReply, HostRequest, Inbound, Inbox, Opening, Ticket};

use super::data::file;

type Matches = Box<dyn Fn(&Request) -> bool>;

struct Disk {
    capabilities: Capabilities,
    files: BTreeMap<String, SpecFile>,
    git: Option<GitState>,
    available: RunsAvailability,
    mode: RunMode,
    runs: Vec<Run>,
    agents: Vec<AgentInfo>,
    incoming: IncomingListing,
    preferences: BTreeMap<String, String>,
    sent: Vec<Request>,
    openings: Vec<Opening>,
    open: Option<(Opening, String)>,
    pictures: Vec<String>,
    refuses_pictures: bool,
    hosted: Vec<HostRequest>,
    address: Option<String>,
    shown_addresses: Vec<Option<String>>,
    holding: Option<Matches>,
    held: Vec<(Ticket, Request)>,
    planned: VecDeque<(Matches, ApiResult)>,
    started: usize,
}

#[derive(Clone)]
pub struct Fake {
    disk: Rc<RefCell<Disk>>,
    pub inbox: Inbox,
}

impl Backend for Fake {
    fn capabilities(&self) -> Capabilities {
        self.disk.borrow().capabilities
    }

    fn send(&self, opening: Opening, ticket: Ticket, request: Request) {
        let holds = {
            let mut disk = self.disk.borrow_mut();
            disk.sent.push(request.clone());
            disk.openings.push(opening);
            disk.holding.as_ref().is_some_and(|holding| holding(&request))
        };
        if holds {
            self.disk.borrow_mut().held.push((ticket, request));
        } else {
            self.reply(ticket, &request);
        }
    }

    fn host(&self, request: HostRequest) {
        let mut disk = self.disk.borrow_mut();
        if let HostRequest::StorePreference { key, value } = &request {
            disk.preferences.insert(key.clone(), value.clone());
        }
        disk.hosted.push(request);
    }

    fn preference(&self, key: &str) -> Option<String> {
        self.disk.borrow().preferences.get(key).cloned()
    }

    fn address(&self) -> Option<String> {
        self.disk.borrow().address.clone()
    }

    fn show_address(&self, section: Option<&str>) {
        let mut disk = self.disk.borrow_mut();
        disk.address = section.map(Into::into);
        disk.shown_addresses.push(section.map(Into::into));
    }

    fn fetch_picture(&self, url: &str) -> bool {
        let mut disk = self.disk.borrow_mut();
        disk.pictures.push(url.into());
        !disk.refuses_pictures
    }
}

impl Fake {
    pub fn desktop(files: &[(&str, &str)]) -> Self {
        Self::new(Capabilities::DESKTOP, files)
    }

    pub fn browser(files: &[(&str, &str)]) -> Self {
        Self::new(Capabilities::BROWSER, files)
    }

    fn new(capabilities: Capabilities, files: &[(&str, &str)]) -> Self {
        let disk = Disk {
            capabilities,
            files: files.iter().map(|(path, content)| ((*path).into(), file(path, content))).collect(),
            git: capabilities.git.then(|| GitState { branch: Some("main".into()), head: Some("a".repeat(40)), dirty_spec_files: Vec::new() }),
            available: RunsAvailability { available: capabilities.agents, reason: None, blocker: None },
            mode: if capabilities.agents { RunMode::Execute } else { RunMode::ReadOnly },
            runs: Vec::new(),
            agents: Vec::new(),
            incoming: IncomingListing::default(),
            preferences: BTreeMap::new(),
            sent: Vec::new(),
            openings: Vec::new(),
            open: None,
            pictures: Vec::new(),
            refuses_pictures: false,
            hosted: Vec::new(),
            address: None,
            shown_addresses: Vec::new(),
            holding: None,
            held: Vec::new(),
            planned: VecDeque::new(),
            started: 0,
        };
        Self { disk: Rc::new(RefCell::new(disk)), inbox: Inbox::default() }
    }

    pub fn with_runs(self, runs: Vec<Run>) -> Self {
        self.set_runs(runs);
        self
    }

    pub fn with_agents(self, agents: Vec<AgentInfo>) -> Self {
        self.set_agents(agents);
        self
    }

    pub fn with_incoming(self, incoming: IncomingListing) -> Self {
        self.disk.borrow_mut().incoming = incoming;
        self
    }

    pub fn with_preference(self, key: &str, value: &str) -> Self {
        self.disk.borrow_mut().preferences.insert(key.into(), value.into());
        self
    }

    pub fn with_address(self, section: &str) -> Self {
        self.disk.borrow_mut().address = Some(section.into());
        self
    }

    pub fn shown_addresses(&self) -> Vec<Option<String>> {
        self.disk.borrow().shown_addresses.clone()
    }

    pub fn set_runs(&self, runs: Vec<Run>) {
        self.disk.borrow_mut().runs = runs;
    }

    pub fn set_agents(&self, agents: Vec<AgentInfo>) {
        self.disk.borrow_mut().agents = agents;
    }

    pub fn set_available(&self, available: RunsAvailability) {
        self.disk.borrow_mut().available = available;
    }

    pub fn sent(&self) -> Vec<Request> {
        self.disk.borrow().sent.clone()
    }

    pub fn count(&self, matches: impl Fn(&Request) -> bool) -> usize {
        self.disk.borrow().sent.iter().filter(|request| matches(request)).count()
    }

    pub fn writes(&self) -> Vec<(String, String, Option<String>)> {
        self.sent()
            .into_iter()
            .filter_map(|request| match request {
                Request::WriteFile { path, content, base_hash } => Some((path, content, base_hash)),
                _ => None,
            })
            .collect()
    }

    pub fn forgotten(&self) -> Vec<(Opening, String)> {
        let kept = |request: HostRequest| match request {
            HostRequest::DiscardDraft { opening, draft: DraftCopy::Kept { id } } => Some((opening, id)),
            _ => None,
        };
        self.hosted().into_iter().filter_map(kept).collect()
    }

    pub fn hosted(&self) -> Vec<HostRequest> {
        self.disk.borrow().hosted.clone()
    }

    pub fn forget_what_was_asked(&self) {
        let mut disk = self.disk.borrow_mut();
        disk.sent.clear();
        disk.hosted.clear();
    }

    pub fn on_disk(&self, path: &str) -> Option<String> {
        self.disk.borrow().files.get(path).map(|file| file.content.to_string())
    }

    pub fn hold(&self, matches: impl Fn(&Request) -> bool + 'static) {
        self.disk.borrow_mut().holding = Some(Box::new(matches));
    }

    pub fn hold_writes(&self) {
        self.hold(|request| matches!(request, Request::WriteFile { .. }));
    }

    pub fn stop_holding(&self) {
        self.disk.borrow_mut().holding = None;
        while !self.held().is_empty() {
            self.release(0);
        }
    }

    pub fn held(&self) -> Vec<Request> {
        self.disk.borrow().held.iter().map(|(_, request)| request.clone()).collect()
    }

    pub fn opening(&self) -> Opening {
        self.disk.borrow().open.as_ref().map(|(opening, _)| *opening).unwrap_or_default()
    }

    pub fn opens(&self, root: &str) {
        let opening = match &self.disk.borrow().open {
            Some((opening, open)) if open == root => *opening,
            Some((opening, _)) => Opening(opening.0 + 1),
            None => Opening(1),
        };
        self.disk.borrow_mut().open = Some((opening, root.into()));
        self.host_says(HostReply { open: Some(root.into()), opening, ..HostReply::default() });
    }

    pub fn pictures(&self) -> Vec<String> {
        self.disk.borrow().pictures.clone()
    }

    pub fn refuse_pictures(&self) {
        self.disk.borrow_mut().refuses_pictures = true;
    }

    pub fn openings(&self) -> Vec<Opening> {
        self.disk.borrow().openings.clone()
    }

    pub fn release(&self, at: usize) {
        let (ticket, request) = self.disk.borrow_mut().held.remove(at);
        self.reply(ticket, &request);
    }

    pub fn release_with(&self, at: usize, result: ApiResult) {
        let (ticket, _) = self.disk.borrow_mut().held.remove(at);
        self.inbox.push(Inbound::Reply { ticket, result });
    }

    pub fn plan(&self, matches: impl Fn(&Request) -> bool + 'static, result: ApiResult) {
        self.disk.borrow_mut().planned.push_back((Box::new(matches), result));
    }

    pub fn fail_next_write(&self, reason: &str) {
        self.plan(|request| matches!(request, Request::WriteFile { .. }), Err(ApiError::Failed(reason.into())));
    }

    pub fn push(&self, event: ServerEvent) {
        self.inbox.push(Inbound::Event { opening: self.opening(), event });
    }

    pub fn connect(&self, up: bool) {
        self.inbox.push(Inbound::Connected(up));
    }

    pub fn host_says(&self, reply: HostReply) {
        self.inbox.push(Inbound::Host(reply));
    }

    pub fn change_unseen(&self, path: &str, content: &str) {
        self.disk.borrow_mut().files.insert(path.into(), file(path, content));
    }

    pub fn change(&self, path: &str, content: &str) {
        self.change_unseen(path, content);
        self.push(ServerEvent::Files { changed: vec![file(path, content)], removed: Vec::new(), git: self.disk.borrow().git.clone(), runs: None });
    }

    pub fn remove_unseen(&self, path: &str) {
        self.disk.borrow_mut().files.remove(path);
    }

    pub fn remove(&self, path: &str) {
        self.remove_unseen(path);
        self.push(ServerEvent::Files { changed: Vec::new(), removed: vec![path.into()], git: self.disk.borrow().git.clone(), runs: None });
    }

    fn reply(&self, ticket: Ticket, request: &Request) {
        let planned = {
            let mut disk = self.disk.borrow_mut();
            let at = disk.planned.iter().position(|(matches, _)| matches(request));
            at.and_then(|at| disk.planned.remove(at)).map(|(_, result)| result)
        };
        let result = planned.unwrap_or_else(|| self.disk.borrow_mut().answer(request));
        self.inbox.push(Inbound::Reply { ticket, result });
    }
}

impl Disk {
    fn run(&mut self, id: &str, change: impl FnOnce(&mut Run)) -> ApiResult {
        let run = self.runs.iter_mut().find(|run| run.id == id).ok_or_else(|| ApiError::NotFound("No such run".into()))?;
        change(run);
        Ok(Reply::Run(Box::new(run.clone())))
    }

    fn follow(&mut self, id: &str, continuation: Continuation) -> ApiResult {
        let parent = self.runs.iter().find(|run| run.id == id).cloned().ok_or_else(|| ApiError::NotFound("No such run".into()))?;
        self.started += 1;
        let child = Run {
            id: format!("started-{}", self.started),
            status: RunStatus::Queued,
            end_reason: None,
            parent_run_id: Some(parent.id.clone()),
            continuation: Some(continuation),
            ..parent
        };
        self.runs.insert(0, child.clone());
        Ok(Reply::Run(Box::new(child)))
    }

    fn workspace(&self) -> SpecWorkspace {
        let files: Vec<SpecFile> = self.files.values().cloned().collect();
        SpecWorkspace::build(&files, None)
    }

    fn answer(&mut self, request: &Request) -> ApiResult {
        Ok(match request {
            Request::Workspace => Reply::Workspace(Box::new(WorkspaceSnapshot {
                name: "ws".into(),
                root: "/ws".into(),
                spec_dir: "spec".into(),
                git: self.git.clone(),
                files: self.files.values().cloned().collect(),
                runs: self.available.clone(),
                run_mode: self.mode,
            })),
            Request::WriteFile { path, content, base_hash } => {
                let current = self.files.get(path);
                if current.map(|file| &file.hash) != base_hash.as_ref() {
                    return Err(ApiError::Conflict { file: current.cloned() });
                }
                let written = file(path, content);
                self.files.insert(path.clone(), written.clone());
                Reply::File(written)
            }
            Request::RenameFile { from, to } => {
                if self.files.contains_key(to) {
                    return Err(ApiError::Refused(format!("A chapter already exists at {to}")));
                }
                let keys: Vec<String> = self.files.keys().map(|path| chapter_key_of(path)).collect();
                let keys: Vec<&str> = keys.iter().map(String::as_str).collect();
                let (from_key, to_key) = (chapter_key_of(from), chapter_key_of(to));
                let moved = self.files.remove(from).ok_or_else(|| ApiError::NotFound("No such chapter".into()))?;
                let relink = |content: &str| rewrite_link_chapters(content, &|name| renamed_chapter_name(&keys, name, &from_key, &to_key));
                let renamed = file(to, &relink(&moved.content));
                let rewritten: Vec<SpecFile> = self
                    .files
                    .values()
                    .map(|other| file(&other.path, &relink(&other.content)))
                    .filter(|other| self.files.get(&other.path).is_some_and(|old| old.hash != other.hash))
                    .collect();
                for changed in rewritten.iter().chain([&renamed]) {
                    self.files.insert(changed.path.clone(), changed.clone());
                }
                Reply::Renamed { file: renamed, rewritten, skipped: Vec::new() }
            }
            Request::DeleteFile { path, base_hash } => {
                let current = self.files.get(path);
                if current.map(|file| &file.hash) != Some(base_hash) {
                    return Err(ApiError::Conflict { file: current.cloned() });
                }
                self.files.remove(path);
                Reply::Done
            }
            Request::Incoming => Reply::Incoming(self.incoming.clone()),
            Request::DecideIncoming { id, key, decision } => {
                decide(self.incoming.decisions.entry(id.clone()).or_default(), key, *decision);
                Reply::Incoming(self.incoming.clone())
            }
            Request::History { .. } => Reply::Commits(Vec::new()),
            Request::SectionHistory { .. } => Reply::Versions(Vec::new()),
            Request::Checkpoint { message } => Reply::Checkpointed {
                commit: Commit {
                    sha: "b".repeat(40),
                    short_sha: "bbbbbbb".into(),
                    author: "Author".into(),
                    date: "2026-11-15T00:00:00.000Z".into(),
                    subject: message.clone(),
                },
                state: RepositoryState { git: self.git.clone(), runs: self.available.clone() },
            },
            Request::Agents => Reply::Agents(self.agents.clone()),
            Request::Runs => Reply::Runs(self.runs.clone()),
            Request::StartRuns { section_ref, scope, targets, expected_revision } => {
                let workspace = self.workspace();
                let compiled = compile_context(&workspace, section_ref, *scope, &CompileOptions { spec_dir: Some("spec".into()) })
                    .ok_or_else(|| ApiError::NotFound("No such section".into()))?;
                if expected_revision.as_ref().is_some_and(|expected| *expected != compiled.revision) {
                    return Err(ApiError::Outdated { revision: compiled.revision });
                }
                let title = workspace.section(section_ref).map(|section| section.title.clone()).unwrap_or_default();
                let started: Vec<Run> = targets
                    .iter()
                    .map(|target| {
                        self.started += 1;
                        Run {
                            section_ref: section_ref.clone(),
                            section_title: title.clone(),
                            scope: *scope,
                            covered_refs: compiled.covered_refs.clone(),
                            agent_id: target.agent_id.clone(),
                            agent_label: target.agent_id.clone(),
                            model: target.model.clone(),
                            effort: target.effort.clone(),
                            revision: compiled.revision.clone(),
                            status: RunStatus::Queued,
                            ..super::data::run(&format!("started-{}", self.started))
                        }
                    })
                    .collect();
                self.runs.splice(0..0, started.iter().cloned());
                Reply::Runs(started)
            }
            Request::RunContext { id } => Reply::Context(format!("The context of {id}")),
            Request::RunEvents { .. } => Reply::Events(Vec::new()),
            Request::RunDiff { .. } => Reply::Diff { diff: String::new(), files: Vec::new() },
            Request::CancelRun { .. } => Reply::Done,
            Request::ContinueRun { id } => return self.follow(id, Continuation::Changes),
            Request::ResumeRun { id } => return self.follow(id, Continuation::Resume),
            Request::BringOutRun { id } => return self.run(id, |run| run.end_reason = Some(RunEndReason::Completed)),
            Request::SetVerdict { id, verdict } => return self.run(id, |run| run.verdict = *verdict),
            Request::ApplyRun { id } => {
                self.run(id, |run| run.applied_at = Some("2026-11-15T00:00:00.000Z".into()))?;
                let run = self.runs.iter().find(|run| run.id == *id).cloned().ok_or_else(|| ApiError::NotFound("No such run".into()))?;
                Reply::Applied { run: Box::new(run), files: 1, branch: Some("main".into()) }
            }
            Request::RunProposals { .. } => Reply::Proposals(Vec::new()),
            Request::DecideProposal { id, key, decision } => return self.run(id, |run| decide(&mut run.proposal_decisions, key, *decision)),
            Request::RemoveWorktree { id } => return self.run(id, |run| run.worktree_removed = true),
            Request::DeleteRun { id } => {
                self.runs.retain(|run| run.id != *id);
                Reply::Done
            }
        })
    }
}

fn decide(decisions: &mut BTreeMap<String, ProposalDecision>, key: &str, decision: Option<ProposalDecision>) {
    match decision {
        Some(decision) => decisions.insert(key.into(), decision),
        None => decisions.remove(key),
    };
}

pub fn shared(fake: &Fake) -> Rc<dyn Backend> {
    Rc::new(fake.clone())
}
