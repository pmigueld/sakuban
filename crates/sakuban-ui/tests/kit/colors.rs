use std::collections::BTreeMap;

use rune::Color;
use sakuban_ui::theme::colors::share;
use sakuban_ui::theme::{Accent, Colors, Ground, Palette};
use serde::Deserialize;

const LOOKS: [(Palette, bool); 6] = [
    (Palette::Neutral, false),
    (Palette::Neutral, true),
    (Palette::Catppuccin, false),
    (Palette::Catppuccin, true),
    (Palette::Solarized, false),
    (Palette::Solarized, true),
];

#[derive(Deserialize)]
struct Golden {
    palette: String,
    dark: bool,
    accent: String,
    page: BTreeMap<String, String>,
    chrome: BTreeMap<String, String>,
}

fn bytes(hex: &str) -> [u8; 4] {
    let value = u32::from_str_radix(&hex[1..], 16).unwrap();
    value.to_be_bytes()
}

fn differences(colors: &Colors, golden: &BTreeMap<String, String>) -> Vec<String> {
    let named: BTreeMap<_, _> = colors.named().into_iter().collect();
    golden
        .iter()
        .filter_map(|(role, wanted)| {
            let is = named.get(role.as_str()).unwrap_or_else(|| panic!("there is no role {role}")).hex();
            let apart = bytes(&is).iter().zip(bytes(wanted)).map(|(a, b)| a.abs_diff(b)).max().unwrap();
            (apart > 1).then(|| format!("{role}: {is}, was {wanted}"))
        })
        .collect()
}

#[test]
fn every_role_has_the_colour_it_had_in_the_style_sheets() {
    let golden: Vec<Golden> = serde_json::from_str(include_str!("colors.json")).unwrap();
    assert_eq!(golden.len(), LOOKS.len() * Accent::ALL.len());
    let mut wrong = Vec::new();
    for Golden { palette, dark, accent, page, chrome } in golden {
        let (of, dye) = (Palette::from_id(&palette).unwrap(), Accent::from_id(&accent).unwrap());
        for (ground, roles) in [(Ground::Page, page), (Ground::Chrome, chrome)] {
            let found = differences(&Colors::of(of, dark, dye, ground), &roles);
            wrong.extend(found.into_iter().map(|line| format!("{palette} dark={dark} {accent} {ground:?} {line}")));
        }
    }
    assert!(wrong.is_empty(), "{} roles differ:\n{}", wrong.len(), wrong.join("\n"));
}

fn encoded(color: Color) -> [f64; 4] {
    let curve = |value: f32| {
        let value = f64::from(value).clamp(0.0, 1.0);
        if value <= 0.003_130_8 { value * 12.92 } else { 1.055 * value.powf(1.0 / 2.4) - 0.055 }
    };
    [curve(color.r), curve(color.g), curve(color.b), f64::from(color.a)]
}

fn over(top: [f64; 4], bottom: [f64; 4]) -> [f64; 4] {
    let alpha = top[3] + bottom[3] * (1.0 - top[3]);
    let channel = |at: usize| (top[at] * top[3] + bottom[at] * bottom[3] * (1.0 - top[3])) / alpha;
    [channel(0), channel(1), channel(2), alpha]
}

fn luminance([r, g, b, _]: [f64; 4]) -> f64 {
    let channel = |value: f64| if value <= 0.039_28 { value / 12.92 } else { ((value + 0.055) / 1.055).powf(2.4) };
    0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

fn contrast(ink: Color, layers: &[Color]) -> f64 {
    let ground = layers.iter().map(|layer| encoded(*layer)).reduce(|under, layer| over(layer, under)).unwrap();
    assert!(ground[3] > 0.999, "the ground is not solid");
    let (a, b) = (luminance(over(encoded(ink), ground)), luminance(ground));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

type Roles<'a> = &'a [(&'static str, Color)];
type Grounds<'a> = &'a [(&'static str, Vec<Color>)];

#[derive(Default)]
struct Check {
    look: String,
    measured: usize,
    low: Vec<String>,
}

impl Check {
    fn at_least(&mut self, least: f64, where_: &str, inks: Roles, grounds: Grounds) {
        for (ink, color) in inks {
            for (ground, layers) in grounds {
                let ratio = contrast(*color, layers);
                self.measured += 1;
                if ratio < least {
                    self.low.push(format!("{}: {where_}: {ink} on {ground}: {ratio:.2} < {least}", self.look));
                }
            }
        }
    }

    fn text(&mut self, where_: &str, inks: Roles, grounds: Grounds) {
        self.at_least(4.5, where_, inks, grounds);
    }
}

macro_rules! roles {
    ($colors:expr; $($name:ident),+) => { [$((stringify!($name), $colors.$name)),+] };
}

fn measure(check: &mut Check, palette: Palette, dark: bool) {
    let page = Colors::of(palette, dark, Accent::Blue, Ground::Page);
    let chrome = Colors::of(palette, dark, Accent::Blue, Ground::Chrome);
    let clear = Color::TRANSPARENT;
    let tint = |color: Color, percent: f32| share(color, percent, clear);
    let sheets = |above: &[Color]| roles!(page; page, panel, raised).map(|(name, sheet)| (name, [&[sheet], above].concat()));
    let one = |name: &'static str, layers: &[Color]| [(name, layers.to_vec())];

    let text = roles!(page; ink, ink_2, ink_3);
    check.text("text on a sheet", &text, &sheets(&[]));
    check.text("a state on a sheet", &roles!(page; ok, warn, bad, info), &sheets(&[]));
    check.text("text in the header", &roles!(chrome; ink, ink_2, ink_3, warn), &one("chrome", &[page.chrome]));
    check.text("text on the desk", &roles!(page; desk_ink), &one("desk", &[page.desk]));
    for edge in roles!(page; well_border, control_border) {
        let surfaces = roles!(page; page, panel, raised, chrome).map(|(name, surface)| (name, vec![surface]));
        check.at_least(3.0, "the edge of a control", &[edge], &surfaces);
    }

    check.text("text in a row under the pointer", &roles!(page; ink, ink_2, ink_3, ok, warn, bad), &sheets(&[page.quiet_hover]));
    check.text("header text under the pointer", &roles!(chrome; ink, ink_2, ink_3, warn), &one("hovered chrome", &[page.chrome, chrome.quiet_hover]));
    check.text("text in a chosen row", &roles!(page; ink, ink_2, ok, warn, bad), &sheets(&[page.quiet_active]));
    check.text("header text in a chosen row", &roles!(chrome; ink, ink_2, warn), &one("active chrome", &[page.chrome, chrome.quiet_active]));

    let pressed = roles!(page; control_hover, control_active).map(|(name, fill)| (name, vec![fill]));
    check.text("the label of a hovered or pressed button", &roles!(page; ink, bad), &pressed);
    let danger = roles!(page; danger, danger_hover).map(|(name, fill)| (name, vec![fill]));
    check.text("the label on a danger button", &roles!(page; on_accent), &danger);

    check.text("a segment that is not chosen", &roles!(page; ink_2), &sheets(&[page.track]));
    check.text("a segment in the header that is not chosen", &roles!(chrome; ink_2), &one("track on chrome", &[page.chrome, page.track]));
    check.text("the chosen segment", &[("ink", page.ink), ("chrome ink", chrome.ink)], &one("thumb", &[page.thumb]));

    check.text("text on a half-lit card", &roles!(page; ink, ink_2, ink_3, bad), &one("card_near", &[page.card_near]));
    check.text("text on a card out of the light", &roles!(page; ink_2, ink_3, bad), &one("card_far", &[page.card_far]));
    check.text(
        "inline code on a card",
        &roles!(page; ink),
        &[("raised", vec![page.raised, tint(page.ink, 9.0)]), ("card_near", vec![page.card_near, tint(page.ink, 9.0)])],
    );
    check.text("inline code on a card out of the light", &roles!(page; ink_2), &one("card_far", &[page.card_far, tint(page.ink_2, 9.0)]));
    check.text("a half-lit card under the pointer", &roles!(page; ink), &one("card_near", &[page.card_near, page.quiet_hover]));
    check.text("a card out of the light under the pointer", &roles!(page; ink_2), &one("card_far", &[page.card_far, page.quiet_hover]));

    check.text("text on code", &roles!(page; ink, ink_2, ink_3, bad), &one("code_bg", &[page.code_bg]));
    check.text(
        "a line of a diff",
        &roles!(page; ink),
        &[("added", vec![page.raised, tint(page.ok, 13.0)]), ("deleted", vec![page.raised, tint(page.bad, 12.0)])],
    );
    check.text("the header of a hunk", &roles!(page; info), &one("hunk", &[page.raised, tint(page.info, 8.0)]));
    check.text(
        "an added or deleted word",
        &roles!(page; ink),
        &[("added", vec![page.code_bg, tint(page.ok, 20.0)]), ("deleted", vec![page.code_bg, tint(page.bad, 18.0)])],
    );
    check.at_least(3.0, "the bar of a meter", &roles!(page; viz), &sheets(&[page.track]));
    check.text("an empty column under the pointer", &roles!(page; desk_ink), &one("desk", &[page.desk, tint(page.desk_ink, 12.0)]));
    let dashes = [("dashes", share(page.desk_ink, 75.0, page.desk))];
    check.at_least(3.0, "the dashed edge of a place for a new card", &dashes, &one("desk", &[page.desk]));

    for accent in Accent::ALL {
        let dyed = Colors::of(palette, dark, *accent, Ground::Page);
        let link = roles!(dyed; accent_ink);
        let label = roles!(dyed; on_accent);
        check.text("the label on a primary button", &label, &roles!(dyed; accent, primary_hover).map(|(name, fill)| (name, vec![fill])));
        check.text("a link on a sheet", &link, &sheets(&[]));
        check.text("a pressed chip", &link, &one("accent_wash", &[dyed.accent_wash]));
        check.text("a link on a card out of the light", &link, &roles!(dyed; card_near, card_far).map(|(name, card)| (name, vec![card])));
        let around = roles!(dyed; page, raised, desk).map(|(name, surface)| (name, vec![surface]));
        check.at_least(3.0, "the line round a selected card", &roles!(dyed; accent), &around);
    }
}

#[test]
fn every_text_and_edge_stands_off_its_ground_in_every_set() {
    let mut check = Check::default();
    for (palette, dark) in LOOKS {
        check.look = format!("{} {}", palette.id(), if dark { "dark" } else { "light" });
        measure(&mut check, palette, dark);
    }
    assert_eq!(check.measured, 6 * 156, "the number of pairs measured");
    assert!(check.low.is_empty(), "{}", check.low.join("\n"));
}

#[test]
fn a_card_steps_out_of_the_desk_as_the_light_reaches_it() {
    for (palette, dark) in LOOKS {
        let colors = Colors::of(palette, dark, Accent::Blue, Ground::Page);
        let steps = [colors.desk, colors.card_far, colors.card_near, colors.card];
        for pair in steps.windows(2) {
            assert!(contrast(pair[0], &pair[1..]) >= 1.03, "{palette:?} dark={dark}");
        }
        assert!(contrast(colors.desk, &[colors.card]) >= 1.2, "{palette:?} dark={dark}");
    }
}
