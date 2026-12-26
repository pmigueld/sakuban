# One debug check of Rune's paint is off

The root `Cargo.toml` turns debug assertions off for the crate `rune-runtime-paint`, and for no other. Rune is pinned to a commit; this can go when a commit without the fault is taken.

**The fault.** Between two frames, Rune's paint skips the nodes that did not change, and stops at every virtual list on the way because a list's place depends on more than its own node. It gathers those lists in the order of the tree (`fill_fits` in `keep_scan.rs`) and walks them as if they were in the order of their slots (`clamp_u32` in `keep/cold.rs`). The two orders differ once nodes have been removed and their slots are used again. Then a list is passed over, and the debug check in `finish_clean_span_fast` ends the program: "clean span own mismatch".

**When it shows.** Three virtual lists on one screen are enough. The columns view has one per column, and the contents beside it another, so opening the contents over the columns set it off.

**What is lost.** The check, and whatever else that crate asserts. The fault itself is in release builds too, where nothing checks for it. A list that is passed over is painted without its current growth origin, so at worst it lags a frame while its rows grow. A list that is stale or out of place in a release build is the first reason to look here.

**What else was weighed.** One virtual list in place of one per column would give up columns that scroll on their own. A copy of Rune with the list sorted would have to be kept up by hand for one line. Turning debug assertions off for all of Rune would hide the checks that find our own mistakes, such as two children with the same key.
