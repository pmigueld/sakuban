use std::collections::BTreeMap;

use sakuban_ui::theme::{Accent, Mode, Palette, PreferenceEvent, Preferences};

fn read(stored: &[(&str, &str)]) -> Preferences {
    let stored: BTreeMap<_, _> = stored.iter().copied().collect();
    Preferences::read(|key| stored.get(key).map(|value| (*value).to_owned()))
}

#[test]
fn nothing_stored_follows_the_system_in_neutral_blue() {
    assert_eq!(read(&[]), Preferences { mode: Mode::System, palette: Palette::Neutral, accent: Accent::Blue });
}

#[test]
fn a_choice_is_read_back_from_what_it_stored() {
    let mut chosen = Preferences::default();
    let mut stored = Vec::new();
    for mode in Mode::ALL {
        for palette in Palette::ALL {
            for accent in Accent::ALL {
                stored.clear();
                for event in [PreferenceEvent::SetMode(*mode), PreferenceEvent::SetPalette(*palette), PreferenceEvent::SetAccent(*accent)] {
                    let kept = chosen.on(event);
                    stored.push((kept.key, kept.value));
                }
                assert_eq!(chosen, Preferences { mode: *mode, palette: *palette, accent: *accent });
                assert_eq!(read(&stored), chosen);
            }
        }
    }
    assert_eq!(stored.iter().map(|(key, _)| *key).collect::<Vec<_>>(), ["sakuban_mode", "sakuban_palette", "sakuban_active_highlight_style"]);
}

#[test]
fn the_theme_of_an_older_sakuban_is_carried_over_until_a_choice_is_made() {
    let old = |theme| read(&[("sakuban_canvas_theme", theme)]);
    let seen = |preferences: Preferences| (preferences.mode, preferences.palette);
    assert_eq!(seen(old("dark")), (Mode::Dark, Palette::Neutral));
    assert_eq!(seen(old("paper")), (Mode::Light, Palette::Neutral));
    assert_eq!(seen(old("ocean")), (Mode::Light, Palette::Neutral));
    assert_eq!(seen(old("solarized-light")), (Mode::Light, Palette::Solarized));
    assert_eq!(seen(old("solarized-dark")), (Mode::Dark, Palette::Solarized));
    assert_eq!(seen(old("something else")), (Mode::System, Palette::Neutral));
    assert_eq!(
        seen(read(&[("sakuban_canvas_theme", "solarized-dark"), ("sakuban_mode", "light"), ("sakuban_palette", "catppuccin")])),
        (Mode::Light, Palette::Catppuccin)
    );
}

#[test]
fn a_value_nobody_knows_falls_back() {
    let odd = read(&[
        ("sakuban_mode", "DARK"),
        ("sakuban_palette", "gruvbox"),
        ("sakuban_active_highlight_style", "pink"),
        ("sakuban_canvas_theme", "solarized-dark"),
    ]);
    assert_eq!(odd, Preferences { mode: Mode::Dark, palette: Palette::Neutral, accent: Accent::Blue });
}

#[test]
fn only_the_automatic_mode_follows_the_system() {
    for system_is_dark in [false, true] {
        assert_eq!(Mode::System.is_dark(system_is_dark), system_is_dark);
        assert!(!Mode::Light.is_dark(system_is_dark));
        assert!(Mode::Dark.is_dark(system_is_dark));
    }
}
