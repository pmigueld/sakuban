------------------------------ MODULE RunSlots -------------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS Runs, MaxRuns, Isolated, Setup

Phases == {"none", "preparing", "cancelling", "waiting", "settingUp", "starting",
           "cancellingStart", "running", "stopping", "finishing", "checking", "ended"}

VARIABLES
  phase,
  ready,
  started,
  unstarted,
  endedCount,
  removalTried,
  placeMade,
  hasPlace,
  making,
  launching,
  collecting,
  commands,
  closed,
  released

vars == <<phase, ready, started, unstarted, endedCount, removalTried, placeMade, hasPlace,
          making, launching, collecting, commands, closed, released>>

HoldsSlot(r) ==
  \/ phase[r] = "settingUp"
  \/ phase[r] = "starting"
  \/ phase[r] = "cancellingStart"
  \/ phase[r] = "running"
  \/ phase[r] = "stopping"
  \/ (phase[r] = "finishing" /\ ~unstarted[r])
  \/ phase[r] = "checking"

HolderCount == Cardinality({r \in Runs : HoldsSlot(r)})

InFlight == making + launching + collecting + commands

Init ==
  /\ phase = [r \in Runs |-> "none"]
  /\ ready = [r \in Runs |-> FALSE]
  /\ started = [r \in Runs |-> FALSE]
  /\ unstarted = [r \in Runs |-> FALSE]
  /\ endedCount = [r \in Runs |-> 0]
  /\ removalTried = [r \in Runs |-> FALSE]
  /\ placeMade = [r \in Runs |-> FALSE]
  /\ hasPlace = [r \in Runs |-> FALSE]
  /\ making = 0
  /\ launching = 0
  /\ collecting = 0
  /\ commands = 0
  /\ closed = FALSE
  /\ released = FALSE

Create(r) ==
  /\ phase[r] = "none"
  /\ ~closed
  /\ phase' = [phase EXCEPT ![r] = "preparing"]
  /\ making' = making + 1
  /\ UNCHANGED <<ready, started, unstarted, endedCount, removalTried, placeMade, hasPlace, launching, collecting, commands, closed, released>>

MakeOk(r) ==
  /\ phase[r] \in {"preparing", "cancelling"}
  /\ making > 0
  /\ phase' = [phase EXCEPT ![r] = IF phase[r] = "preparing" THEN "waiting" ELSE "finishing"]
  /\ IF phase[r] = "cancelling"
     THEN unstarted' = [unstarted EXCEPT ![r] = TRUE]
     ELSE unstarted' = unstarted
  /\ ready' = [ready EXCEPT ![r] = TRUE]
  /\ placeMade' = [placeMade EXCEPT ![r] = placeMade[r] \/ Isolated]
  /\ hasPlace' = [hasPlace EXCEPT ![r] = Isolated]
  /\ making' = making - 1
  /\ UNCHANGED <<started, endedCount, removalTried, launching, collecting, commands, closed, released>>

MakeFailed(r) ==
  /\ phase[r] \in {"preparing", "cancelling"}
  /\ making > 0
  /\ phase' = [phase EXCEPT ![r] = "finishing"]
  /\ unstarted' = [unstarted EXCEPT ![r] = TRUE]
  /\ removalTried' = [removalTried EXCEPT ![r] = TRUE]
  /\ hasPlace' = [hasPlace EXCEPT ![r] = FALSE]
  /\ making' = making - 1
  /\ UNCHANGED <<ready, started, endedCount, placeMade, launching, collecting, commands, closed, released>>

CancelPreparing(r) ==
  /\ phase[r] = "preparing"
  /\ phase' = [phase EXCEPT ![r] = "cancelling"]
  /\ UNCHANGED <<ready, started, unstarted, endedCount, removalTried, placeMade, hasPlace, making, launching, collecting, commands, closed, released>>

CancelWaiting(r) ==
  /\ phase[r] = "waiting"
  /\ phase' = [phase EXCEPT ![r] = "finishing"]
  /\ unstarted' = [unstarted EXCEPT ![r] = TRUE]
  /\ removalTried' = [removalTried EXCEPT ![r] = TRUE]
  /\ hasPlace' = [hasPlace EXCEPT ![r] = FALSE]
  /\ UNCHANGED <<ready, started, endedCount, placeMade, making, launching, collecting, commands, closed, released>>

Pump(r) ==
  /\ phase[r] = "waiting"
  /\ ~closed
  /\ HolderCount < MaxRuns
  /\ IF Setup
     THEN /\ phase' = [phase EXCEPT ![r] = "settingUp"]
          /\ commands' = commands + 1
          /\ launching' = launching
     ELSE /\ phase' = [phase EXCEPT ![r] = "starting"]
          /\ launching' = launching + 1
          /\ commands' = commands
  /\ UNCHANGED <<ready, started, unstarted, endedCount, removalTried, placeMade, hasPlace, making, collecting, closed, released>>

SetupDone(r) ==
  /\ phase[r] = "settingUp"
  /\ commands > 0
  /\ phase' = [phase EXCEPT ![r] = "starting"]
  /\ commands' = commands - 1
  /\ launching' = launching + 1
  /\ UNCHANGED <<ready, started, unstarted, endedCount, removalTried, placeMade, hasPlace, making, collecting, closed, released>>

SetupFailed(r) ==
  /\ phase[r] = "settingUp"
  /\ commands > 0
  /\ phase' = [phase EXCEPT ![r] = "finishing"]
  /\ unstarted' = [unstarted EXCEPT ![r] = TRUE]
  /\ commands' = commands - 1
  /\ UNCHANGED <<ready, started, endedCount, removalTried, placeMade, hasPlace, making, launching, collecting, closed, released>>

CancelStarting(r) ==
  /\ phase[r] = "starting"
  /\ phase' = [phase EXCEPT ![r] = "cancellingStart"]
  /\ UNCHANGED <<ready, started, unstarted, endedCount, removalTried, placeMade, hasPlace, making, launching, collecting, commands, closed, released>>

StartAgent(r) ==
  /\ phase[r] = "starting"
  /\ launching > 0
  /\ phase' = [phase EXCEPT ![r] = "running"]
  /\ started' = [started EXCEPT ![r] = TRUE]
  /\ launching' = launching - 1
  /\ UNCHANGED <<ready, unstarted, endedCount, removalTried, placeMade, hasPlace, making, collecting, commands, closed, released>>

StartWhileCancelling(r) ==
  /\ phase[r] = "cancellingStart"
  /\ launching > 0
  /\ phase' = [phase EXCEPT ![r] = "stopping"]
  /\ started' = [started EXCEPT ![r] = TRUE]
  /\ launching' = launching - 1
  /\ UNCHANGED <<ready, unstarted, endedCount, removalTried, placeMade, hasPlace, making, collecting, commands, closed, released>>

LaunchFailed(r) ==
  /\ phase[r] \in {"starting", "cancellingStart"}
  /\ launching > 0
  /\ phase' = [phase EXCEPT ![r] = "finishing"]
  /\ unstarted' = [unstarted EXCEPT ![r] = TRUE]
  /\ launching' = launching - 1
  /\ UNCHANGED <<ready, started, endedCount, removalTried, placeMade, hasPlace, making, collecting, commands, closed, released>>

AgentExits(r) ==
  /\ phase[r] = "running"
  /\ phase' = [phase EXCEPT ![r] = "finishing"]
  /\ collecting' = collecting + 1
  /\ UNCHANGED <<ready, started, unstarted, endedCount, removalTried, placeMade, hasPlace, making, launching, commands, closed, released>>

CancelRunning(r) ==
  /\ phase[r] = "running"
  /\ phase' = [phase EXCEPT ![r] = "stopping"]
  /\ UNCHANGED <<ready, started, unstarted, endedCount, removalTried, placeMade, hasPlace, making, launching, collecting, commands, closed, released>>

Stopped(r) ==
  /\ phase[r] = "stopping"
  /\ phase' = [phase EXCEPT ![r] = "finishing"]
  /\ collecting' = collecting + 1
  /\ UNCHANGED <<ready, started, unstarted, endedCount, removalTried, placeMade, hasPlace, making, launching, commands, closed, released>>

RemovePlace(r) ==
  /\ phase[r] = "finishing"
  /\ unstarted[r]
  /\ hasPlace[r]
  /\ removalTried' = [removalTried EXCEPT ![r] = TRUE]
  /\ hasPlace' = [hasPlace EXCEPT ![r] = FALSE]
  /\ UNCHANGED <<phase, ready, started, unstarted, endedCount, placeMade, making, launching, collecting, commands, closed, released>>

FinalizeStarted(r) ==
  /\ phase[r] = "finishing"
  /\ ~unstarted[r]
  /\ collecting > 0
  /\ phase' = [phase EXCEPT ![r] = "ended"]
  /\ endedCount' = [endedCount EXCEPT ![r] = @ + 1]
  /\ collecting' = collecting - 1
  /\ UNCHANGED <<ready, started, unstarted, removalTried, placeMade, hasPlace, making, launching, commands, closed, released>>

FinalizeUnstarted(r) ==
  /\ phase[r] = "finishing"
  /\ unstarted[r]
  /\ ~hasPlace[r]
  /\ phase' = [phase EXCEPT ![r] = "ended"]
  /\ endedCount' = [endedCount EXCEPT ![r] = @ + 1]
  /\ UNCHANGED <<ready, started, unstarted, removalTried, placeMade, hasPlace, making, launching, collecting, commands, closed, released>>

BeginCheck(r) ==
  /\ phase[r] = "finishing"
  /\ ~unstarted[r]
  /\ collecting > 0
  /\ phase' = [phase EXCEPT ![r] = "checking"]
  /\ collecting' = collecting - 1
  /\ UNCHANGED <<ready, started, unstarted, endedCount, removalTried, placeMade, hasPlace, making, launching, commands, closed, released>>

CheckDone(r) ==
  /\ phase[r] = "checking"
  /\ phase' = [phase EXCEPT ![r] = "ended"]
  /\ endedCount' = [endedCount EXCEPT ![r] = @ + 1]
  /\ UNCHANGED <<ready, started, unstarted, removalTried, placeMade, hasPlace, making, launching, collecting, commands, closed, released>>

Close ==
  /\ ~closed
  /\ closed' = TRUE
  /\ UNCHANGED <<phase, ready, started, unstarted, endedCount, removalTried, placeMade, hasPlace, making, launching, collecting, commands, released>>

Release ==
  /\ closed
  /\ ~released
  /\ InFlight = 0
  /\ released' = TRUE
  /\ UNCHANGED <<phase, ready, started, unstarted, endedCount, removalTried, placeMade, hasPlace, making, launching, collecting, commands, closed>>

Restart ==
  /\ released
  /\ closed
  /\ LET stopped == {r \in Runs : phase[r] = "preparing" \/ phase[r] = "cancelling" \/ phase[r] = "waiting"} IN
     /\ closed' = FALSE
     /\ released' = FALSE
     /\ phase' = [r \in Runs |-> IF r \in stopped THEN "finishing" ELSE phase[r]]
     /\ unstarted' = [r \in Runs |-> IF r \in stopped THEN TRUE ELSE unstarted[r]]
  /\ UNCHANGED <<ready, started, endedCount, removalTried, placeMade, hasPlace, making, launching, collecting, commands>>

LaunchRefusedOnClose(r) ==
  /\ phase[r] \in {"starting", "cancellingStart"}
  /\ closed
  /\ launching > 0
  /\ phase' = [phase EXCEPT ![r] = "finishing"]
  /\ unstarted' = [unstarted EXCEPT ![r] = TRUE]
  /\ launching' = launching - 1
  /\ UNCHANGED <<ready, started, endedCount, removalTried, placeMade, hasPlace, making, collecting, commands, closed, released>>

Step ==
  \/ \E r \in Runs : Create(r)
  \/ \E r \in Runs : MakeOk(r)
  \/ \E r \in Runs : MakeFailed(r)
  \/ \E r \in Runs : CancelPreparing(r)
  \/ \E r \in Runs : CancelWaiting(r)
  \/ \E r \in Runs : Pump(r)
  \/ \E r \in Runs : SetupDone(r)
  \/ \E r \in Runs : SetupFailed(r)
  \/ \E r \in Runs : CancelStarting(r)
  \/ \E r \in Runs : StartAgent(r)
  \/ \E r \in Runs : StartWhileCancelling(r)
  \/ \E r \in Runs : LaunchFailed(r)
  \/ \E r \in Runs : LaunchRefusedOnClose(r)
  \/ \E r \in Runs : AgentExits(r)
  \/ \E r \in Runs : CancelRunning(r)
  \/ \E r \in Runs : Stopped(r)
  \/ \E r \in Runs : RemovePlace(r)
  \/ \E r \in Runs : FinalizeStarted(r)
  \/ \E r \in Runs : FinalizeUnstarted(r)
  \/ \E r \in Runs : BeginCheck(r)
  \/ \E r \in Runs : CheckDone(r)
  \/ Close

Next ==
  \/ /\ ~released
     /\ Step
  \/ Release
  \/ Restart

RunStep(r) ==
  \/ Create(r)
  \/ MakeOk(r)
  \/ MakeFailed(r)
  \/ CancelPreparing(r)
  \/ CancelWaiting(r)
  \/ Pump(r)
  \/ SetupDone(r)
  \/ SetupFailed(r)
  \/ CancelStarting(r)
  \/ StartAgent(r)
  \/ StartWhileCancelling(r)
  \/ LaunchFailed(r)
  \/ LaunchRefusedOnClose(r)
  \/ AgentExits(r)
  \/ CancelRunning(r)
  \/ Stopped(r)
  \/ RemovePlace(r)
  \/ FinalizeStarted(r)
  \/ FinalizeUnstarted(r)
  \/ BeginCheck(r)
  \/ CheckDone(r)

Fairness == \A r \in Runs : WF_vars(RunStep(r))

Spec == Init /\ [][Next]_vars /\ Fairness

SlotLimit == HolderCount <= MaxRuns

PlaceBeforeStart ==
  \A r \in Runs : (phase[r] \in {"settingUp", "starting", "cancellingStart"} => ready[r]) /\ (phase[r] \in {"running", "stopping"} => started[r])

EndedOnce ==
  \A r \in Runs : endedCount[r] <= 1

ReleaseSound ==
  released => closed /\ InFlight = 0

UnstartedPlaceHandled ==
  \A r \in Runs : (phase[r] = "ended" /\ unstarted[r]) => (removalTried[r] \/ ~placeMade[r])

EventuallyEnded ==
  \A r \in Runs : (phase[r] # "none") ~> (phase[r] = "ended")

=============================================================================
