# A window that turns without end is slowed down

The desktop app rests for a tenth of a second when its window is turned more often than any display or mouse can ask for (`crates/sakuban-app/src/pace.rs`). Rune is pinned to a commit; this can go when a commit without the fault is taken.

**The fault.** A font for characters that ours do not have arrives a moment after the first frame. Rune then asks for a frame that lays the text out again, and goes on asking at the end of every turn until one has (`follow_font_families` and `about_to_wait_in_turn`). A window that is covered lays nothing out. So its loop turns some 90,000 times a second and keeps one processor core busy until somebody uncovers the window.

**When it shows.** The app has to be opened while its window cannot be seen, for example behind a locked screen or a full-screen window. Once the text has been laid out with the font, covering the window is harmless.

**What it does.** Rune tells the app nothing about being covered, but calls it at every turn. Two hundred turns in a tenth of a second are the sign. That is twice what a mouse that reports every millisecond causes, and a display asks for far fewer. After a rest, eight turns in four milliseconds are enough, so nearly all of the time is spent at rest: 2 % of a core was measured in place of 100 %. An answer from the engine or a request to quit waits for a tenth of a second at most, and only then.

**What else was weighed.** Loading every font before the first frame would delay each start, and no list of fonts covers what an author may write. A copy of Rune with that one check changed would have to be kept up by hand.
