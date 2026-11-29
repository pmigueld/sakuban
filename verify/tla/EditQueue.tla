------------------------------ MODULE EditQueue ------------------------------
EXTENDS Naturals, Sequences

CONSTANTS MaxAsks, Values

VARIABLES
  page,
  q,
  waiting,
  phase,
  flight,
  undoS,
  redoS,
  turns,
  hAsked,
  hDone,
  moving,
  asked,
  stale

vars == <<page, q, waiting, phase, flight, undoS, redoS, turns, hAsked, hDone, moving, asked, stale>>

Init ==
  /\ page = 1
  /\ q = <<>>
  /\ waiting = <<>>
  /\ phase = "idle"
  /\ flight = [kind |-> "none", at |-> 0, before |-> 0, after |-> 0, applied |-> FALSE]
  /\ undoS = <<>>
  /\ redoS = <<>>
  /\ turns = <<>>
  /\ hAsked = 0
  /\ hDone = 0
  /\ moving = FALSE
  /\ asked = 0
  /\ stale = FALSE

RECURSIVE InsertBySeq(_, _)
InsertBySeq(stack, entry) ==
  IF stack = <<>>
  THEN <<entry>>
  ELSE IF Head(stack).seq > entry.seq
       THEN <<entry>> \o stack
       ELSE <<Head(stack)>> \o InsertBySeq(Tail(stack), entry)

Last(s) == s[Len(s)]

NextSeq == asked + 1

RECURSIVE ForWaiting(_)
ForWaiting(ws) ==
  IF ws = <<>>
  THEN <<>>
  ELSE <<Head(ws).job>> \o ForWaiting(Tail(ws))

AskEdit(v) ==
  /\ asked < MaxAsks
  /\ LET job == [kind |-> "edit", at |-> NextSeq, waitFor |-> IF hAsked > hDone THEN hAsked ELSE 0, after |-> v]
     IN
     /\ IF hAsked > hDone
        THEN waiting' = Append(waiting, [waitFor |-> hAsked, job |-> job]) /\ UNCHANGED q
        ELSE /\ waiting' = waiting /\ q' = Append(q, job)
  /\ asked' = asked + 1
  /\ UNCHANGED <<page, phase, flight, undoS, redoS, turns, hAsked, hDone, moving, stale>>

AskUndo ==
  /\ asked < MaxAsks
  /\ turns' = Append(turns, "undo")
  /\ hAsked' = hAsked + 1
  /\ asked' = asked + 1
  /\ UNCHANGED <<page, q, waiting, phase, flight, undoS, redoS, hDone, moving, stale>>

AskRedo ==
  /\ asked < MaxAsks
  /\ turns' = Append(turns, "redo")
  /\ hAsked' = hAsked + 1
  /\ asked' = asked + 1
  /\ UNCHANGED <<page, q, waiting, phase, flight, undoS, redoS, hDone, moving, stale>>

TurnBegin ==
  /\ turns # <<>>
  /\ ~moving
  /\ q = <<>>
  /\ phase = "idle"
  /\ LET kind == Head(turns)
         stack == IF kind = "undo" THEN undoS ELSE redoS IN
     IF stack = <<>>
     THEN
       /\ hDone' = hDone + 1
       /\ turns' = Tail(turns)
       /\ LET admitted == SelectSeq(waiting, LAMBDA w : w.waitFor <= hDone + 1) IN
            /\ q' = ForWaiting(admitted)
            /\ waiting' = SubSeq(waiting, Len(admitted) + 1, Len(waiting))
       /\ UNCHANGED <<undoS, redoS, moving, phase, flight, page, hAsked, asked, stale>>
     ELSE LET e == Last(stack) IN
          /\ moving' = TRUE
          /\ IF kind = "undo" THEN undoS' = SubSeq(undoS, 1, Len(undoS) - 1) ELSE undoS' = undoS
          /\ IF kind = "redo" THEN redoS' = SubSeq(redoS, 1, Len(redoS) - 1) ELSE redoS' = redoS
          /\ q' = Append(q, [kind |-> "move", at |-> 0, waitFor |-> 0, entry |-> e,
                             from |-> IF kind = "undo" THEN e.after ELSE e.before,
                             to |-> IF kind = "undo" THEN e.before ELSE e.after])
          /\ UNCHANGED <<waiting, hDone, hAsked, turns, phase, flight, page, asked, stale>>

Begin ==
  /\ q # <<>>
  /\ phase = "idle"
  /\ LET job == Head(q) IN
     IF job.kind = "edit"
     THEN
       /\ flight' = [kind |-> "edit", at |-> job.at, before |-> page, after |-> job.after, applied |-> TRUE]
       /\ page' = job.after
     ELSE
       /\ IF page = job.from
          THEN /\ flight' = [kind |-> "move", at |-> 0, entry |-> job.entry, applied |-> TRUE]
               /\ page' = job.to
          ELSE /\ flight' = [kind |-> "move", at |-> 0, entry |-> job.entry, applied |-> FALSE]
               /\ page' = page
  /\ phase' = "writing"
  /\ UNCHANGED <<q, waiting, undoS, redoS, turns, hAsked, hDone, moving, asked, stale>>

Finish ==
  /\ phase = "writing"
  /\ LET job == flight IN
     IF job.kind = "edit"
     THEN
       /\ undoS' = InsertBySeq(undoS, [seq |-> job.at, before |-> job.before, after |-> job.after])
       /\ redoS' = <<>>
       /\ q' = Tail(q)
       /\ hDone' = hDone
       /\ moving' = moving
       /\ turns' = turns
       /\ waiting' = waiting
       /\ stale' = stale
     ELSE
       /\ IF job.applied
          THEN
            /\ IF Head(turns) = "undo"
               THEN /\ redoS' = Append(redoS, job.entry) /\ UNCHANGED undoS
               ELSE /\ undoS' = Append(undoS, job.entry) /\ UNCHANGED redoS
            /\ stale' = stale
          ELSE
            /\ stale' = TRUE
            /\ UNCHANGED <<undoS, redoS>>
       /\ hDone' = hDone + 1
       /\ moving' = FALSE
       /\ turns' = Tail(turns)
       /\ LET admitted == SelectSeq(waiting, LAMBDA w : w.waitFor <= hDone + 1) IN
            /\ q' = Tail(q) \o ForWaiting(admitted)
            /\ waiting' = SubSeq(waiting, Len(admitted) + 1, Len(waiting))
  /\ phase' = "idle"
  /\ flight' = [kind |-> "none", at |-> 0, before |-> 0, after |-> 0, applied |-> FALSE]
  /\ UNCHANGED <<page, hAsked, asked>>

Stable ==
  /\ q = <<>>
  /\ waiting = <<>>
  /\ turns = <<>>
  /\ ~moving
  /\ phase = "idle"

Stutter ==
  /\ Stable
  /\ UNCHANGED vars

Next ==
  \/ \E v \in Values : AskEdit(v)
  \/ AskUndo
  \/ AskRedo
  \/ TurnBegin
  \/ Begin
  \/ Finish
  \/ Stutter

Spec == Init /\ [][Next]_vars
  /\ WF_vars(TurnBegin) /\ WF_vars(Begin) /\ WF_vars(Finish)
  /\ WF_vars(\E v \in Values : AskEdit(v)) /\ WF_vars(AskUndo) /\ WF_vars(AskRedo)

EditsAreOrderedByAsk ==
  \A i, j \in 1..Len(undoS) : i < j => undoS[i].seq < undoS[j].seq

WaitedEditsStartAfterTheirTurn ==
  \A i \in 1..Len(q) : q[i].waitFor > 0 => hDone >= q[i].waitFor

StaleNever == stale = FALSE

EveryAskSettles ==
  <>[](asked = MaxAsks => Stable)

=============================================================================
