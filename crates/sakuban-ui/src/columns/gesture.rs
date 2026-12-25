use rune::machine::Effects;
use sakuban_core::{DropPreview, Placement};

const PAN_THRESHOLD: f32 = 3.0;
const DRAG_THRESHOLD: f32 = 4.0;

pub type Point = [f32; 2];

#[derive(Clone, Debug, PartialEq)]
pub enum Grip {
    Canvas { left: f32, column: Option<(usize, f32)> },
    Head { reference: String },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Press {
    pub grip: Grip,
    pub at: Point,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Aim {
    pub over: String,
    pub placement: Placement,
    pub preview: DropPreview,
}

impl Aim {
    pub fn allowed(&self) -> bool {
        matches!(self.preview, DropPreview::Allowed { .. })
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub enum Gesture {
    #[default]
    Idle,
    Pressed(Press),
    Panning(Press),
    Dragging {
        reference: String,
        at: Point,
        aim: Option<Aim>,
    },
    Settling,
}

#[derive(Clone, Debug, PartialEq)]
pub enum GestureEvent {
    Press(Press),
    Move { at: Point, aim: Option<Aim> },
    Release { aim: Option<Aim> },
    Cancel,
    Settled,
}

#[derive(Clone, Debug, PartialEq)]
pub enum GestureEffect {
    ScrollCanvas(f32),
    ScrollColumn(usize, f32),
    Follow(Point),
    Drop { reference: String, over: String, placement: Placement },
}

fn travel(from: Point, to: Point) -> f32 {
    (to[0] - from[0]).hypot(to[1] - from[1])
}

fn pan(press: &Press, to: Point) -> Effects<GestureEffect> {
    let mut effects = Effects::none();
    if let Grip::Canvas { left, column } = press.grip {
        effects.push(GestureEffect::ScrollCanvas(left - (to[0] - press.at[0])));
        if let Some((depth, top)) = column {
            effects.push(GestureEffect::ScrollColumn(depth, top - (to[1] - press.at[1])));
        }
    }
    effects
}

impl Gesture {
    pub fn on(&mut self, event: GestureEvent) -> Effects<GestureEffect> {
        use GestureEvent as On;
        match (std::mem::take(self), event) {
            (Self::Idle | Self::Settling, On::Press(press)) => {
                *self = Self::Pressed(press);
                Effects::none()
            }
            (Self::Pressed(press), On::Move { at, aim }) => match &press.grip {
                Grip::Canvas { .. } if travel(press.at, at) >= PAN_THRESHOLD => {
                    let effects = pan(&press, at);
                    *self = Self::Panning(press);
                    effects
                }
                Grip::Head { reference } if travel(press.at, at) >= DRAG_THRESHOLD => {
                    *self = Self::Dragging { reference: reference.clone(), at, aim };
                    Effects::one(GestureEffect::Follow(at))
                }
                _ => {
                    *self = Self::Pressed(press);
                    Effects::none()
                }
            },
            (Self::Panning(press), On::Move { at, .. }) => {
                let effects = pan(&press, at);
                *self = Self::Panning(press);
                effects
            }
            (Self::Dragging { reference, .. }, On::Move { at, aim }) => {
                *self = Self::Dragging { reference, at, aim };
                Effects::one(GestureEffect::Follow(at))
            }
            (Self::Dragging { reference, .. }, On::Release { aim }) => {
                *self = Self::Settling;
                match aim.filter(Aim::allowed) {
                    Some(Aim { over, placement, .. }) => Effects::one(GestureEffect::Drop { reference, over, placement }),
                    None => Effects::none(),
                }
            }
            (Self::Panning(_), On::Release { .. } | On::Cancel) | (Self::Dragging { .. }, On::Cancel) => {
                *self = Self::Settling;
                Effects::none()
            }
            (Self::Pressed(_), On::Release { .. } | On::Cancel) | (Self::Settling, On::Settled) => Effects::none(),
            (unmoved, _) => {
                *self = unmoved;
                Effects::none()
            }
        }
    }

    pub fn dragged(&self) -> Option<&str> {
        match self {
            Self::Dragging { reference, .. } => Some(reference),
            _ => None,
        }
    }

    pub fn aim(&self) -> Option<&Aim> {
        match self {
            Self::Dragging { aim, .. } => aim.as_ref(),
            _ => None,
        }
    }

    pub fn held(&self) -> bool {
        matches!(self, Self::Panning(_) | Self::Dragging { .. })
    }
}
