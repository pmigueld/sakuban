use rune::machine::Effects;

pub const PASS_LIMIT: u8 = 8;
const MARGIN: f32 = 12.0;
const CLOSE: f32 = 0.5;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Goal {
    Centre { first: String, last: String },
    Top { row: String },
}

impl Goal {
    pub fn ends(&self) -> [&str; 2] {
        match self {
            Self::Centre { first, last } => [first, last],
            Self::Top { row } => [row, row],
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Motion {
    Jump,
    Glide,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Span {
    pub top: f32,
    pub bottom: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sight {
    pub offset: f32,
    pub max: f32,
    pub height: f32,
    pub first: Option<Span>,
    pub last: Option<Span>,
    pub expected: f32,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub enum Align {
    #[default]
    Idle,
    Asked {
        goal: Goal,
        expected: f32,
        motion: Motion,
    },
    Settling {
        goal: Goal,
        expected: f32,
        passes: u8,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub enum AlignEvent {
    Ask { goal: Goal, expected: f32, motion: Motion },
    Seen(Sight),
    Interrupt,
}

#[derive(Clone, Debug, PartialEq)]
pub enum AlignEffect {
    Scroll { top: f32, motion: Motion },
    Land { row: String, at: f32 },
}

fn wanted(goal: &Goal, sight: &Sight) -> Option<f32> {
    let first = sight.first?;
    let top = match goal {
        Goal::Top { .. } => first.top - MARGIN,
        Goal::Centre { .. } => match sight.last {
            Some(last) if last.bottom - first.top <= sight.height - 2.0 * MARGIN => (first.top + last.bottom - sight.height) / 2.0,
            None if sight.expected <= sight.height - 2.0 * MARGIN => return None,
            _ => first.top - MARGIN,
        },
    };
    Some(top.clamp(0.0, sight.max.max(0.0)))
}

fn landing(goal: &Goal, sight: &Sight) -> AlignEffect {
    let centred = matches!(goal, Goal::Centre { .. }) && sight.expected <= sight.height - 2.0 * MARGIN;
    let at = if centred { (sight.height - sight.expected) / 2.0 } else { MARGIN };
    AlignEffect::Land { row: goal.ends()[0].to_owned(), at }
}

impl Align {
    pub fn on(&mut self, event: AlignEvent) -> Effects<AlignEffect> {
        match (std::mem::take(self), event) {
            (_, AlignEvent::Ask { goal, expected, motion }) => {
                *self = Self::Asked { goal, expected, motion };
                Effects::none()
            }
            (Self::Idle, _) | (_, AlignEvent::Interrupt) => Effects::none(),
            (Self::Asked { goal, expected, motion }, AlignEvent::Seen(sight)) => match wanted(&goal, &sight) {
                Some(top) if (top - sight.offset).abs() <= CLOSE => Effects::none(),
                Some(top) if motion == Motion::Glide => Effects::one(AlignEffect::Scroll { top, motion }),
                _ => self.pass(goal, expected, 0, &sight),
            },
            (Self::Settling { goal, expected, passes }, AlignEvent::Seen(sight)) => match wanted(&goal, &sight) {
                Some(top) if (top - sight.offset).abs() <= CLOSE => Effects::none(),
                _ => self.pass(goal, expected, passes, &sight),
            },
        }
    }

    fn pass(&mut self, goal: Goal, expected: f32, passes: u8, sight: &Sight) -> Effects<AlignEffect> {
        if passes == PASS_LIMIT {
            return Effects::none();
        }
        let effect = match wanted(&goal, sight) {
            Some(top) => AlignEffect::Scroll { top, motion: Motion::Jump },
            None => landing(&goal, sight),
        };
        *self = Self::Settling { goal, expected, passes: passes + 1 };
        Effects::one(effect)
    }

    pub fn waits(&self) -> Option<(&Goal, f32)> {
        match self {
            Self::Idle => None,
            Self::Asked { goal, expected, .. } | Self::Settling { goal, expected, .. } => Some((goal, *expected)),
        }
    }

    pub fn rests(&self) -> bool {
        *self == Self::Idle
    }
}
