------------------------------ MODULE SpecScans ------------------------------
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS MaxRequests

Modes == {"tick", "flush", "open"}

Rank(m) == CASE m = "tick" -> 0 [] m = "flush" -> 1 [] OTHER -> 2

MaxMode(ms) == CHOOSE m \in ms : \A other \in ms : Rank(other) <= Rank(m)

VARIABLES
  clock,
  nextId,
  waiting,
  busy,
  runMode,
  startedAt,
  served

vars == <<clock, nextId, waiting, busy, runMode, startedAt, served>>

Init ==
  /\ clock = 0
  /\ nextId = 1
  /\ waiting = {}
  /\ busy = FALSE
  /\ runMode = "tick"
  /\ startedAt = 0
  /\ served = {}

Request(m) ==
  /\ nextId <= MaxRequests
  /\ waiting' = waiting \cup {[id |-> nextId, mode |-> m, at |-> clock]}
  /\ nextId' = nextId + 1
  /\ clock' = clock + 1
  /\ UNCHANGED <<busy, runMode, startedAt, served>>

Start ==
  /\ ~busy
  /\ waiting # {}
  /\ LET modes == {r.mode : r \in waiting} IN
       /\ runMode' = MaxMode(modes)
       /\ startedAt' = clock
  /\ busy' = TRUE
  /\ clock' = clock + 1
  /\ UNCHANGED <<nextId, waiting, served>>

End ==
  /\ busy
  /\ LET batch == {r \in waiting : r.at < startedAt} IN
       /\ served' = served \cup
            {[id |-> r.id, mode |-> r.mode, at |-> r.at, scanMode |-> runMode, scanStart |-> startedAt] : r \in batch}
       /\ waiting' = waiting \ batch
  /\ busy' = FALSE
  /\ clock' = clock + 1
  /\ UNCHANGED <<nextId, runMode, startedAt>>

Idle ==
  /\ UNCHANGED vars

Next ==
  \/ \E m \in Modes : Request(m)
  \/ Start
  \/ End
  \/ Idle

Spec == Init /\ [][Next]_vars /\ WF_vars(Start) /\ WF_vars(End)

FreshAnswers ==
  \A s \in served : s.scanStart >= s.at /\ Rank(s.scanMode) >= Rank(s.mode)

EveryRequestIsServed ==
  <>[](nextId > MaxRequests => waiting = {})

=============================================================================
