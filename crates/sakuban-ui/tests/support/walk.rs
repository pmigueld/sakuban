use std::collections::{HashMap, VecDeque};

pub struct Edge<E, F> {
    pub from: usize,
    pub event: E,
    pub effects: Vec<F>,
    pub to: usize,
}

pub struct Walk<S, E, F> {
    pub states: Vec<S>,
    pub edges: Vec<Edge<E, F>>,
}

impl<S: Clone, E: Clone, F> Walk<S, E, F> {
    pub fn from(start: S, events: impl Fn(&S) -> Vec<E>, step: impl Fn(&mut S, E) -> Vec<F>, name: impl Fn(&S) -> String) -> Self {
        let mut known = HashMap::from([(name(&start), 0)]);
        let mut walk = Self { states: vec![start], edges: Vec::new() };
        let mut waiting = VecDeque::from([0]);
        while let Some(from) = waiting.pop_front() {
            for event in events(&walk.states[from]) {
                let mut next = walk.states[from].clone();
                let effects = step(&mut next, event.clone());
                let to = *known.entry(name(&next)).or_insert_with(|| {
                    walk.states.push(next);
                    waiting.push_back(walk.states.len() - 1);
                    walk.states.len() - 1
                });
                walk.edges.push(Edge { from, event, effects, to });
                assert!(walk.states.len() < 5000, "the machine has no end of states");
            }
        }
        walk
    }

    pub fn each(&self, mut look: impl FnMut(&S, &E, &[F], &S)) {
        for edge in &self.edges {
            look(&self.states[edge.from], &edge.event, &edge.effects, &self.states[edge.to]);
        }
    }

    pub fn always_reaches(&self, rest: impl Fn(&S) -> bool) -> bool {
        let mut reaches: Vec<bool> = self.states.iter().map(rest).collect();
        loop {
            let more: Vec<usize> = self.edges.iter().filter(|edge| reaches[edge.to] && !reaches[edge.from]).map(|edge| edge.from).collect();
            if more.is_empty() {
                return reaches.into_iter().all(|reached| reached);
            }
            for state in more {
                reaches[state] = true;
            }
        }
    }
}
