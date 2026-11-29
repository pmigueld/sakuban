------------------------------ MODULE EditQueue ------------------------------
EXTENDS Naturals, Sequences

CONSTANTS MaxAsks, Values

Chapters == {"one", "two"}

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
  /\ page = [c \in Chapters |-> 1]
  /\ q = [c \in Chapters |-> <<>>]
  /\ waiting = [c \in Chapters |-> <<>>]
  /\ phase = "idle"
  /\ flight = [kind |-> "none", chapter |-> "one", at |-> 0, before |-> 0, after |-> 0, applied |-> FALSE]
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

Admitted(stack) == SelectSeq(stack, LAMBDA w : w.waitFor <= hDone + 1)

AllQueuesEmpty == \A c \in Chapters : q[c] = <<>>

AskEdit(c, v) ==
  /\ asked < MaxAsks
  /\ LET job == [kind |-> "edit", at |-> NextSeq, chapter |-> c, waitFor |-> IF hAsked > hDone THEN hAsked ELSE 0, after |-> v]
     IN
     /\ IF hAsked > hDone
        THEN waiting' = [waiting EXCEPT ![c] = Append(waiting[c], [waitFor |-> hAsked, job |-> job])]
        ELSE q' = [q EXCEPT ![c] = Append(q[c], job)]
  /\ IF hAsked > hDone THEN UNCHANGED q ELSE UNCHANGED waiting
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
  /\ AllQueuesEmpty
  /\ phase = "idle"
  /\ LET kind == Head(turns)
     IN
     IF (kind = "undo" /\ undoS = <<>>) \/ (kind = "redo" /\ redoS = <<>>)
     THEN
       /\ hDone' = hDone + 1
       /\ turns' = Tail(turns)
       /\ q' = [c \in Chapters |-> ForWaiting(Admitted(waiting[c]))]
       /\ waiting' = [c \in Chapters |-> SubSeq(waiting[c], Len(Admitted(waiting[c])) + 1, Len(waiting[c]))]
       /\ UNCHANGED <<undoS, redoS, moving, phase, flight, page, hAsked, asked, stale>>
     ELSE
       LET e == Last(IF kind = "undo" THEN undoS ELSE redoS)
           c == e.chapter
       IN
       /\ moving' = TRUE
       /\ IF kind = "undo" THEN undoS' = SubSeq(undoS, 1, Len(undoS) - 1) ELSE undoS' = undoS
       /\ IF kind = "redo" THEN redoS' = SubSeq(redoS, 1, Len(redoS) - 1) ELSE redoS' = redoS
       /\ q' = [q EXCEPT ![c] = Append(q[c], [kind |-> "move", at |-> 0, chapter |-> c, waitFor |-> 0, entry |-> e,
                                              from |-> IF kind = "undo" THEN e.after ELSE e.before,
                                              to |-> IF kind = "undo" THEN e.before ELSE e.after])]
       /\ UNCHANGED <<waiting, hDone, hAsked, turns, phase, flight, page, asked, stale>>

BeginOn(c) ==
  /\ phase = "idle"
  /\ q[c] # <<>>
  /\ LET job == Head(q[c])
     IN
     IF job.kind = "edit"
     THEN
       /\ flight' = [kind |-> "edit", chapter |-> c, at |-> job.at, before |-> page[c], after |-> job.after, applied |-> TRUE]
       /\ page' = [page EXCEPT ![c] = job.after]
     ELSE
       /\ IF page[c] = job.from
          THEN
            /\ flight' = [kind |-> "move", chapter |-> c, at |-> 0, entry |-> job.entry, applied |-> TRUE]
            /\ page' = [page EXCEPT ![c] = job.to]
          ELSE
            /\ flight' = [kind |-> "move", chapter |-> c, at |-> 0, entry |-> job.entry, applied |-> FALSE]
            /\ page' = page
  /\ phase' = "writing"
  /\ UNCHANGED <<q, waiting, undoS, redoS, turns, hAsked, hDone, moving, asked, stale>>

Begin == \E c \in Chapters : BeginOn(c)

Finish ==
  /\ phase = "writing"
  /\ LET job == flight
         c == job.chapter
     IN
     IF job.kind = "edit"
     THEN
       /\ undoS' = InsertBySeq(undoS, [seq |-> job.at, chapter |-> c, before |-> job.before, after |-> job.after])
       /\ redoS' = <<>>
       /\ q' = [q EXCEPT ![c] = Tail(q[c])]
       /\ UNCHANGED <<hDone, moving, turns, waiting, stale>>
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
       /\ q' = [d \in Chapters |-> (IF d = c THEN Tail(q[d]) ELSE q[d]) \o ForWaiting(Admitted(waiting[d]))]
       /\ waiting' = [d \in Chapters |-> SubSeq(waiting[d], Len(Admitted(waiting[d])) + 1, Len(waiting[d]))]
  /\ phase' = "idle"
  /\ flight' = [kind |-> "none", chapter |-> "one", at |-> 0, before |-> 0, after |-> 0, applied |-> FALSE]
  /\ UNCHANGED <<page, hAsked, asked>>

Stable ==
  /\ AllQueuesEmpty
  /\ \A c \in Chapters : waiting[c] = <<>>
  /\ turns = <<>>
  /\ ~moving
  /\ phase = "idle"

Stutter ==
  /\ Stable
  /\ UNCHANGED vars

Next ==
  \/ \E c \in Chapters : \E v \in Values : AskEdit(c, v)
  \/ AskUndo
  \/ AskRedo
  \/ TurnBegin
  \/ Begin
  \/ Finish
  \/ Stutter

Spec == Init /\ [][Next]_vars
  /\ WF_vars(TurnBegin) /\ WF_vars(Begin) /\ WF_vars(Finish)
  /\ WF_vars(\E c \in Chapters : \E v \in Values : AskEdit(c, v)) /\ WF_vars(AskUndo) /\ WF_vars(AskRedo)

EditsAreOrderedByAsk ==
  /\ \A i, j \in 1..Len(undoS) : i < j => undoS[i].seq < undoS[j].seq
  /\ \A i, j \in 1..Len(redoS) : i < j => redoS[i].seq > redoS[j].seq

WaitedEditsStartAfterTheirTurn ==
  \A c \in Chapters : \A i \in 1..Len(q[c]) : q[c][i].waitFor > 0 => hDone >= q[c][i].waitFor

StaleNever == stale = FALSE

EveryAskSettles ==
  <>[](asked = MaxAsks => Stable)

=============================================================================
