------------------------------ MODULE PageSync -------------------------------
EXTENDS Naturals, Sequences

CONSTANTS MaxEmits, MaxAsks, VersionedApply, Reordered

VARIABLES
  server,
  page,
  streamUp,
  missed,
  evq,
  asking,
  reqAt,
  replay,
  settled,
  loadAgain,
  emits,
  asks

vars == <<server, page, streamUp, missed, evq, asking, reqAt, replay, settled, loadAgain, emits, asks>>

Init ==
  /\ server = 0
  /\ page = 0
  /\ streamUp = TRUE
  /\ missed = FALSE
  /\ evq = <<>>
  /\ asking = FALSE
  /\ reqAt = 0
  /\ replay = <<>>
  /\ settled = TRUE
  /\ loadAgain = FALSE
  /\ emits = 0
  /\ asks = 0

RECURSIVE Fold(_, _)
Fold(seq, start) ==
  IF seq = <<>> THEN start ELSE Fold(Tail(seq), Head(seq))

RECURSIVE FoldFresh(_, _)
FoldFresh(seq, at) ==
  IF seq = <<>>
  THEN at
  ELSE FoldFresh(Tail(seq), IF Head(seq) > at THEN Head(seq) ELSE at)

Emit ==
  /\ emits < MaxEmits
  /\ server' = server + 1
  /\ emits' = emits + 1
  /\ IF streamUp
     THEN evq' = Append(evq, server + 1) /\ missed' = missed
     ELSE missed' = TRUE /\ evq' = evq
  /\ UNCHANGED <<page, streamUp, asking, reqAt, replay, settled, loadAgain, asks>>

DeliverAt(i) ==
  /\ evq # <<>>
  /\ i \in 1..Len(evq)
  /\ page' = IF VersionedApply /\ evq[i] < page THEN page ELSE evq[i]
  /\ IF asking THEN replay' = Append(replay, evq[i]) ELSE UNCHANGED replay
  /\ evq' = SubSeq(evq, 1, i - 1) \o SubSeq(evq, i + 1, Len(evq))
  /\ UNCHANGED <<server, streamUp, missed, asking, reqAt, settled, loadAgain, emits, asks>>

Deliver ==
  \/ /\ ~Reordered /\ DeliverAt(1)
  \/ /\ Reordered /\ \E i \in 1..Len(evq) : DeliverAt(i)

Ask ==
  /\ ~asking
  /\ settled
  /\ asks < MaxAsks
  /\ asking' = TRUE
  /\ settled' = FALSE
  /\ reqAt' = server
  /\ replay' = <<>>
  /\ loadAgain' = FALSE
  /\ asks' = asks + 1
  /\ UNCHANGED <<server, page, streamUp, missed, evq, emits>>

AskAgain ==
  /\ asking
  /\ ~loadAgain
  /\ asks < MaxAsks
  /\ loadAgain' = TRUE
  /\ asks' = asks + 1
  /\ UNCHANGED <<server, page, streamUp, missed, evq, asking, reqAt, replay, settled, emits>>

Answer ==
  /\ asking
  /\ page' = IF VersionedApply THEN FoldFresh(replay, reqAt) ELSE Fold(replay, reqAt)
  /\ IF loadAgain
     THEN
       /\ asking' = TRUE
       /\ settled' = FALSE
       /\ reqAt' = server
       /\ replay' = <<>>
       /\ loadAgain' = FALSE
     ELSE
       /\ asking' = FALSE
       /\ settled' = TRUE
       /\ UNCHANGED <<reqAt, replay, loadAgain>>
  /\ UNCHANGED <<server, streamUp, missed, evq, emits, asks>>

MissedRefresh ==
  /\ settled
  /\ missed
  /\ streamUp
  /\ asks < MaxAsks
  /\ asking' = TRUE
  /\ settled' = FALSE
  /\ reqAt' = server
  /\ replay' = <<>>
  /\ missed' = FALSE
  /\ loadAgain' = FALSE
  /\ asks' = asks + 1
  /\ UNCHANGED <<server, page, streamUp, evq, emits>>

StreamDown ==
  /\ streamUp
  /\ streamUp' = FALSE
  /\ evq' = <<>>
  /\ missed' = TRUE
  /\ UNCHANGED <<server, page, asking, reqAt, replay, settled, loadAgain, emits, asks>>

StreamUp ==
  /\ ~streamUp
  /\ streamUp' = TRUE
  /\ UNCHANGED <<server, page, missed, evq, asking, reqAt, replay, settled, loadAgain, emits, asks>>

Idle ==
  /\ UNCHANGED vars

Next ==
  \/ Emit \/ Deliver \/ Ask \/ AskAgain \/ Answer \/ MissedRefresh \/ StreamDown \/ StreamUp \/ Idle

Spec == Init /\ [][Next]_vars /\ WF_vars(Deliver) /\ WF_vars(Answer) /\ WF_vars(MissedRefresh) /\ WF_vars(Ask)

PageNeverAhead == page <= server

SettledShowsServer == (settled /\ ~asking /\ evq = <<>> /\ ~missed) => page = server

EveryLoadSettles == <>[](asks = MaxAsks => ~asking)

=============================================================================
