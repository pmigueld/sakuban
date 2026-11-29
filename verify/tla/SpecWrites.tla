----------------------------- MODULE SpecWrites -----------------------------
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Clients, MaxAsks, Serialised, OutsideAtAnyTime, Residual

Values == {"a", "b"}
Texts == Values \union {"none"}
Inodes == {"i0", "i1", "i2"}

VARIABLES
  text,
  path,
  views,
  asked,
  reqBase,
  reqContent,
  stage,
  checked,
  hold,
  saw,
  pending,
  queue,
  queued,
  lost,
  refused

vars == <<text, path, views, asked, reqBase, reqContent, stage, checked, hold, saw, pending, queue, queued, lost, refused>>

Writing == {c \in Clients : stage[c] # "none" /\ stage[c] # "queued"}
InsideGap == \E c \in Clients : stage[c] = "renaming"

Init ==
  /\ text = [i \in Inodes |-> "a"]
  /\ path = "i0"
  /\ views = [c \in Clients |-> "a"]
  /\ asked = [c \in Clients |-> 0]
  /\ reqBase = [c \in Clients |-> "a"]
  /\ reqContent = [c \in Clients |-> "a"]
  /\ stage = [c \in Clients |-> "none"]
  /\ checked = [c \in Clients |-> "none"]
  /\ hold = [c \in Clients |-> "none"]
  /\ saw = [c \in Clients |-> "nothing"]
  /\ pending = [c \in Clients |-> "none"]
  /\ queue = <<>>
  /\ queued = <<>>
  /\ lost = FALSE
  /\ refused = FALSE

Ask(c, v) ==
  /\ stage[c] = "none"
  /\ asked[c] < MaxAsks
  /\ stage' = [stage EXCEPT ![c] = "queued"]
  /\ reqBase' = [reqBase EXCEPT ![c] = views[c]]
  /\ reqContent' = [reqContent EXCEPT ![c] = v]
  /\ asked' = [asked EXCEPT ![c] = @ + 1]
  /\ queue' = Append(queue, c)
  /\ saw' = [saw EXCEPT ![c] = "nothing"]
  /\ UNCHANGED <<text, path, views, checked, hold, pending, queued, lost, refused>>

Begin(c) ==
  /\ stage[c] = "queued"
  /\ queue # <<>>
  /\ c = Head(queue)
  /\ (Serialised => \A d \in Clients : d # c => stage[d] \in {"none", "queued"})
  /\ stage' = [stage EXCEPT ![c] = "checking"]
  /\ queue' = Tail(queue)
  /\ UNCHANGED <<text, path, views, asked, reqBase, reqContent, checked, hold, saw, pending, queued, lost, refused>>

Check(c) ==
  /\ stage[c] = "checking"
  /\ LET now == IF path = "none" THEN "none" ELSE text[path] IN
       IF now = reqBase[c]
       THEN
         /\ checked' = [checked EXCEPT ![c] = now]
         /\ stage' = [stage EXCEPT ![c] = "holding"]
         /\ UNCHANGED <<views, refused, hold, saw, pending>>
       ELSE
         /\ stage' = [stage EXCEPT ![c] = "none"]
         /\ views' = [views EXCEPT ![c] = now]
         /\ refused' = TRUE
         /\ UNCHANGED <<checked, hold, saw, pending>>
  /\ UNCHANGED <<text, path, asked, reqBase, reqContent, queue, queued, lost>>

Hold(c) ==
  /\ stage[c] = "holding"
  /\ hold' = [hold EXCEPT ![c] = path]
  /\ stage' = [stage EXCEPT ![c] = "statting"]
  /\ UNCHANGED <<text, path, views, asked, reqBase, reqContent, checked, saw, pending, queue, queued, lost, refused>>

Stat(c) ==
  /\ stage[c] = "statting"
  /\ IF path = "none"
     THEN /\ saw' = [saw EXCEPT ![c] = IF checked[c] = "none" THEN "nothing" ELSE "none"]
     ELSE IF path = hold[c]
          THEN /\ UNCHANGED saw
          ELSE /\ saw' = [saw EXCEPT ![c] = text[path]]
  /\ stage' = [stage EXCEPT ![c] = "renaming"]
  /\ UNCHANGED <<text, path, views, asked, reqBase, reqContent, checked, hold, pending, queue, queued, lost, refused>>

Rename(c) ==
  /\ stage[c] = "renaming"
  /\ LET destroyed == IF path = "none" THEN "none" ELSE text[path]
         temp == IF hold[c] = "i2" THEN "i1" ELSE "i2"
     IN /\ pending' = [pending EXCEPT ![c] = destroyed]
        /\ text' = [text EXCEPT ![temp] = reqContent[c]]
        /\ path' = temp
  /\ stage' = [stage EXCEPT ![c] = "reading"]
  /\ UNCHANGED <<views, asked, reqBase, reqContent, checked, hold, saw, queue, queued, lost, refused>>

ReadHeld(c) ==
  /\ stage[c] = "reading"
  /\ IF hold[c] = "none"
     THEN /\ UNCHANGED saw
     ELSE IF saw[c] = "nothing" /\ text[hold[c]] # checked[c]
          THEN /\ saw' = [saw EXCEPT ![c] = text[hold[c]]]
          ELSE /\ UNCHANGED saw
  /\ stage' = [stage EXCEPT ![c] = "queuing"]
  /\ UNCHANGED <<text, path, views, asked, reqBase, reqContent, checked, hold, pending, queue, queued, lost, refused>>

Queue(c) ==
  /\ stage[c] = "queuing"
  /\ queued' = IF saw[c] # "nothing" /\ saw[c] # checked[c] THEN Append(queued, saw[c]) ELSE queued
  /\ lost' = (lost \/ ~(pending[c] = checked[c] \/ (saw[c] # "nothing" /\ saw[c] = pending[c])))
  /\ views' = [views EXCEPT ![c] = reqContent[c]]
  /\ hold' = [hold EXCEPT ![c] = "none"]
  /\ stage' = [stage EXCEPT ![c] = "none"]
  /\ UNCHANGED <<text, path, asked, reqBase, reqContent, checked, saw, pending, queue, refused>>

OutsideAllowed ==
  /\ OutsideAtAnyTime \/ Cardinality(Writing) = 0
  /\ ~InsideGap \/ Residual

GapKeepsHeld == \A c \in Clients : stage[c] = "renaming" => path = hold[c]

OutsideWrite ==
  /\ path # "none"
  /\ OutsideAtAnyTime \/ Cardinality(Writing) = 0
  /\ ~InsideGap \/ Residual \/ GapKeepsHeld
  /\ \E v \in Values \ {text[path]} : text' = [text EXCEPT ![path] = v]
  /\ UNCHANGED <<path, views, asked, reqBase, reqContent, stage, checked, hold, saw, pending, queue, queued, lost, refused>>

OutsideReplace ==
  /\ OutsideAllowed
  /\ \E t \in Inodes \ ({path} \union {hold[c] : c \in Clients}), v \in Values :
       /\ v # (IF path = "none" THEN "none" ELSE text[path])
       /\ text' = [text EXCEPT ![t] = v]
       /\ path' = t
  /\ UNCHANGED <<views, asked, reqBase, reqContent, stage, checked, hold, saw, pending, queue, queued, lost, refused>>

OutsideDelete ==
  /\ path # "none"
  /\ OutsideAllowed
  /\ path' = "none"
  /\ UNCHANGED <<text, views, asked, reqBase, reqContent, stage, checked, hold, saw, pending, queue, queued, lost, refused>>

Settle ==
  /\ \A c \in Clients : stage[c] = "none"
  /\ queue = <<>>
  /\ \E c \in Clients : asked[c] > 0
  /\ UNCHANGED vars

Advance == \E c \in Clients : Check(c) \/ Hold(c) \/ Stat(c) \/ Rename(c) \/ ReadHeld(c) \/ Queue(c)

Next ==
  \/ \E c \in Clients, v \in Values : Ask(c, v)
  \/ \E c \in Clients : Begin(c)
  \/ Advance
  \/ OutsideWrite
  \/ OutsideReplace
  \/ OutsideDelete
  \/ Settle

Spec == Init /\ [][Next]_vars /\ WF_vars(\E c \in Clients : Begin(c)) /\ WF_vars(Advance)

OneAtATime == Serialised => Cardinality(Writing) <= 1

NoLostOutsideWrite == lost = FALSE

EveryAskIsServed == <>[](\A c \in Clients : asked[c] = MaxAsks => stage[c] = "none")

=============================================================================
