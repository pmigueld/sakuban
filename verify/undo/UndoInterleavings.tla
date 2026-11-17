-------------------------- MODULE UndoInterleavings --------------------------
(***************************************************************************)
(* Chapter edits, undo and redo in the Sakuban page, against the server.   *)
(*                                                                         *)
(* One chapter. Its text is modeled by what the edits can change: the      *)
(* status of two sections, and how many times another program (an editor, *)
(* an agent, git) has written to it. Equal records are equal texts, which  *)
(* is what the page compares (`chapter.content === from`) and what the     *)
(* server compares (`baseHash`).                                           *)
(*                                                                         *)
(* Each action names the code it stands for. Paths are from the repo root. *)
(* The author asks for any mix of edits, undos and redos, up to MaxAsks.   *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS
  MaxAsks,    \* how many edits, undos and redos the author asks for in all
  MaxOthers,  \* how many times another program writes the chapter
  Ordered,    \* TRUE: the page receives events and answers in the order the server sent them
  Fix         \* TRUE: the page ignores a file older than the one it has (proposed, not in the code)

Sections == {"one", "two"}
Statuses == {"none", "ready", "done"}
Seed == [one |-> "none", two |-> "none", others |-> 0]

\* setSectionStatus, as used by setStatus in src/store/actions.ts
SetSt(t, sec, st) == [t EXCEPT ![sec] = st]

VARIABLES
  disk, rev, othersDone,           \* server: the chapter on disk, its revision, outside writes so far
  page, pageRev,                   \* page: its copy of the chapter (the store), and that copy's revision
  asks,                            \* how many actions the author has asked for
  queue, phase, attempt, start,    \* chapterQueues: jobs in turn, and the head job's progress
  waiting,                         \* waitingEdits: edits held until earlier undos and redos finish
  hAsked, hDone, turns, turnPhase, \* takeHistoryTurn: undos and redos, one at a time
  undoS, redoS,                    \* src/store/history.ts: stacks of [before, after]
  req,                             \* the write on its way to the server (at most one)
  net, evCh, ansCh,                \* what the server sends: one channel if Ordered, else two
  othersLost, falseAlarm,          \* what the properties look at
  intended, gUndo, gRedo           \* ghost: the same actions done one at a time, in the order asked

server  == << disk, rev, othersDone, req >>
chans   == << net, evCh, ansCh >>
history == << undoS, redoS >>
turnv   == << hAsked, hDone, turns, turnPhase, waiting >>
jobv    == << queue, phase, attempt, start >>
ghost   == << intended, gUndo, gRedo >>
flags   == << othersLost, falseAlarm >>
vars    == << server, chans, history, turnv, jobv, ghost, flags, page, pageRev, asks >>

Init ==
  /\ disk = Seed /\ rev = 0 /\ othersDone = 0 /\ req = << >>
  /\ page = Seed /\ pageRev = 0
  /\ asks = 0
  /\ queue = << >> /\ phase = "ready" /\ attempt = 0 /\ start = Seed
  /\ waiting = << >>
  /\ hAsked = 0 /\ hDone = 0 /\ turns = << >> /\ turnPhase = "settle"
  /\ undoS = << >> /\ redoS = << >>
  /\ net = << >> /\ evCh = << >> /\ ansCh = << >>
  /\ othersLost = FALSE /\ falseAlarm = FALSE
  /\ intended = Seed /\ gUndo = << >> /\ gRedo = << >>

Top(s) == s[Len(s)]
Pop(s) == SubSeq(s, 1, Len(s) - 1)

\* notify('error', ...): the author is told of a conflict. It is false when nobody else has written.
Alarm == falseAlarm' = (falseAlarm \/ othersDone = 0)

(* applyFiles, src/store/actions.ts: the page takes any file whose hash differs from its copy.  *)
(* With Fix, it takes a file only if it is newer than the one it has.                           *)
Apply(file, r) ==
  IF Fix THEN IF r > pageRev THEN page' = file /\ pageRev' = r ELSE UNCHANGED << page, pageRev >>
         ELSE page' = file /\ pageRev' = r

(* The server's messages. PUT /api/files in server/app.ts awaits watcher.flush() before it      *)
(* answers, so a write's event is always sent before its answer.                                *)
Send(msgs) ==
  IF Ordered THEN net' = net \o msgs /\ UNCHANGED << evCh, ansCh >>
  ELSE /\ evCh' = evCh \o SelectSeq(msgs, LAMBDA m : m.type = "event")
       /\ ansCh' = ansCh \o SelectSeq(msgs, LAMBDA m : m.type # "event")
       /\ UNCHANGED net

Ev(t, r) == [type |-> "event", file |-> t, rev |-> r]

(* takeHistoryTurn's finally: the turn is counted, and the edits that waited for it join the    *)
(* chapter queue in the order asked, before the next turn starts. `q` is the queue before that. *)
FinishTurnOnto(q) ==
  LET n == Len(SelectSeq(waiting, LAMBDA w : w.waitFor <= hDone + 1)) IN
  /\ hDone' = hDone + 1
  /\ turns' = Tail(turns)
  /\ turnPhase' = "settle"
  /\ waiting' = SubSeq(waiting, n + 1, Len(waiting))
  /\ queue' = q \o [i \in 1..n |-> waiting[i].job]
  /\ UNCHANGED hAsked

(******************************** The author ********************************)

(* setStatus -> editChapter: an edit asked while an undo or redo is unfinished waits for them. *)
AskEdit(sec, st) ==
  /\ asks < MaxAsks
  /\ asks' = asks + 1
  /\ LET job == [kind |-> "edit", sec |-> sec, st |-> st] IN
       IF hDone < hAsked
       THEN waiting' = Append(waiting, [job |-> job, waitFor |-> hAsked]) /\ UNCHANGED queue
       ELSE queue' = Append(queue, job) /\ UNCHANGED waiting
  /\ LET new == SetSt(intended, sec, st) IN
       IF new = intended THEN UNCHANGED ghost
       ELSE /\ intended' = new
            /\ gUndo' = Append(gUndo, [before |-> intended, after |-> new])
            /\ gRedo' = << >>
  /\ UNCHANGED << server, chans, history, page, pageRev, phase, attempt, start, hAsked, hDone, turns, turnPhase, flags >>

(* undo() and redo() take a history turn each, in the order asked. *)
AskHistory(kind) ==
  /\ asks < MaxAsks
  /\ asks' = asks + 1
  /\ hAsked' = hAsked + 1
  /\ turns' = Append(turns, kind)
  /\ IF kind = "undo"
     THEN IF gUndo = << >> THEN UNCHANGED ghost
          ELSE /\ intended' = Top(gUndo).before
               /\ gRedo' = Append(gRedo, Top(gUndo))
               /\ gUndo' = Pop(gUndo)
     ELSE IF gRedo = << >> THEN UNCHANGED ghost
          ELSE /\ intended' = Top(gRedo).after
               /\ gUndo' = Append(gUndo, Top(gRedo))
               /\ gRedo' = Pop(gRedo)
  /\ UNCHANGED << server, chans, history, jobv, page, pageRev, waiting, hDone, turnPhase, flags >>

YouEdit == \E sec \in Sections, st \in Statuses : AskEdit(sec, st)
YouUndo == AskHistory("undo")
YouRedo == AskHistory("redo")

(****************************** Another program *****************************)

SomeoneElseWrites ==
  /\ othersDone < MaxOthers
  /\ othersDone' = othersDone + 1
  /\ disk' = [disk EXCEPT !.others = @ + 1]
  /\ rev' = rev + 1
  /\ Send(<< Ev(disk', rev') >>)
  /\ UNCHANGED << req, history, turnv, jobv, ghost, flags, page, pageRev, asks >>

(******************************* History turns ******************************)

(* undo()/redo(): once the chapter queue is empty (settleChapterEdits), take the entry and     *)
(* queue its move (moveEntry -> editChapter with history off). With no entry, the turn ends.   *)
TurnStarts ==
  /\ turns # << >> /\ turnPhase = "settle" /\ queue = << >>
  /\ LET kind == Head(turns)
         stack == IF kind = "undo" THEN undoS ELSE redoS
     IN
     IF stack = << >>
     THEN FinishTurnOnto(<< >>) /\ UNCHANGED << history, phase, attempt, start >>
     ELSE LET e == Top(stack) IN
          /\ queue' = << [kind |-> "move", dir |-> kind, entry |-> e,
                          from |-> IF kind = "undo" THEN e.after ELSE e.before,
                          to   |-> IF kind = "undo" THEN e.before ELSE e.after] >>
          /\ IF kind = "undo" THEN undoS' = Pop(undoS) /\ UNCHANGED redoS
                              ELSE redoS' = Pop(redoS) /\ UNCHANGED undoS
          /\ turnPhase' = "moving"
          /\ UNCHANGED << hAsked, hDone, turns, waiting, phase, attempt, start >>
  /\ UNCHANGED << server, chans, ghost, flags, page, pageRev, asks >>

\* A move's outcome, back in undo()/redo(): done moves the entry across; failed puts it back.
MoveOutcome(j, outcome) ==
  CASE outcome = "done" /\ j.dir = "undo" -> redoS' = Append(redoS, j.entry) /\ UNCHANGED undoS
    [] outcome = "done" /\ j.dir = "redo" -> undoS' = Append(undoS, j.entry) /\ UNCHANGED redoS
    [] outcome = "failed" /\ j.dir = "undo" -> undoS' = Append(undoS, j.entry) /\ UNCHANGED redoS
    [] outcome = "failed" /\ j.dir = "redo" -> redoS' = Append(redoS, j.entry) /\ UNCHANGED undoS
    [] outcome = "stale" -> UNCHANGED history

\* The head job is over: the next one may start. A move job also ends its turn.
JobEnds(j, outcome) ==
  /\ phase' = "ready" /\ attempt' = 0
  /\ IF j.kind = "move"
     THEN FinishTurnOnto(Tail(queue)) /\ MoveOutcome(j, outcome)
     ELSE queue' = Tail(queue) /\ UNCHANGED << turnv >>

(******************************* Chapter jobs *******************************)

(* writeChapterEdit, one attempt: apply the edit to the page's copy. When it no longer applies *)
(* the author is told and nothing is written; when it changes nothing it is done; otherwise    *)
(* the page shows it at once and the write goes out with the copy's hash as baseHash.          *)
PageWrites ==
  /\ queue # << >> /\ phase = "ready"
  /\ LET j == Head(queue)
         content == IF j.kind = "edit" THEN SetSt(page, j.sec, j.st) ELSE j.to
     IN IF j.kind = "move" /\ page # j.from
        THEN /\ Alarm
             /\ JobEnds(j, "stale") /\ UNCHANGED start
             /\ UNCHANGED << server, chans, ghost, othersLost, page, pageRev, asks >>
        ELSE IF content = page
        THEN /\ JobEnds(j, "done") /\ UNCHANGED start
             /\ IF j.kind = "move" THEN TRUE ELSE UNCHANGED history
             /\ UNCHANGED << server, chans, ghost, flags, page, pageRev, asks >>
        ELSE /\ page' = content
             /\ req' = << [content |-> content, base |-> page] >>
             /\ start' = page
             /\ phase' = "waiting"
             /\ UNCHANGED << disk, rev, othersDone, chans, history, turnv, queue, attempt, ghost, flags, pageRev, asks >>

(* writeSpecFile, server/workspace.ts: write only if baseHash matches the disk, else 409 with   *)
(* the current file. watchSpec publishes the change before the route answers.                   *)
ServerAnswers ==
  /\ req # << >>
  /\ LET r == Head(req) IN
     IF r.base = disk
     THEN /\ othersLost' = (othersLost \/ r.content.others < disk.others)
          /\ disk' = r.content /\ rev' = rev + 1
          /\ Send(<< Ev(r.content, rev + 1), [type |-> "ok", file |-> r.content, rev |-> rev + 1] >>)
     ELSE /\ Send(<< [type |-> "conflict", file |-> disk, rev |-> rev] >>)
          /\ UNCHANGED << disk, rev, othersLost >>
  /\ req' = << >>
  /\ UNCHANGED << othersDone, history, turnv, jobv, ghost, falseAlarm, page, pageRev, asks >>

\* handleServerEvent 'files' -> applyFiles
PageGetsEvent(m) ==
  /\ Apply(m.file, m.rev)
  /\ UNCHANGED << server, history, turnv, jobv, ghost, flags, asks >>

(* writeChapterEdit after the answer. Success: applyFiles, and an author's edit is recorded    *)
(* (recordEdit, which clears redo). 409: applyFiles the current file and try again, three      *)
(* attempts in all, then "The chapter kept changing on disk" and the job fails.                *)
PageGetsAnswer(m) ==
  /\ phase = "waiting"
  /\ Apply(m.file, m.rev)
  /\ LET j == Head(queue) IN
     IF m.type = "ok"
     THEN /\ JobEnds(j, "done")
          /\ IF j.kind = "edit"
             THEN undoS' = Append(undoS, [before |-> start, after |-> m.file]) /\ redoS' = << >>
             ELSE TRUE
          /\ UNCHANGED << start, falseAlarm >>
     ELSE IF attempt + 1 = 3
     THEN /\ Alarm
          /\ JobEnds(j, "failed") /\ UNCHANGED start
          /\ IF j.kind = "edit" THEN UNCHANGED history ELSE TRUE
     ELSE /\ attempt' = attempt + 1 /\ phase' = "ready"
          /\ UNCHANGED << queue, start, history, turnv, falseAlarm >>
  /\ UNCHANGED << server, ghost, othersLost, asks >>

PageReceives ==
  IF Ordered
  THEN /\ net # << >>
       /\ net' = Tail(net)
       /\ IF Head(net).type = "event" THEN PageGetsEvent(Head(net)) ELSE PageGetsAnswer(Head(net))
       /\ UNCHANGED << evCh, ansCh >>
  ELSE \/ /\ evCh # << >> /\ evCh' = Tail(evCh) /\ PageGetsEvent(Head(evCh)) /\ UNCHANGED << net, ansCh >>
       \/ /\ ansCh # << >> /\ ansCh' = Tail(ansCh) /\ PageGetsAnswer(Head(ansCh)) /\ UNCHANGED << net, evCh >>

(********************************* Spec *************************************)

Quiescent ==
  /\ queue = << >> /\ waiting = << >> /\ turns = << >> /\ req = << >>
  /\ net = << >> /\ evCh = << >> /\ ansCh = << >>

\* Everything asked for has settled. Not a step anyone takes; it keeps TLC from calling this a deadlock.
AllSettled == Quiescent /\ asks = MaxAsks /\ othersDone = MaxOthers /\ UNCHANGED vars

Next ==
  \/ YouEdit \/ YouUndo \/ YouRedo
  \/ SomeoneElseWrites
  \/ TurnStarts \/ PageWrites \/ ServerAnswers \/ PageReceives
  \/ AllSettled

Spec == Init /\ [][Next]_vars

(******************************* Properties *********************************)

\* P1: once another program's text is on disk, no write from the page removes it.
OthersTextSurvives == ~othersLost

\* P2: with no outside writer, the chapter ends as if each action ran alone, in the order asked,
\* and the author is never told of a conflict that nobody caused.
AskOrderWins == (Quiescent /\ othersDone = 0) => disk = intended
NoFalseConflict == ~falseAlarm

\* P3: when everything has settled, the page shows what is on disk.
Converges == Quiescent => page = disk

\* P4 is TLC's deadlock check: every action asked for can settle.
=============================================================================
